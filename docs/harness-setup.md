> **Language**: **English** | [简体中文](./harness-setup.zh-CN.md)

# Multi-Harness Setup Guide

Atelier Board's server (`server/dist/mcp-server.mjs`) is a **zero-runtime-dependency** single-file ESM MCP server with two built-in channels:
- **MCP Apps Embedded UI (`ui://atelier-board/app.html`)**: Renders the board natively inside MCP Apps hosts such as Google Antigravity and Codex Desktop.
- **Local Bridge (HTTP + SSE, default `http://127.0.0.1:4173`, auto-probing `4173–4182`)**: Opens in any browser for real-time bidirectional sync with Claude Desktop, Claude Code, Codex CLI, or manual DSH MCP setups.

For **DeepSeek Harness (DSH)**, the dedicated Cordis plugin mounts Local Bridge directly inside DSH's web server and adds a permanent **Atelier Board** icon in the left sidebar—no agent call required to open the canvas.

---

## Building from Source (or Using Release Bundles)

Skip this step if you downloaded a prebuilt bundle from GitHub Releases. Otherwise (Node.js 20+):

```bash
npm install
npm run build:all
```

To assemble all 7 prebuilt release bundles and `release/SHA256SUMS.txt`:

```bash
npm run pack:release
```

Generated artifacts in `release/`:
1. `atelier-board-v0.5.1.zip` — universal prebuilt bundle (all docs & harness templates)
2. `dsh-atelier-board-v0.5.1.zip` — DeepSeek Harness native sidebar plugin
3. `atelier-board-antigravity-plugin-v0.5.1.zip` — Google Antigravity standalone plugin
4. `atelier-board-codex-plugin-v0.5.1.zip` — Codex Desktop standalone plugin
5. `atelier-board-claude-code-plugin-v0.5.1.zip` — Claude Code standalone plugin
6. `atelier-board-standalone-v0.5.1.html` — pure offline single-file HTML
7. `atelier-board-locale-packs-v0.5.1.zip` — standalone JSON locale packs (`en`, `zh`, `ko`), checker script, and translation guide
8. `SHA256SUMS.txt` — SHA-256 checksums for all 7 artifacts

> **Automatic HTML discovery**: When `server/dist/mcp-server.mjs` and `dist-singlefile/index.html` keep their default relative layout, the server locates the frontend automatically. Override anytime via `ATELIER_BOARD_HTML=/path/to/index.html` or `--html=/path/to/index.html`.

### Server CLI Flags

| Flag / Env Var | Default | Description |
| --- | --- | --- |
| `--data-dir=<dir>` | Per-user application data directory | Persistence directory for state JSON, semantic brief, MOSS/regional JSON, annotated PNG, and reference sheet |
| `--http-port=<port>` | `4173` (probes up to `4182`, then uses a free port) | Local Bridge port; pass `0` to disable Local Bridge in MCP App mode. `--no-app-tools` uses a free port and `--bridge-only` requires a nonzero port |
| `--html=<path>` / `ATELIER_BOARD_HTML` | Auto-resolved `dist-singlefile/index.html` | Custom frontend HTML path |
| `--no-app-tools` | Off | Registers **only the 4 business tools** (omits `app_get_state`, `app_sync_state`, and `ui://` resource); recommended for pure `stdio` + Local Bridge hosts |
| `--bridge-only` | Off | Starts Local Bridge HTTP + SSE only without stdio MCP |
| `ATELIER_BOARD_LOCALE_DIR` | Unset | Optional directory of custom `.json` locale packs loaded read-only on startup (see [i18n-guide.md](./i18n-guide.md)) |

---

Claude Desktop and Codex use a per-user data directory shared across plugin versions by default. Set `ATELIER_BOARD_DATA_DIR` or pass `--data-dir=<dir>` to override it. On first use of the new default, a readable legacy `.atelier-board-data` in the working directory is reused if the per-user state file is absent.

## 1. Google Antigravity (Native Sidebar MCP App)

Antigravity natively renders MCP Apps in `aux_pane` and `global` slots using `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` (zero hardcoded paths).

### Option A: Prebuilt Release Zip
Extract `atelier-board-antigravity-plugin-v0.5.1.zip` directly into `~/.gemini/config/plugins/atelier-board/`.

### Option B: Manual Assembly from Source
Copy `dist-singlefile/index.html`, `server/dist/mcp-server.mjs`, [examples/antigravity-plugin/](../examples/antigravity-plugin/) (`plugin.json`, `mcp_config.json`, `assets/`), and optionally copy [SKILL_TEMPLATE.md](./SKILL_TEMPLATE.md) to `skills/atelier-board-workflow/SKILL.md`.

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

Ask Antigravity to *"Open Atelier Board"*—`open_atelier_board` launches the canvas in the side pane.

---

## 2. Claude Desktop

Edit your Claude Desktop config:
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`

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

Restart Claude Desktop, ask Claude to call `open_atelier_board`, and open the returned `Local Bridge` URL in your browser. *(If your Claude Desktop version supports MCP Apps inline rendering, you may omit `--no-app-tools`.)*

---

## 3. Claude Code

### Option A: Prebuilt Plugin Bundle (Recommended)
Extract `atelier-board-claude-code-plugin-v0.5.1.zip` (preconfigured with `${CLAUDE_PLUGIN_ROOT}` and `--no-app-tools`):

```bash
claude --plugin-dir /path/to/atelier-board-claude-code-plugin
```

### Option B: Standalone MCP Registration

```bash
claude mcp add atelier-board -- node /path/to/atelier-board/server/dist/mcp-server.mjs --http-port=4173 --no-app-tools
```

Or use a workspace `.mcp.json` (see [examples/claude-code/.mcp.json](../examples/claude-code/.mcp.json)). Copy [SKILL_TEMPLATE.md](./SKILL_TEMPLATE.md) to `.claude/skills/atelier-board-workflow/SKILL.md` to enable the workflow skill.

---

## 4. Codex

### Codex Desktop Plugin (Recommended)
Extract `atelier-board-codex-plugin-v0.5.1.zip` (includes `.agents/plugins/marketplace.json`, `.codex-plugin/plugin.json`, `cwd: "."`, and `openai/ui.entrypoints` with `global` and `thread` entries), then install via the official CLI:

```bash
codex plugin marketplace add /path/to/atelier-board-codex-plugin
codex plugin add atelier-board@atelier-board
```

Restart Codex Desktop to activate the plugin and its bundled `atelier-board-workflow` skill.

### Codex CLI Manual Config
Append to `~/.codex/config.toml` (use forward slashes `/` on Windows):

```toml
[mcp_servers.atelier_board]
command = "node"
args = [
  "/path/to/atelier-board/server/dist/mcp-server.mjs",
  "--http-port=4173",
  "--no-app-tools",
]
```

---

## 5. DeepSeek Harness (DSH)

### Native Sidebar Plugin (Recommended)
Extract `dsh-atelier-board-v0.5.1.zip` (ensure the folder directly contains `package.json`) and install it into your target profile:

```bash
dsh plugin --profile desktop add /path/to/dsh-atelier-board
```

Restart DeepSeek Harness and click **Atelier Board** in the left sidebar anytime—no agent trigger needed. Clicking **Push to Studio** saves the board + PNGs and queues a draft prompt into DSH without overwriting existing unsent drafts (deduplicated by board revision). The canvas language also syncs automatically with DSH's locale.

> If you previously configured manual `mcp-atelier-board` in `cordis.patch.yml`, remove that older entry to avoid duplicate tools.

### Manual MCP Integration (Alternative)
Append [examples/dsh/cordis.patch.snippet.yml](../examples/dsh/cordis.patch.snippet.yml) to `~/.dsh/profiles/desktop/cordis.patch.yml`:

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

---

## 6. Offline / Zero-MCP Mode

Works with any web chat UI (ChatGPT, Gemini, DeepSeek Web, etc.):
- **Double-click** `atelier-board-standalone-v0.5.1.html` (or run `node server/dist/mcp-server.mjs --bridge-only` from the extracted package and open the printed URL. In the source checkout, use `npm run bridge` after building);
- **Clipboard export**: Copy Markdown semantic brief, MOSS single-line JSON, Regional Area JSON, `annotated.png`, or `reference-sheet.png` directly;
- **Local directory sync**: In Chrome / Edge, click **Sync to Local Folder** (File System Access API) to keep files synced on disk; stale optional exports are cleaned automatically when removed or invalidated.

---

## Troubleshooting

1. **Browser cannot reach `http://127.0.0.1:4173`**:
   - Call `open_atelier_board` and check the returned `Local Bridge:` port (if `4173` is busy, the server probes `4174–4182` automatically).
   - Verify Node.js `20+` and that `server/dist/mcp-server.mjs` and `dist-singlefile/index.html` exist.
2. **Tool count & model visibility**:
   - **Native DSH plugin** and **`--no-app-tools` stdio mode** expose strictly 4 business tools (`open_atelier_board`, `get_board_state`, `push_draft_to_board`, `sync_prompt_to_board`).
   - **Default MCP App mode** additionally registers 2 internal UI sync tools (`app_get_state`, `app_sync_state`) marked `_meta.ui.visibility: ["app"]`; MCP Apps hosts hide them from the model automatically. If your host does not filter them, add `--no-app-tools`.
3. **Verifying release checksums**:
   - Compare downloaded files against `release/SHA256SUMS.txt` (`sha256sum -c SHA256SUMS.txt` on Linux/macOS or `Get-FileHash` on Windows).
