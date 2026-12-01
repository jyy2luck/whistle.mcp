const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID, X509Certificate } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, readFile, rm, stat } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { runInNewContext } = require('node:vm');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

function startFixture() {
  const http = require('node:http');
  const { createRequire } = require('node:module');
  const path = require('node:path');
  const startWhistle = require('whistle');
  const whistleRequire = createRequire(require.resolve('whistle/package.json'));
  let pluginProcess;
  process.once('disconnect', () => {
    // Both pfork children inherit the fixture's stderr in Whistle debug mode.
    whistleRequire('pfork').kill({ script: require.resolve('whistle/lib/service/service') });
    pluginProcess?.kill();
    process.exit(0);
  });
  const server = http.createServer().listen(0, '127.0.0.1', () => {
    startWhistle({
      server,
      debugMode: true,
      baseDir: process.env.WHISTLE_PATH,
      dataDirname: 'data',
      storage: 'mcp-integration',
      pluginPaths: [path.resolve('..')]
    }, (proxy) => {
      proxy.on('pluginLoad', (child, name) => {
        if (name === 'whistle.mcp') {
          pluginProcess = child;
        }
      });
      process.send(server.address().port);
    });
  });
}

async function call(client, name, args = {}) {
  const response = await client.callTool({ name: 'whistle_' + name, arguments: args });
  const text = response.content[0]?.text;
  if (response.isError) {
    throw new Error(text);
  }
  return JSON.parse(text);
}

function proxyRequest(port, url) {
  return new Promise((resolve, reject) => {
    const req = http.get({
      host: '127.0.0.1', port, path: url.href,
      headers: { host: url.host, authorization: 'Bearer capture-fixture' }
    }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) {
          chunks.push(chunk);
        }
        resolve({ body: Buffer.concat(chunks).toString(), headers: res.headers });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

test('MCP clients can control an isolated Whistle instance through stdio and Streamable HTTP', { timeout: 30000 }, async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'whistle-mcp-'));
  const child = spawn(process.execPath, ['-e', `(${startFixture})()`], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, WHISTLE_PATH: dataDir, WHISTLE_MCP_TOKEN: '' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  });
  const stopped = once(child, 'exit');
  t.after(async () => {
    if (child.connected) {
      child.disconnect();
    } else if (child.exitCode === null && child.signalCode === null) {
      child.kill();
    }
    try {
      await stopped;
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  const port = await Promise.race([
    once(child, 'message', { signal: t.signal }).then(([value]) => value),
    stopped.then(([code]) => { throw new Error(`Whistle exited with status ${code}`); })
  ]);
  const baseUrl = `http://127.0.0.1:${port}`;
  const stdio = new Client({ name: 'whistle-mcp-integration', version: '1.0.0' });
  t.after(() => stdio.close());
  await stdio.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(__dirname, '../stdio.js')],
    env: { WHISTLE_PATH: dataDir, WHISTLE_MCP_WHISTLE_URL: baseUrl }
  }));

  const toolNames = new Set((await stdio.listTools()).tools.map((tool) => tool.name));
  for (const name of ['capture_list', 'capture_frames', 'rule_upsert', 'value_upsert', 'script_save', 'temp_create']) {
    assert.ok(toolNames.has('whistle_' + name));
  }
  assert.equal((await call(stdio, 'status')).storage, 'mcp-integration');
  const ca = await call(stdio, 'ca_get');
  const cert = new X509Certificate(ca.encoding === 'pem' ? ca.certificate : Buffer.from(ca.certificate, 'base64'));
  assert.equal(cert.ca, true);
  const https = await call(stdio, 'https_get');
  assert.equal((await call(stdio, 'https_set', { enabled: !https.enabled })).enabled, !https.enabled);
  await call(stdio, 'https_set', https);
  assert.ok((await call(stdio, 'plugins_list')).some(plugin => plugin.moduleName === 'whistle.mcp'));
  const plugins = await call(stdio, 'plugins_status');
  assert.equal(plugins.disabled, false);
  assert.ok(plugins.list.some(plugin => plugin.moduleName === 'whistle.mcp' && plugin.selected));
  assert.equal((await call(stdio, 'plugin_get', { name: 'mcp' })).moduleName, 'whistle.mcp');
  for (const multiSelect of [true, false]) {
    assert.equal((await call(stdio, 'rules_set_options', { multiSelect })).multiSelect, multiSelect);
  }
  await call(stdio, 'rule_group_create', { name: 'Integration group' });
  await call(stdio, 'rule_upsert', { name: 'Integration rule', value: '# integration', groupName: 'Integration group' });
  assert.equal((await call(stdio, 'rule_get', { name: 'Integration rule' })).value, '# integration');
  await call(stdio, 'value_upsert', { name: 'integration.json', value: '{"verified":true}' });
  assert.equal((await call(stdio, 'value_get', { name: 'integration.json' })).value, '{"verified":true}');
  const file = await call(stdio, 'temp_create', { content: 'integration temp' });
  assert.equal((await call(stdio, 'temp_get', file)).content, 'integration temp');

  const origin = http.createServer((req, res) => res.end('origin')).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => origin.close(resolve)));
  await once(origin, 'listening');
  const target = new URL(`http://127.0.0.1:${origin.address().port}/mcp-integration?token=fixture-secret`);
  const responseTarget = new URL('/mcp-response', target);
  const name = 'integration-script';
  await call(stdio, 'script_save', {
    name,
    source: `if (statusCode) {
      rules.push('${target.host} resHeaders://x-mcp-script=confirmed');
    } else {
      rules.push('${target.host} file://(script-response)');
    }`
  });
  await call(stdio, 'script_bind', { name, bindings: [
    { phase: 'request', pattern: target.origin + target.pathname },
    { phase: 'response', pattern: responseTarget.href }
  ] });
  await call(stdio, 'rule_set_enabled', { name: 'Integration rule', enabled: true });
  await assert.rejects(call(stdio, 'script_enable', { name, enabled: true }), /single-selection/);
  await call(stdio, 'rule_set_enabled', { name: 'Integration rule', enabled: false });
  await call(stdio, 'script_enable', { name, enabled: true });
  assert.equal((await proxyRequest(port, target)).body, 'script-response');
  const responseResult = await proxyRequest(port, responseTarget);
  assert.equal(responseResult.body, 'origin');
  assert.equal(responseResult.headers['x-mcp-script'], 'confirmed');

  let session;
  for (let attempt = 0; attempt < 20 && !session; attempt++) {
    const { items } = await call(stdio, 'capture_list', { url: target.pathname, method: 'GET', statusCode: 200 });
    session = items.find(item => item.finished);
    if (!session) {
      await delay(25);
    }
  }
  assert.ok(session, 'Expected a captured HTTP request');
  assert.equal(new URL(session.url).searchParams.get('token'), '[redacted]');
  const details = await call(stdio, 'capture_get', { id: session.id, includeBody: true });
  assert.equal(details.request.headers.authorization, '[redacted]');
  assert.equal(details.response.body.data, 'script-response');

  const endpoint = new URL('/plugin.mcp/mcp', baseUrl);
  assert.equal((await fetch(endpoint)).status, 404);
  const page = await fetch(new URL('./', endpoint));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /option\.js/);
  const setup = new URL('./setup', endpoint);
  assert.equal((await fetch(setup, { method: 'POST' })).status, 403);
  assert.equal((await fetch(setup, { method: 'POST', headers: { origin: 'http://unrelated.test' } })).status, 403);
  const openOption = () => fetch(setup, { method: 'POST', headers: { origin: baseUrl } });
  const credentials = await openOption();
  assert.equal(credentials.status, 200);
  assert.equal(credentials.headers.get('cache-control'), 'no-store');
  const { token, scriptDirectory, platform } = await credentials.json();
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(platform, process.platform);
  assert.deepEqual(await (await openOption()).json(), { token, scriptDirectory, platform });
  const optionScript = await (await fetch(new URL('./option.js', endpoint))).text();
  for (const platform of ['darwin', 'win32']) {
    const [[, codexCommand], ...otherCommands] = runInNewContext(optionScript + '\nconnectionCommands(url, settings)', {
      document: { querySelector: () => ({}) },
      fetch: async () => ({ status: 403 }),
      url: endpoint.href,
      settings: { token, scriptDirectory, platform }
    });
    const separator = platform === 'win32' ? '; if ($?) { ' : ' && ';
    const close = platform === 'win32' ? ' }' : '';
    assert.ok(codexCommand.startsWith(`codex mcp add whistle --url '${endpoint.href}'${separator}node `));
    assert.ok(codexCommand.endsWith(`'${token}' '${endpoint.href}'${close}`));
    assert.ok(otherCommands.every(([, command]) => !command.includes('Get-Command')));
  }
  for (const script of ['codex-token.js', 'cursor-config.js']) {
    assert.equal(await readFile(path.join(scriptDirectory, script), 'utf8'),
      await readFile(path.join(__dirname, '..', script), 'utf8'));
  }
  const tokenFile = path.join(dataDir, 'data', '.plugins', 'whistle.mcp%2Fmcp-integration', 'mcp-token');
  assert.equal(await readFile(tokenFile, 'utf8'), token);
  if (process.platform !== 'win32') {
    assert.equal((await stat(tokenFile)).mode & 0o077, 0);
  }
  const denied = await fetch(endpoint, { method: 'POST', body: '{}' });
  assert.equal(denied.status, 401);
  const foreignOrigin = await fetch(endpoint, {
    method: 'POST', body: '{}', headers: { authorization: `Bearer ${token}`, origin: 'http://unrelated.test' }
  });
  assert.equal(foreignOrigin.status, 403);
  const remote = new Client({ name: 'whistle-mcp-http-integration', version: '1.0.0' });
  t.after(() => remote.close());
  await remote.connect(new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { authorization: `Bearer ${token}` } }
  }));
  assert.equal((await call(remote, 'status')).storage, 'mcp-integration');
  assert.ok((await remote.listTools()).tools.some(tool => tool.name === 'whistle_script_bind'));
});
