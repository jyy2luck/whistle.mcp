const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const captureTools = require('./capture-tools');
const configTools = require('./config-tools');
const scriptTools = require('./script-tools');
const agentTools = require('./agent-tools');
const { createAgentApi } = require('./agent-api');
const { name, version } = require('./package.json');

function checkResponse(data) {
  if (data && typeof data.ec === 'number' && data.ec !== 0) {
    throw new Error(data.em || `Whistle returned error ${data.ec}`);
  }
  return data;
}

function checkSelection(result) {
  if (!result) {
    throw new Error('Whistle did not change this rule selection');
  }
  return { ec: 0 };
}

function createBackend(upstreamApi, target) {
  const useUpstream = typeof target === 'function';
  async function requestCgi(path, { query, body, raw } = {}) {
    const { url, headers } = useUpstream ? await target() : target;
    const endpoint = new URL('/cgi-bin/' + path, url);
    if (query) {
      endpoint.search = new URLSearchParams(query).toString();
    }
    const response = await fetch(endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error(`Whistle returned HTTP ${response.status} for ${path}`);
      error.statusCode = response.status;
      throw error;
    }
    return raw ? Buffer.from(await response.arrayBuffer()) : checkResponse(await response.json());
  }
  const api = createAgentApi(upstreamApi, { requestCgi, useUpstream });

  async function request(path, { query, body } = {}) {
    switch (path) {
    case 'sessions': return checkResponse(await api.network.getSessions(body));
    case 'frames': return checkResponse(await api.network.getFrames(body));
    case 'rules/status': return checkResponse(await api.rules.getStatus());
    case 'rules/value': return { value: await api.rules.get(query.name) };
    case 'values/value': return { value: await api.values.get(query.key) };
    case 'rules/select2': return checkSelection(await api.rules.select(body.name));
    case 'rules/unselect2': return checkSelection(await api.rules.unselect(body.name));
    case 'rules/add':
      if (body.clientId == null && !body.groupName && !body.focusName && !body.recycleFilename) {
        await api.rules.add(body.name, body.value, { selected: body.selected, addToTop: body.addToTop });
        return { ec: 0 };
      }
      break;
    case 'values/add':
      if (body.clientId == null && !body.groupName && !body.focusName && !body.recycleFilename && !body.graceful) {
        await api.values.add(body.name, body.value);
        return { ec: 0 };
      }
      break;
    case 'rules/allow-multiple-choice':
      await api.rules.setMultiSelect(body.allowMultipleChoice === '1');
      return { ec: 0 };
    case 'rules/enable-back-rules-first':
      await api.rules.setLaterFirst(body.backRulesFirst === '1');
      return { ec: 0 };
    }
    return requestCgi(path, { query, body });
  }

  let pending = Promise.resolve();
  const run = (handler, readOnly) => {
    if (readOnly) {
      return pending.then(handler);
    }
    const result = pending.then(handler);
    pending = result.catch(() => {});
    return result;
  };
  return { api, request, run };
}

function createServer(backend) {
  const server = new McpServer({ name, version });
  const register = (tool, description, inputSchema, handler, annotations) => {
    server.registerTool(tool, { description, inputSchema, annotations }, async (args) => {
      try {
        const result = await backend.run(() => handler(args), annotations?.readOnlyHint);
        return { content: [{ type: 'text', text: JSON.stringify(result ?? null) }] };
      } catch (error) {
        const text = typeof error === 'string' ? error : error?.message || 'Unexpected Whistle error';
        return { isError: true, content: [{ type: 'text', text }] };
      }
    });
  };
  for (const install of [captureTools, configTools, scriptTools, agentTools]) {
    install(register, backend.request, backend.api);
  }
  return server;
}

function instanceOptions(baseUrl, options = {}) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Whistle URL must be a plain HTTP origin');
  }
  const username = process.env.WHISTLE_MCP_WHISTLE_USERNAME ?? options.username;
  const password = process.env.WHISTLE_MCP_WHISTLE_PASSWORD ?? options.password;
  const authKey = process.env.WHISTLE_MCP_WHISTLE_AUTH_KEY;
  const headers = {};
  if (username || password) {
    headers.authorization = 'Basic ' + Buffer.from(`${username || ''}:${password || ''}`).toString('base64');
  }
  if (authKey) {
    headers['x-whistle-auth-key'] = authKey;
  }
  if (options.specialAuth) {
    headers['x-whistle-special-auth'] = options.specialAuth;
  }
  return { url, headers };
}

module.exports = { createBackend, createServer, instanceOptions };
