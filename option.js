function quoteShell(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function quotePowerShell(value) {
  return "'" + value.replace(/['\u2018\u2019]/g, character => character + character) + "'";
}

function connectionCommands(url, { token, scriptDirectory, platform }) {
  const windows = platform === 'win32';
  const quote = windows ? quotePowerShell : quoteShell;
  // npm installs .cmd launchers that also work under the default PowerShell execution policy.
  const cli = name => windows ? '& (Get-Command ' + name + ' -CommandType Application -TotalCount 1).Source' : name;
  const script = name => quote(scriptDirectory + (windows ? '\\' : '/') + name);
  const authorization = 'Bearer ' + token;
  const headers = { Authorization: authorization };
  const header = quote('Authorization: ' + authorization);
  const codexAdd = cli('codex') + ' mcp add whistle --url ' + quote(url);
  const codexSave = 'node ' + script('codex-token.js') + ' ' + quote(token);
  const vscodeConfig = JSON.stringify({ name: 'whistle', type: 'http', url, headers });
  // Stop PowerShell from removing the JSON quotes before the Windows code.cmd launcher forwards them.
  const vscodeAdd = windows
    ? 'code.cmd --% --add-mcp "' + vscodeConfig
      .replace(/[!%&<>^|]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
      .replace(/(\\*)"/g, (_, slashes) => slashes + slashes + '\\"') + '"'
    : 'code --add-mcp ' + quote(vscodeConfig);

  return [
    ['Codex', codexAdd + (windows ? '; if ($?) { ' + codexSave + ' }' : ' && ' + codexSave)],
    ['Claude Code', cli('claude') + ' mcp add --transport http --scope user whistle ' + quote(url) + ' --header ' + header],
    ['Gemini CLI', cli('gemini') + ' mcp add --transport http --scope user --header ' + header + ' whistle ' + quote(url)],
    ['Cursor', 'node ' + script('cursor-config.js') + ' ' + quote(url) + ' ' + quote(token)],
    ['VS Code', vscodeAdd],
    ['OpenCode', cli('opencode') + ' mcp add whistle --url ' + quote(url) + ' --header ' + quote('Authorization=' + authorization)]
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
    const settings = await response.json();
    const url = new URL('/plugin.mcp/mcp', window.location.href).href;
    for (const [client, command] of connectionCommands(url, settings)) {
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
      text.rows = 2;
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
    const terminal = settings.platform === 'win32' ? 'PowerShell' : '终端';
    status.textContent = '复制对应命令，在 ' + terminal + ' 中运行。命令已包含 MCP 地址和 token。';
  } catch {
    status.textContent = '无法加载连接命令，请刷新后重试。';
  }
}

showCommands();
