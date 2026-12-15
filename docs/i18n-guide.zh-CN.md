> **Language**: [English](./i18n-guide.md) | **简体中文**

# Atelier Board 多语言与自定义语言包指南

Atelier Board 内置 **简体中文（`zh`）**、**英文（`en`）** 与 **韩文（`ko` / 한국어）** 三套完整语言包，并支持通过独立 `.json` 文件免构建扩展任意其他语种。

---

## 1. 切换语言

- **顶栏选择**：在右上角紧凑语言下拉框中切换任意内置或已导入语言（`中文` / `English` / `한국어`）。
- **URL 参数**：打开画板时可附带 `?lang=ko`、`?lang=en`、`?lang=zh` 或自定义语言标识（如 `?lang=ja`）。
- **自动识别**：未指定参数与本地偏好时，自动匹配浏览器或宿主语言（含 DeepSeek Harness 侧栏语种透传），未匹配语种默认回退为英文。

---

## 2. 零构建添加其他语种（适合所有用户）

无需安装 Node.js 或重新打包，只需 3 步即可为画板添加日语、法语、西班牙语等任意语言：

1. **获取英文基准模板**：
   - 点击顶栏语言下拉框 → **`+ 语言包管理…`** → **`导出英文翻译模板 (.json)`**；或者
   - 直接解压发行包中的 `atelier-board-locale-packs-v0.5.1.zip`，取其中的 `locales/en.json`。
2. **修改元信息并翻译词条**：
   ```json
   {
     "schemaVersion": "1",
     "locale": "ja",
     "htmlLang": "ja",
     "nativeName": "日本語",
     "englishName": "Japanese",
     "fallback": "en",
     "ui": {
       "boardTitle": "Atelier Board · 構図とレビュー"
     },
     "core": {
       "draftKind.subject": "被写体"
     }
   }
   ```
   - 请保留 `{0}`、`{1}` 等占位符数量一致（允许按目标语种语序调整前后位置）。
   - **支持部分翻译**：未填写或留空的词条会自动安全回退到 `fallback`（默认 `en`），不会白屏或报错。
   - 单个语言包体积上限为 `512 KiB`，最多同时安装 20 个自定义语言包。
3. **在画板内直接导入**：
   - 点击顶栏语言下拉框 → **`+ 语言包管理…`** → **`导入语言包 (.json)`**。
   - 导入通过校验后会立即切换生效并持久化保存在浏览器 `localStorage` 中；也可随时在同一弹窗中移除自定义语言包。

---

## 3. 进阶：命令行校验与服务端外置语言包

### 校验语言包完整性
在源码仓库或解压后的 `atelier-board-locale-packs-v0.5.1.zip` 目录中执行：

```bash
# 源码仓库内：
npm run i18n:check -- path/to/ja.json

# 或在解压后的语言包目录直接免依赖运行：
node check-locale-pack.mjs path/to/ja.json
```

脚本会检查元信息、拦截原型污染键、核对全部 `{0}` 占位符一致性，并输出 `ui` 与 `core` 翻译覆盖率。

### 在 MCP Server / DSH 后端加载自定义语言包
如果你希望 `get_board_state` 导出的语义稿、ComfyUI `Note` 节点与服务端校验提示也使用你的自定义 `.json` 语言包，可配置环境变量：

```bash
ATELIER_BOARD_LOCALE_DIR=/path/to/my-locales
```

服务端启动时会自动只读加载该目录下的普通 `.json` 文件（跳过符号链接，单文件 `<= 512 KiB`，最多 20 个），非法文件会记录告警并安全跳过。

---

## 4. 向仓库贡献内置语言（PR 指南）

1. 在 `src/i18n/locales/` 新增完整的 `<locale>.json`（覆盖 `ui` 与 `core` 全部键）。
2. 在 `src/i18n/schema.ts` 的 `BUILTIN_LOCALES` 与 `src/i18n/registry.ts` 中注册该语种。
3. 运行 `npm run i18n:check` 与 `npm test` 确认键名、非空与占位符 100% 对齐。
