> **Language**: [English](./harness-setup.md) | **简体中文**

# 5 大 Agent Harness 接入指南

Atelier Board 的后端（`server/dist/mcp-server.mjs`）是一个**零外部运行时依赖**的单文件 ESM MCP Server，同时内建两套通道：
- **MCP App 原生 UI 资源**（`ui://atelier-board/app.html`）：在支持 MCP Apps 的宿主（如 Google Antigravity 与 Codex 桌面端）中直接在侧边栏嵌入画板；
- **Local Bridge 本地 HTTP + SSE 服务**（默认 `http://127.0.0.1:4173`，端口被占用时自动顺延尝试 `4173–4182`）：可在浏览器中与 Claude Desktop、Claude Code、Codex CLI 等宿主实时双向同步。

DeepSeek Harness 的 Cordis 插件直接在宿主 Web 服务挂载 Local Bridge，并在左侧栏提供画板入口。

---

## 前置构建

若你从源码拉取仓库，先构建单文件前端、MCP 服务端和 DSH 插件（Node.js 20+）：

```bash
npm install
npm run build:all
```

源码构建会生成以下产物。下载对应的 Release 包即可跳过构建。
- `dist-singlefile/index.html`：单文件离线/内嵌画板前端
- `server/dist/mcp-server.mjs`：MCP Server + Local Bridge 服务端
- `plugins/dsh-atelier-board/`：包含内核、画板与工作流技能的 Cordis 插件目录

运行 `npm run pack:release` 会先清空旧目录并在 `release/` 生成七个分发产物及校验文件 `SHA256SUMS.txt`：

1. `atelier-board-v0.5.1.zip`（通用免构建包）
2. `dsh-atelier-board-v0.5.1.zip`（DSH 原生侧栏插件包）
3. `atelier-board-antigravity-plugin-v0.5.1.zip`（Antigravity 插件包）
4. `atelier-board-codex-plugin-v0.5.1.zip`（Codex 桌面端插件包）
5. `atelier-board-claude-code-plugin-v0.5.1.zip`（Claude Code 插件包）
6. `atelier-board-standalone-v0.5.1.html`（纯离线单文件 HTML）
7. `atelier-board-locale-packs-v0.5.1.zip`（独立 JSON 语言包合集、校验脚本与翻译指南）
8. `SHA256SUMS.txt`（以上 7 个产物的 SHA-256 校验清单）

> **路径自动发现**：当 `server/dist/mcp-server.mjs` 与 `dist-singlefile/index.html` 保持仓库默认相对目录时，服务端会自动定位前端 HTML，无需手动指定 `ATELIER_BOARD_HTML`。如需把单文件放到自定义位置，可通过环境变量 `ATELIER_BOARD_HTML=/path/to/index.html` 或参数 `--html=/path/to/index.html` 指定。

### 常用启动参数

| 参数 / 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `--data-dir=<dir>` | 平台用户数据目录 | 指定画板状态、语义稿、MOSS/区域 JSON、标注图与参考拼版的落盘目录 |
| `--http-port=<port>` | `4173`（冲突自动试至 `4182`，之后选择空闲端口） | 指定 Local Bridge 监听端口；MCP App 模式传 `0` 可关闭桥接。`--no-app-tools` 使用空闲端口，`--bridge-only` 要求非零端口 |
| `--html=<path>` / `ATELIER_BOARD_HTML` | 自动相对定位 `dist-singlefile/index.html` | 指定画板前端 HTML 路径 |
| `--no-app-tools` | 关闭 | 仅注册 4 个业务工具，不注册 MCP Apps 内部同步工具（`app_get_state` / `app_sync_state`）与 `ui://` 资源；推荐用于纯 `stdio` + Local Bridge 宿主 |
| `--bridge-only` | 关闭 | 不走 stdio MCP，仅独立启动本地 HTTP + SSE 画板服务（适合浏览器调试或离线目录同步） |
| `ATELIER_BOARD_LOCALE_DIR` | 未设置 | 可选外置自定义 `.json` 语言包目录，启动时只读载入（详见 [i18n-guide.zh-CN.md](./i18n-guide.zh-CN.md)） |

---

Claude Desktop 与 Codex 默认使用跨插件版本的用户数据目录。可通过 `ATELIER_BOARD_DATA_DIR` 或 `--data-dir=<dir>` 覆盖。用户数据目录还没有存档时，服务端会沿用当前工作目录中可读取的旧版 `.atelier-board-data` 存档。

## 1. Google Antigravity（原生侧边栏 MCP App）

Antigravity 原生支持 MCP Apps 侧边栏（`aux_pane`）与全页入口（`global`），推荐以插件目录方式安装，使用 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}` 变量消除任何绝对路径硬编码。

### 方式 A：直接使用预构建插件包（推荐）
将 `atelier-board-antigravity-plugin-v0.5.1.zip` 直接解压到 `~/.gemini/config/plugins/atelier-board/`。

### 方式 B：从源码手动组装
1. 创建插件目录 `~/.gemini/config/plugins/atelier-board/`；
2. 将构建产物复制到插件目录：
   - `dist-singlefile/index.html` → `~/.gemini/config/plugins/atelier-board/dist-singlefile/index.html`
   - `server/dist/mcp-server.mjs` → `~/.gemini/config/plugins/atelier-board/server/dist/mcp-server.mjs`
3. 复制 [插件模板](../examples/antigravity-plugin/)内的 `plugin.json`、`mcp_config.json` 和 `assets/` 到该目录。若需要通用工作流技能，将 [技能模板](./SKILL_TEMPLATE.zh-CN.md) 复制为 `skills/atelier-board-workflow/SKILL.md`。

核心 `mcp_config.json` 示例：

```json
{
  "mcpServers": {
    "board": {
      "command": "node",
      "args": [
        "${PLUGIN_ROOT}/server/dist/mcp-server.mjs",
        "--data-dir=${PLUGIN_DATA}",
        "--http-port=4173"
      ],
      "env": {
        "ATELIER_BOARD_HTML": "${PLUGIN_ROOT}/dist-singlefile/index.html"
      }
    }
  }
}
```

配置完成后在 Antigravity 对话中直接说「打开 Atelier Board 画板」，Agent 调用 `open_atelier_board` 即可在右侧栏直接拉起画板。

---

## 2. Claude Desktop

编辑 Claude Desktop 配置文件：
- **macOS**：`~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**：`%APPDATA%\Claude\claude_desktop_config.json`

在 `mcpServers` 中添加（将 `/path/to/atelier-board` 替换为你的实际目录）：

```json
{
  "mcpServers": {
    "atelier-board": {
      "command": "node",
      "args": [
        "/path/to/atelier-board/server/dist/mcp-server.mjs",
        "--http-port=4173",
        "--no-app-tools"
      ]
    }
  }
}
```

重启 Claude Desktop 后，在对话中让 Claude 调用 `open_atelier_board`，它会返回 `Local Bridge: http://127.0.0.1:4173`；用浏览器打开该地址，点击画板里的「提交给画室」后，通知 Claude 调用 `get_board_state` 即可实时读取你的画布和标注图。（若你的 Claude Desktop 版本启用了 MCP Apps 内嵌渲染，可省略 `--no-app-tools`。）

---

## 3. Claude Code

### 方式 A：直接使用插件包（推荐）
解压 `atelier-board-claude-code-plugin-v0.5.1.zip`（内置 `${CLAUDE_PLUGIN_ROOT}` 与 `--no-app-tools`），通过插件目录加载 MCP 服务和工作流技能：

```bash
claude --plugin-dir /path/to/atelier-board-claude-code-plugin
```

调用 `open_atelier_board` 后，在浏览器打开工具返回的 Local Bridge 地址。

### 方式 B：单独注册 MCP 服务

```bash
claude mcp add atelier-board -- node /path/to/atelier-board/server/dist/mcp-server.mjs --http-port=4173 --no-app-tools
```

也可以使用工作区根目录下的 `.mcp.json`（参见 [examples/claude-code/.mcp.json](../examples/claude-code/.mcp.json)）：

```json
{
  "mcpServers": {
    "atelier-board": {
      "command": "node",
      "args": [
        "/path/to/atelier-board/server/dist/mcp-server.mjs",
        "--http-port=4173",
        "--no-app-tools"
      ]
    }
  }
}
```

若需要让 Claude Code 自动遵循画板协同规范，可将 [SKILL_TEMPLATE.zh-CN.md](./SKILL_TEMPLATE.zh-CN.md) 复制到 `.claude/skills/atelier-board-workflow/SKILL.md`。

---

## 4. Codex

### 桌面端插件（推荐）

解压 `atelier-board-codex-plugin-v0.5.1.zip`（内置 `.agents/plugins/marketplace.json`、`.codex-plugin/plugin.json`、`cwd: "."` 及含 `global` 与 `thread` 两项的 `openai/ui.entrypoints` 数组），可通过官方 CLI 注册本地市场并安装，也可在桌面端插件市场添加：

```bash
codex plugin marketplace add /path/to/atelier-board-codex-plugin
codex plugin add atelier-board@atelier-board
```

重启 Codex Desktop 即可启用插件与内置 `atelier-board-workflow` 技能，同时也可通过 `open_atelier_board` 获取 Local Bridge 浏览器地址。

### 命令行手动配置

编辑 `~/.codex/config.toml`，追加以下段落（Windows 路径建议使用正斜杠 `/` 或单引号原始字符串）：

```toml
[mcp_servers.atelier_board]
command = "node"
args = [
  "/path/to/atelier-board/server/dist/mcp-server.mjs",
  "--http-port=4173",
  "--no-app-tools"
]
```

启动 Codex 后，调用 `open_atelier_board` 获取 `Local Bridge` 链接并在浏览器中打开画板，即可与 Codex 双向协同（AI 可通过 `push_draft_to_board` 与 `sync_prompt_to_board` 实时推送构图与提示词到浏览器画板）。

---

## 5. DeepSeek Harness (DSH)

### 原生侧栏插件（推荐）

解压 `dsh-atelier-board-v0.5.1.zip`，确认插件目录下直接包含 `package.json`。使用 DSH 官方命令（或 `pnpm`）安装到目标 profile：

```bash
dsh plugin --profile desktop add /path/to/dsh-atelier-board
```

重启 DSH 后点击左侧栏常驻的 **「Atelier Board」** 图标即可独立打开画板，无需先由 AI 启动。点击画板内的「提交给画室」会先保存当前状态与 PNG，再按画板版本去重并串行触发 DSH 对话草稿（保留已有未发送草稿，不会强行覆盖），画板语言也会自动跟随 DSH 当前语言同步。

已手动配置旧版 MCP 接入的用户请移除旧 `mcp-atelier-board` 条目，避免同一会话出现两套画板工具。

### 手动 MCP 接入

也可以通过 `@deepseek-ai/dsh-mcp-client` 使用通用包中的 stdio MCP Server，并在浏览器打开 Local Bridge。

编辑对应 profile 的 patch 文件（通常为 `~/.dsh/profiles/desktop/cordis.patch.yml`，也可直接参考 [examples/dsh/cordis.patch.snippet.yml](../examples/dsh/cordis.patch.snippet.yml)），在文件末尾追加：

```yaml
- insert:
    - id: mcp-atelier-board
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: atelier-board
        transport: stdio
        command: node
        args:
          - '/path/to/atelier-board/server/dist/mcp-server.mjs'
          - '--http-port=4173'
          - '--no-app-tools'
        toolCallTimeoutMs: 60000
```

保存并重启 DeepSeek Harness 后，模型将获得以下 4 个业务工具：
- `mcp__atelier-board__open_atelier_board`
- `mcp__atelier-board__get_board_state`
- `mcp__atelier-board__push_draft_to_board`
- `mcp__atelier-board__sync_prompt_to_board`

在对话中让 DSH 先调用 `mcp__atelier-board__open_atelier_board`，在浏览器打开返回的 `Local Bridge` 链接即可开始实时交互。

---

## 6. 纯离线 / 零 MCP 兜底模式

即使你的对话环境不支持任何 MCP（例如网页版 ChatGPT / Gemini / DeepSeek 网页端），Atelier Board 依然可以独立运行：

- **双击打开**：直接用浏览器打开单文件 `atelier-board-standalone-v0.5.1.html`（也可在解压目录运行 `node server/dist/mcp-server.mjs --bridge-only` 并打开输出的地址。源码仓库构建后可运行 `npm run bridge`）；
- **剪贴板交互**：在画板右侧「手动导出 / 兜底工具」中一键复制语义稿（Markdown）、MOSS 单行 JSON、通用区域 JSON，以及复制/下载 `annotated.png` 与 `reference-sheet.png` 贴给任意 AI；
- **本地目录同步**：在 Chrome / Edge 中点击「同步到本地目录」（基于 File System Access API），一键将 `atelier-context.md`、`annotated.png`、`reference-sheet.png` 等产物同步到指定目录；当参考图清空或切换输出意图时，画板会自动清理该目录中已失效的托管旧产物。

---

## 常见问题排查

1. **浏览器打不开 `http://127.0.0.1:4173`**：
   - 先调用一次 `open_atelier_board`，查看返回的 `Local Bridge:` 实际端口（当 `4173` 被占用时，服务端会自动顺延监听 `4174–4182`）；
   - 确认 Node.js 版本为 `20+`，且 `server/dist/mcp-server.mjs` 与 `dist-singlefile/index.html` 均已构建。
2. **工具数量与模型可见性说明**：
   - **DSH 原生插件**与**传入 `--no-app-tools` 的纯 `stdio` 模式**仅注册 4 个业务工具（`open_atelier_board`、`get_board_state`、`push_draft_to_board`、`sync_prompt_to_board`）；
   - **默认 MCP App 模式**（如 Antigravity / Codex 桌面端插件）会额外注册 2 个供内嵌 UI 通信的内部工具（`app_get_state` / `app_sync_state`，标记 `_meta.ui.visibility: ["app"]`），遵循 MCP Apps 规范的宿主会自动对模型隐藏它们；若宿主不支持该过滤，请在配置参数中追加 `--no-app-tools`。
3. **校对 Release 产物完整性**：
   - 使用 `release/SHA256SUMS.txt` 核验下载的文件（Linux/macOS 运行 `sha256sum -c SHA256SUMS.txt`，Windows 运行 `Get-FileHash`）。
