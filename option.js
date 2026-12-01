function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

const configureCursor = [
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "const dir = path.join(require('node:os').homedir(), '.cursor');",
  "const file = path.join(dir, 'mcp.json');",
  "const config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};",
  "config.mcpServers ??= {};",
  "config.mcpServers.whistle = JSON.parse(process.argv[1]);",
  "fs.mkdirSync(dir, { recursive: true });",
  "const temp = file + '.' + process.pid + '.tmp';",
  "fs.writeFileSync(temp, JSON.stringify(config, null, 2) + '\\n', { mode: 0o600, flag: 'wx' });",
  "fs.renameSync(temp, file);",
  "console.log('Whistle MCP added to Cursor.');"
].join('\n');

function connectionCommands(url, token, codexTokenScript) {
  const authorization = 'Bearer ' + token;
  const headers = { Authorization: authorization };
  const header = quote('Authorization: ' + authorization);
  const codexCommand = 'codex mcp add whistle --url ' + quote(url) +
    ' && node ' + quote(codexTokenScript) + ' ' + quote(token);

  return [
    ['Codex', codexCommand],
    ['Claude Code', 'claude mcp add --transport http --scope user whistle ' + quote(url) + ' --header ' + header],
    ['Gemini CLI', 'gemini mcp add --transport http --scope user --header ' + header + ' whistle ' + quote(url)],
    ['Cursor', 'node -e ' + quote(configureCursor) + ' ' + quote(JSON.stringify({ url, headers }))],
    ['VS Code', 'code --add-mcp ' + quote(JSON.stringify({ name: 'whistle', type: 'http', url, headers }))],
    ['OpenCode', 'opencode mcp add whistle --url ' + quote(url) + ' --header ' + quote('Authorization=' + authorization)]
  ];
}

async function showCommands() {
  const status = document.querySelector('#status');
  const list = document.querySelector('#commands');
  try {
    const response = await fetch('./setup', { method: 'POST' });
    if (response.status === 403) {
      status.textContent = '请通过本机的 127.0.0.1 或 localhost 打开 Whistle，再进入 Option。';
      return;
    }
    if (!response.ok) throw new Error('Unable to load token');
    const { token, codexTokenScript } = await response.json();
    const url = new URL('/plugin.mcp/mcp', window.location.href).href;
    for (const [client, command] of connectionCommands(url, token, codexTokenScript)) {
      const section = document.createElement('section');
      const header = document.createElement('header');
      const title = document.createElement('h2');
      const copy = document.createElement('button');
      const text = document.createElement('textarea');
      title.textContent = client;
      copy.type = 'button';
      copy.textContent = '复制命令';
      copy.setAttribute('aria-label', '复制 ' + client + ' 命令');
      text.readOnly = true;
      text.rows = client === 'Cursor' ? 4 : 2;
      text.value = command;
      text.setAttribute('aria-label', client + ' 连接命令');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(command);
          copy.textContent = '已复制';
        } catch {
          text.focus();
          text.select();
          copy.textContent = '已选中';
        }
      });
      header.append(title, copy);
      section.append(header, text);
      list.append(section);
    }
    status.textContent = '复制对应命令，在 macOS 或 Linux 终端运行。命令已包含 MCP 地址和 token。';
  } catch {
    status.textContent = '无法加载连接命令，请刷新后重试。';
  }
}

showCommands();
