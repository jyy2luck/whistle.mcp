const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const [token, url] = process.argv.slice(2);
if (!token || !url) {
  console.error('The Whistle MCP token and URL are required.');
  process.exit(1);
}

const stdio = ['pipe', 'pipe', 'inherit'];
const server = process.platform === 'win32'
  ? spawn('codex app-server', { shell: true, stdio, windowsHide: true })
  : spawn('codex', ['app-server'], { stdio });
const send = message => server.stdin.write(JSON.stringify(message) + '\n');
const lines = createInterface({ input: server.stdout });
const timeout = setTimeout(() => server.kill(), 15000);
process.exitCode = 1;
server.on('close', () => {
  clearTimeout(timeout);
  if (process.exitCode) console.error('Could not save the Whistle MCP token.');
});
server.on('error', () => server.stdin.destroy());
server.stdin.on('error', () => server.kill());
lines.on('line', line => {
  const reply = JSON.parse(line);
  if (reply.id === 1 && reply.result) {
    send({ method: 'initialized' });
    send({ id: 2, method: 'config/read', params: { includeLayers: true } });
  } else if (reply.id === 2 && reply.result) {
    const { config, layers } = reply.result;
    const user = layers?.find(layer => layer.name.type === 'user');
    if (config.mcp_servers?.whistle?.url !== url || user?.config.mcp_servers?.whistle?.url !== url) {
      console.error('Add the Whistle MCP server at this URL before saving its token.');
      return server.stdin.end();
    }
    send({ id: 3, method: 'config/value/write', params: {
      keyPath: 'mcp_servers.whistle.http_headers',
      value: { Authorization: 'Bearer ' + token }, mergeStrategy: 'upsert'
    } });
  } else if (reply.id === 3 && reply.result) {
    process.exitCode = 0;
    console.log('Whistle MCP credentials saved to Codex user configuration.');
    server.stdin.end();
  } else if (reply.error) server.stdin.end();
});
send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'whistle_mcp_setup', version: '1' } } });
