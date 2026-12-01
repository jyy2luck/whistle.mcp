const fs = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');

const [url, token] = process.argv.slice(2);
if (!url || !token) {
  console.error('The Whistle MCP URL and token are required.');
  process.exit(1);
}

const dir = join(homedir(), '.cursor');
const file = join(dir, 'mcp.json');
const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
config.mcpServers ??= {};
config.mcpServers.whistle = { url, headers: { Authorization: 'Bearer ' + token } };
fs.mkdirSync(dir, { recursive: true });
const temp = file + '.' + process.pid + '.tmp';
fs.writeFileSync(temp, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
try {
  fs.renameSync(temp, file);
} finally {
  if (fs.existsSync(temp)) fs.unlinkSync(temp);
}
console.log('Whistle MCP added to Cursor.');
