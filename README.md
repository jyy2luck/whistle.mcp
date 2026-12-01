# Whistle MCP

通过 MCP 查询 Whistle 抓包、管理规则和 Values，以及配置 Whistle 内置脚本。插件需要 Node.js 18 或以上版本，可连接 npm 发布的 Whistle 2.10.15。默认实例模式调用 [Local Agent API](https://wproxy.org/docs/extensions/api.html)，显式指定地址时通过 Whistle 的 HTTP 接口连接。

## 从 Whistle 插件管理界面安装

在 GitHub 的 **Actions → Package Whistle MCP** 中，可从成功运行的 **Artifacts** 下载 macOS 的 `.tgz` 和 Windows 的 `.zip`。推送到 `main` 会自动打包，也可以点击 **Run workflow** 手动触发。macOS 可运行 `w2 install ./macos-whistle.mcp-0.1.6.tgz`。Windows 解压 `.zip` 后，在解压目录用 PowerShell 运行 `w2.cmd install .\windows-whistle.mcp-0.1.6.tgz`。[GitHub Actions](https://github.com/jyy2luck/whistle.mcp/actions/workflows/package.yml)

当 npm registry 中提供该版本后，在 Whistle 打开 **Plugins → Install**，输入 `whistle.mcp@0.1.6`，选择提供该包的 npm registry，再点 **Install**。

从源码生成本地安装包时，在本目录运行以下命令，产物为 `dist/whistle.mcp-0.1.6.tgz`。

```sh
mkdir -p dist
npm pack --pack-destination dist
```

在本机试装可运行 `w2 install ./dist/whistle.mcp-0.1.6.tgz`。安装后，从本机 `127.0.0.1` 或 `localhost` 打开 Whistle，进入 **Plugins → mcp → Option**，为使用的客户端点 **复制命令**。Windows 用户在 PowerShell 运行，macOS 和 Linux 用户在终端运行。若 PowerShell 的执行策略阻止 npm 客户端的 `.ps1` 启动器，可将命令开头的客户端名改为对应的 `.cmd`，例如 `gemini.cmd`。首次打开 Option 时会自动生成并保存 token。

Windows 上可在 PowerShell 用以下命令打包和安装。`w2.cmd` 是 Whistle 通过 npm 安装的命令。Codex 和 Cursor 的配置命令需要 `node`，VS Code 的配置命令需要 `code.cmd`。

```powershell
New-Item -ItemType Directory -Force dist | Out-Null
npm.cmd pack --pack-destination dist
w2.cmd install .\dist\whistle.mcp-0.1.6.tgz
```

复制并运行 Option 中的 Codex 命令即可完成配置。命令用 `codex mcp add` 注册地址，添加成功后自动保存 Bearer token。新终端和新会话都会使用这份配置。

## 使用 stdio 连接

在插件目录安装依赖。如果还没有运行 Whistle，可以用插件依赖中的 `w2` 启动一个本地实例。

```sh
cd /path/to/whistle-plugin/whistle.mcp
npm ci
./node_modules/.bin/w2 run -H 127.0.0.1
```

Windows 用户可在插件目录用 PowerShell 运行 `npm.cmd ci` 和 `.\node_modules\.bin\w2.cmd run -H 127.0.0.1`。JSON 配置中的路径可写成 `C:/path/to/whistle.mcp/stdio.js`。

在支持 `mcpServers` 的客户端配置里加入以下内容，将路径改为你的实际路径。如果 Whistle 的管理界面端口另设，使用管理界面端口。

```json
{
  "mcpServers": {
    "whistle": {
      "command": "node",
      "args": ["/path/to/whistle-plugin/whistle.mcp/stdio.js"],
      "env": {
        "WHISTLE_MCP_WHISTLE_URL": "http://127.0.0.1:8899"
      }
    }
  }
}
```

省略 `WHISTLE_MCP_WHISTLE_URL` 时，插件使用 Local Agent API 发现通过 `w2 start` 启动的默认实例或 Whistle 桌面客户端。以前台方式 `w2 run` 启动时，使用上面的显式地址配置。Whistle 启用访问身份验证时，可设置 `WHISTLE_MCP_WHISTLE_USERNAME` 和 `WHISTLE_MCP_WHISTLE_PASSWORD`，或设置与 Whistle `authKey` 一致的 `WHISTLE_MCP_WHISTLE_AUTH_KEY`。

## 使用 Whistle 插件端点

Option 会显示连接命令。也可以在启动 Whistle 时通过 `WHISTLE_MCP_TOKEN` 提供预设 token，预设值优先使用。从源码试用时，在 `whistle-plugin/whistle.mcp` 目录用 `-A` 加载父目录中的插件。

```sh
export WHISTLE_MCP_TOKEN="$(openssl rand -hex 32)"
./node_modules/.bin/w2 run -H 127.0.0.1 -A "$PWD/.."
```

手动配置客户端时，使用 Streamable HTTP 地址 `http://127.0.0.1:8899/plugin.mcp/mcp`，并附带 `Authorization: Bearer <token>`。Whistle 自身启用访问身份验证时，把上述后端凭据环境变量提供给 Whistle 进程。

## 工具

| 功能 | 工具 | Local Agent API |
| --- | --- | --- |
| 实例状态 | `whistle_status` | `network.getStatus` |
| 抓包和帧 | `whistle_capture_list`、`whistle_capture_get`、`whistle_capture_frames` | `network.getSessions`、`network.getFrames`、`utils.getTimings`、`getRules`、`getRawReq`、`getRawRes`、`getText` |
| HTTPS 和证书 | `whistle_https_get`、`whistle_https_set`、`whistle_ca_get` | `isEnabledHTTPS`、`setEnableHTTPS`、`getRootCA` |
| 临时文件 | `whistle_temp_create`、`whistle_temp_get` | `createFile`、`getFile` |
| 规则 | `whistle_rules_list`、`whistle_rule_get`、`whistle_rule_upsert`、`whistle_rule_set_enabled`、`whistle_rules_set_options`、`whistle_rule_move`、`whistle_rule_rename`、`whistle_rule_remove`、`whistle_rule_group_create`、`whistle_rules_import` | `rules.getStatus`、`getList`、`get`、`add`、`select`、`unselect`、`isMultiSelect`、`setMultiSelect`、`setLaterFirst`、`turnOn`、`turnOff`、`moveToTop` |
| Values | `whistle_values_list`、`whistle_value_get`、`whistle_value_upsert`、`whistle_value_move`、`whistle_value_rename`、`whistle_value_remove`、`whistle_value_group_create`、`whistle_values_import` | `values.getList`、`get`、`add` |
| 插件 | `whistle_plugins_status`、`whistle_plugins_list`、`whistle_plugin_get`、`whistle_plugins_set_enabled`、`whistle_plugin_set_enabled` | `plugins.getStatus`、`getList`、`get`、`turnOn`、`turnOff`、`select`、`unselect` |
| 内置脚本 | `whistle_script_list`、`whistle_script_get`、`whistle_script_save`、`whistle_script_bind`、`whistle_script_enable`、`whistle_script_remove` | Values 和 Rules API，按流量触发 `reqScript`、`resScript` 或 `frameScript` |

抓包列表默认返回最新一页摘要。传较早的 `startTime` 或 `latest: false` 从旧记录开始，随后用 `nextCursor` 向较新的记录翻页。详情会遮盖常见凭据字段，设置 `includeRawHeaders` 可查看格式化的 HTTP 首部。正文、命中规则和帧内容可分别用 `includeBody`、`includeMatchedRules` 和 `includePayload` 查看。结果来自 Whistle 当前缓存，正文和规则可能包含业务数据。

用 `whistle_script_save` 保存脚本，用 `whistle_script_bind` 配置域名和 `request`、`response` 或 `frame` 阶段，然后用 `whistle_script_enable` 启用。脚本源码存在 `mcp-script.<name>.js` 这个 Value，绑定存在 `MCP script: <name>` 规则。解绑时先停用规则，再用空 `bindings` 保存。独立的 `whistle.script` 插件使用自己的存储。

执行插件测试。

```sh
npm test
```
