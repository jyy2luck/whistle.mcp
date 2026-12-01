const { randomBytes, timingSafeEqual } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { isIPv6 } = require('node:net');
const { join } = require('node:path');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { createBackend, createServer, instanceOptions } = require('./server');

const optionPage = readFileSync(join(__dirname, 'option.html'));
const optionScript = readFileSync(join(__dirname, 'option.js'));
const codexTokenScript = join(__dirname, 'codex-token.js');
const loopbackHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
const loopbackAddress = /^(?:::1|(?:::ffff:)?127\.0\.0\.1)$/i;

function readToken(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

exports.uiServer = function(server, options) {
  const tokenFile = join(options.config.pluginDataDir, 'mcp-token');
  let token = process.env.WHISTLE_MCP_TOKEN || readToken(tokenFile);
  const api = options.whistleRequire('./bin/api');
  const url = new URL(options.baseUrl);
  const uiHost = options.config.uihost;
  if (uiHost) {
    url.hostname = isIPv6(uiHost) ? `[${uiHost}]` : uiHost;
  }
  if (options.config.uiport) {
    url.port = options.config.uiport;
  }
  const backend = createBackend(api, instanceOptions(url));
  server.on('request', async (req, res) => {
    const path = req.url.split('?')[0];
    const { host, origin } = req.headers;
    const sameOrigin = origin === `http://${host}` || origin === `https://${host}`;
    if (req.method === 'GET' && path === '/') {
      return res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'"
      }).end(optionPage);
    }
    if (req.method === 'GET' && path === '/option.js') {
      return res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-cache'
      }).end(optionScript);
    }
    if (req.method === 'POST' && path === '/setup') {
      res.setHeader('Cache-Control', 'no-store');
      if (!sameOrigin || !loopbackHost.test(host) || !loopbackAddress.test(req.headers['x-whistle-remote-address'])) {
        return res.writeHead(403).end();
      }
      try {
        if (!token) {
          const generated = randomBytes(32).toString('hex');
          try {
            writeFileSync(tokenFile, generated, { flag: 'wx', mode: 0o600 });
            token = generated;
          } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            token = readToken(tokenFile);
            if (!token) throw new Error('Empty MCP token file');
          }
        }
        return res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify({ token, codexTokenScript }));
      } catch {
        return res.writeHead(500).end();
      }
    }
    if (path !== '/mcp' || !token) {
      return res.writeHead(404).end();
    }
    if (origin && !sameOrigin) {
      return res.writeHead(403).end();
    }
    const expected = Buffer.from(`Bearer ${token}`);
    const provided = Buffer.from(req.headers.authorization || '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
    }
    const mcp = createServer(backend);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => void mcp.close());
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500).end();
      } else {
        res.end();
      }
    }
  });
};
