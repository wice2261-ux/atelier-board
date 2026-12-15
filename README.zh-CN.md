> **Language**: [English](./README.md) | **简体中文**

# Atelier Board

**实时交互式 AI 提示词生成与构图修改辅助画板。**

[![在线试玩 Live Demo](https://img.shields.io/badge/Live%20Demo-%E6%B5%8F%E8%A7%88%E5%99%A8%E7%9B%B4%E6%8E%A5%E8%AF%95%E7%8E%A9-7c3aed?style=for-the-badge)](https://wice2261-ux.github.io/atelier-board/?lang=zh)
[![Release v0.4.1](https://img.shields.io/github/v/release/wice2261-ux/atelier-board?style=for-the-badge&color=0ea5e9)](https://github.com/wice2261-ux/atelier-board/releases/latest)
[![Glama MCP](https://img.shields.io/badge/Glama-MCP%20%E7%9B%AE%E5%BD%95-6366f1?style=for-the-badge)](https://glama.ai/mcp/servers/wice2261-ux/atelier-board)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=for-the-badge)](./LICENSE)

> **免安装在线试玩**：点击打开 **[Live Demo](https://wice2261-ux.github.io/atelier-board/?lang=zh)**，即可在浏览器零依赖体验拖拽构图、单点透视、参考图取色、ComfyUI/A1111/NovelAI 元数据复活与原生 `.workflow.json` 导出。

Atelier Board 把「怎么描述构图、光线、多图参考和改稿位置」从纯文字扯皮变成直观的可视化画布，并通过 **MCP App / Local Bridge / 单文件离线 HTML** 三种形态与主流 AI Agent 实时双向协同。

- **面向非科班 AI 创作者**：不懂透视、机位、布光与构图术语也没关系——拖几个框、拉一根主光或物体指向箭头、从几张参考图里截出想要的局部叠在一起，画板自动把你的直觉翻译成高信噪比语义稿和标注图交给 AI。
- **面向专业美术与资深提示词作者**：提供精确像素与归一化坐标、三分法/对角线/黄金分割参考线、多图叠加参考与隐形光影层、**多平台图像元数据自动复活**（ComfyUI / A1111-Forge / NovelAI / 压缩 PNG / WebP & JPEG EXIF）、幽灵蓝图叠加、多轮历史快照与词级 Diff 对比，以及 `FIX / ADD / MOVE / KEEP / DEL` 多轮精准差异评审闭环。

---

## 界面演示（人 ↔ AI 双向实时协同）

<table>
  <tr>
    <th width="50%">Draft：AI 铺稿 → 人手拖框微调 → AI 回写提示词</th>
    <th width="50%">Critique：AI 提出诊断建议框 → 人工点 Accept 精准改词</th>
  </tr>
  <tr>
    <td><img src="./docs/assets/demo-ai-draft.gif" alt="Draft 人机双向交互演示" width="100%" /></td>
    <td><img src="./docs/assets/demo-ai-critique.gif" alt="Critique AI 诊断建议交互演示" width="100%" /></td>
  </tr>
</table>

<details>
<summary>更多演示：单机画布功能与 ComfyUI PNG 元数据复活</summary>

<table>
  <tr>
    <th width="50%">Draft 构图草案（实时同步侧栏）</th>
    <th width="50%">Critique 差异评审（元数据复活 + 幽灵蓝图）</th>
  </tr>
  <tr>
    <td><img src="./docs/assets/demo-draft.gif" alt="Draft 构图草案演示" width="100%" /></td>
    <td><img src="./docs/assets/demo-critique.gif" alt="Critique 差异评审演示" width="100%" /></td>
  </tr>
</table>

</details>

---

## 核心特性

### 0. 多语种独立语言包（`EN / 中文 / 한국어` + 自定义语种）与 `简洁 / 专业` 渐进式视图
- **零依赖模块化语言包**：内置完整 **简体中文（`zh`）**、**英文（`en`）** 与 **韩文（`ko` / 한국어）** 三套 JSON 语言包（自动跟随 `?lang=en|zh|ko`、本地偏好、DSH 宿主语种或浏览器语言），顶栏通过紧凑语种下拉框一键切换不丢画布；
- **免构建扩展任意其他语种**：通过顶栏下拉框 **`+ 语言包管理…`** 导出英文模板（或解压 `atelier-board-locale-packs-v0.5.1.zip`），翻译任意部分词条后直接导入生效（缺失词条自动安全回退英文），也支持 `npm run i18n:check` 校验与服务端 `ATELIER_BOARD_LOCALE_DIR` 外置加载，详见 [多语言与自定义语言包指南](./docs/i18n-guide.zh-CN.md)；
- **`简洁 / 专业`（`Simple / Pro`）双视图（默认「简洁」）**：新手打开画板只看到「画框 + 箭头 + 参考图 + 提交」4 个核心入口，精确坐标、旋转数值、朝向罗盘、视平线、草图笔、色板权重与模型预设均默认折叠在带计数提示的「更多参数」内，避免首屏劝退；专业创作者点一下顶栏「专业」即可全部平铺展开；
- 界面文案、Markdown 语义稿、编译校验提示、PNG 标注图与参考拼版短标签均自动跟随当前语种，底层工程 JSON 跨语种 100% 互通。

### 1. 前期构图草案（Draft）
- **直观空间标注、自由旋转与主体水平朝向罗盘**：支持 `主体 / 区域 / 文字 / 装饰` 4 类元素框、层级排序、锁定（`LOCK`）、4 种构图参考线、**元素框自由旋转**（`-180°` ~ `180°` 旋转手柄 + `Shift` 15° 吸附、局部轴 8 向缩放与出画延伸），以及**俯视主体水平朝向罗盘**（`-180°` ~ `180°` 连续旋转与 6 档方位词精准翻译：正对 / 微侧 / 3/4 侧面 / 正侧面 / 斜背影 / 纯背影，可与 `gaze` 视线箭头组合表达“背身回眸”，Critique 亦支持设置期望朝向）。
- **摄影控制、可拖拽视平线与单点灭点**：结构化配置景别、机位俯仰、焦段感、景深与对焦元素绑定（`◎` 焦点微标），画布支持一键开启并直接拖拽**视平线**（高度、荷兰角倾角 `Shift` 5° 吸附及可选**单点灭点 1-Point VP** 放射引导线）。
- **2 种轻量 SVG 自由草图笔（`F` / `C`）**：支持**引导动线笔**（自动平滑 + 末端方向箭头，画 S/C 型视觉动线）与**自由轮廓笔**（画粗略姿态、前景遮挡或不规则圈选），经 RDP 抽稀保持轻快，带 `S1/S2…` 编号与形态趋势语义描述。
- **3 种矢量方向箭头（双端框体吸附 + 主光色温/光质）**：
  - **主光方向（`light`）**：表达主光源入射方向、受光面，并支持**色温**（暖金 / 中性白 / 冷青 / 霓虹或自定义光色）与**光质**（柔光 / 硬光 / 轮廓逆光）；
  - **视线朝向（`gaze`）**：表达角色注视方向与人物视线互动；
  - **物体指向（`direction`）**：配合纵深倾向（`平面 / 冲向镜头 / 远离镜头`）表达透视冲击力；
  - **双端框体吸附联动**：拖拽端点自动吸附到元素框/评审框（按 `Alt` 临时跳过），随框移动/缩放/旋转实时跟随并在语义稿中显式写出绑定关系。
- **色彩与明度色调盘（含参考图一键取主色）**：结构化配置明度影调（高调 / 中间调 / 低调 / 强明暗对比）、饱和度倾向与最多 5 组带占比的角色色块（主色 / 辅色 / 点缀色），内置经典预设并支持**直接从任意 `Ref A–F` 或评审底图浏览器零依赖提取主色**；语义稿自动将 HEX 译为可读双语色名，且仅在设置了色板时于 `annotated.png` 底部附带一条窄色卡条。
- **8 套经典构图模板库与实时构图体检（Linter）**：内置三分法人像、单点透视走廊、对角线动势、双人 OTS 过肩、海报图文、黄金引导线风景、电商静物与双栏分镜 8 套全链路联动模板（按实际比例渲染 SVG 缩略图，支持保留当前画幅与 `Ctrl+Z` 撤回）；轻量非阻断体检抽屉实时提示锁区冲突、极小文字框长文案、区域 8px 对齐与元素过密等问题，点击直达定位。
- **AI 反向铺稿与共享定稿提示词卡片**：在对话里先聊想法，由 AI 调用 `push_draft_to_board` 把初版构图（含目标模型预设、色调盘与区域权重）推到画板上直接拖框微调；Draft 与 Critique 共享「提示词基底 / 定稿」卡片，支持一键复制正/负向提示词、手动存快照与查看历史 Diff；在 Draft 下按 `Ctrl+V` 可直接粘贴剪贴板图片到 `Ref A–F` 参考条。

### 2. 多图叠加参考（Ref A–F，支持 Draft 与 Critique 双模式）
- 最多加载 6 张参考素材（自动压缩至长边 1024px 保持轻快），点击任意参考图进入**多对象裁选工作台**：
  - 复用主画布元素框与 3 种矢量箭头工具，可在同一张参考图上自由绘制**多个裁选框**与**多根指示箭头**（支持移动、8 向缩放、端点拖拽与一键「选整张图」）；
  - 参考维度默认选 **`无`**（完全以你的自定义标签与说明为准），也可快捷标记为背景 / 角色 / 服装 / 打光 / 风格 / 姿势；
  - 支持将裁剪贴片叠入 **Draft 构图画布** 或直接叠入 **Critique 成品评审画布**，独立调节透明度、👁️ 显隐与 **双向镜像翻转（`Flip X / Flip Y`）**（画布、导出快照、源图箭头与语义稿镜像提示全链路同步）；
  - 提交给 AI 时自动生成 `annotated.png`（主画布合成标注图）+ `reference-sheet.png`（多图参考拼版），让多模态模型一眼看懂每张图取了哪里、指向哪里。

### 3. 出图差异评审与多轮迭代（Critique）
- **多平台图像元数据复活与 `Ctrl+V` 贴图**：拖入或直接 `Ctrl+V` 粘贴生成结果图，自动解析 **ComfyUI PNG**（含 `zTXt`/压缩 `iTXt` 与 `[NaN]` JSON）、**A1111 / Forge `parameters`**、**NovelAI** 以及 **WebP / JPEG EXIF & XMP** 中的正/负向提示词、模型、LoRA、采样器、调度器、步数、CFG、Guidance、Shift 与 Seed。
- **5 种差异原语与 3 种评审策略**：
  - **增量改稿（`incremental`）**：基于原图提示词或 AI 回写基底，用 `FIX / ADD / MOVE / KEEP / DEL`（`DEL` 以亮紫虚线叉标明确移除多余物体）精准做最小扰动修改；
  - **参考改创（`reference-remix`）**：无原提示词或借图重做，直接把底图和叠加参考片作为构图氛围参考重起新稿；
  - **迭代复原（`iterative-restore`）**：双图对照（按住看原图），同时把目标图与当前出图送给 AI 逐轮逼近。
- **AI 缺陷诊断回推与人工审核队列**：支持让 AI 先审视成图并通过 `push_draft_to_board(critiqueSuggestions)` 将候选缺陷框推回画板（独立虚线 + `AI` 角标渲染，未采纳前与正式修改指令及 `annotated.png` 彻底隔离）；在侧栏独立「AI 建议」区逐条点击 **「+ 采纳」**（转正为正式可编辑差异条目）或 **「✕」** 忽略，清晰区分于下方差异条目的 `✓` 已解决勾；若在 AI 诊断期间画布已发生变更，建议区顶部会自动展示陈旧提示与**旧版 vs 当前构图并排对比**。
- **实时回写基底、并发布局可视化对照与多轮历史 Diff**：AI 定稿新一轮提示词（支持英文、中文或中英混合）后调用 `sync_prompt_to_board` 回写画板、自动归档最近 30 条历史快照并刷新幽灵蓝图。若你在 AI 生成期间又移动了框体，画板会自动追踪独立 `layoutRevision`、保住你的新移动（连 MOSS 回写也不会覆盖新构图），在 **「基于较早的画布布局」** 横幅内直接展示**左旧右新微型并排 SVG 对比卡**、位移摘要与**一键在主画布叠显旧布局**开关，并提供 **「按新布局重新生成 / 退回之前布局 / 忽略」** 一键决策。

### 4. 三种内置输出方言与目标模型预设（零代码适配主流模型）
- **目标生图模型与提示词语言预设**：在画板直接声明目标模型（`自动 / FLUX / Qwen-Image / SDXL-Illustrious / NovelAI / Midjourney / 自定义`）与提示词语言偏好（默认**英文**，可选中文、自动或切换**自定义**自行输入韩语、日语、法语等任意语言），自动注入语义稿引导 AI 匹配对应语法。
- **纯画面空间讨论**：输出面向自然语言模型（FLUX / Qwen-Image / SD 3.5）与标签模型（SDXL / Pony / Illustrious / NovelAI）的高信噪比 Markdown 语义稿；
- **MOSS JSON 版式**：双向编译 `abs_centralized yxyx` 单行 JSON，内置 16 像素对齐与越界校验，支持粘贴导入；
- **通用区域 / ComfyUI Area（含原生节点工作流与矢量语义注入）**：编译为 `atelier-regional-area/v1` JSON（8 像素对齐 `area_px_8`、`area_pct`、区域权重 `strength` `0.1–2.0`、4 位小数 `bbox_xyxy_norm` 与可选 `vector_cues` 矢量光影/方向提示），并可直接预览、复制或下载 **100% 原生 ComfyUI LiteGraph `.workflow.json`**（`CLIPTextEncode` → `ConditioningSetArea` / `ConditioningSetAreaPercentage` 像素与百分比双模式 → 级联 `ConditioningCombine` + `EmptyLatentImage`，零第三方自定义节点依赖，自动将锚定与全局矢量语义注入对应提示词并支持面板一键开关）。
- **按需纯净控制图导出（`sketch-control.png` & `inpaint-mask.png`）**：在手动导出区提供剥离网格、底图、彩框与编号徽章的 1:1 纯净 PNG 导出与复制——**纯净草图**（黑底白线 Scribble / 白底黑线线稿，支持勾选仅自由轮廓排除引导动线）与**纯净遮罩**（Draft 默认排除锁定区，若全部可见图层均锁定则回退覆盖全部可见层并给出提示；Critique 默认排除 `KEEP` 并为 `MOVE` 自动合并原位与目标双框，支持仅当前选中框、反选、叠加全画布闭环轮廓与 0–32px 边缘羽化）；联网时支持一键按需落盘或清除服务端目录中的控制图，供 `get_board_state` 返回磁盘路径对接本地 ControlNet / Inpaint 管线，且绝不占用 VLM 的 3 MiB / 5 MiB 内联图片预算。

---

## 架构概览

项目严格分离 **结构层** 与 **适配层**，支持三种运行形态无缝复用同一套核心逻辑：

```mermaid
flowchart LR
  subgraph Core["结构层 · src/core + src/canvas"]
    S["统一文档模型<br/>schema.ts"]
    D["方言注册表<br/>MOSS / 区域 / 语义透镜"]
    M["ComfyUI PNG<br/>元数据复活"]
    C["SVG 画布与多图裁选<br/>PNG / 拼版渲染"]
  end

  subgraph Adapter["适配层 · src/adapters + server"]
    A1["Antigravity MCP App<br/>原生侧边栏"]
    A2["Local Bridge<br/>HTTP + SSE 联动"]
    A3["单文件离线 HTML<br/>剪贴板 / 本地目录"]
    MCP["MCP Server<br/>4 个模型可见工具"]
  end

  Core --> Adapter
  MCP -->|"Antigravity / Claude / Codex / DSH"| AI["AI Agent"]
```

---

## 3 分钟快速上手

### 环境要求
- Node.js `20+`

### 1. 通过 `npx` 免克隆启动，或从源码构建

```bash
# 方式 A：直接通过 npm 一键运行（适用于 Claude Desktop / Codex CLI / Claude Code）
npx -y atelier-board --no-app-tools

# 方式 B：仅启动浏览器 Local Bridge 本地画板（默认 http://127.0.0.1:4173）
npx -y atelier-board --bridge-only

# 方式 C：克隆仓库从源码构建（或直接下载 GitHub Release 免构建压缩包）
npm install
npm run build:all
```

构建会生成以下产物：
- `dist-singlefile/index.html`：单文件离线 / 嵌入画板
- `server/dist/mcp-server.mjs`：MCP Server + Local Bridge 服务端
- `plugins/dsh-atelier-board/`：可安装的 DSH 原生侧栏插件

### 2. 选择你的接入方式

| 使用场景 | 接入方式 | 详细配置 |
| --- | --- | --- |
| **Google Antigravity** | 原生侧边栏 MCP App（`${PLUGIN_ROOT}`） | [指南 §1](./docs/harness-setup.zh-CN.md#1-google-antigravity原生侧边栏-mcp-app) · [模板](./examples/antigravity-plugin/) |
| **Claude Desktop** | `claude_desktop_config.json` + Bridge | [指南 §2](./docs/harness-setup.zh-CN.md#2-claude-desktop) · [配置](./examples/claude-desktop/claude_desktop_config.json) |
| **Claude Code** | 标准插件包 / `.mcp.json` | [指南 §3](./docs/harness-setup.zh-CN.md#3-claude-code) · [模板](./examples/claude-code-plugin/) |
| **Codex 桌面端** | 标准插件包（侧栏与面板入口） | [指南 §4](./docs/harness-setup.zh-CN.md#4-codex) · [模板](./examples/codex-plugin/) |
| **Codex CLI** | `~/.codex/config.toml` + Bridge | [指南 §4](./docs/harness-setup.zh-CN.md#4-codex) · [配置](./examples/codex/config.toml) |
| **DeepSeek Harness** | Cordis 原生侧栏插件 | [指南 §5](./docs/harness-setup.zh-CN.md#5-deepseek-harness-dsh) · [源码](./plugins/dsh-atelier-board/) |
| **纯浏览器 / 离线** | `dist-singlefile/index.html` / Bridge | [指南 §6](./docs/harness-setup.zh-CN.md#6-纯离线--零-mcp-兜底模式) |

安装 DSH 原生插件时，直接执行 `dsh plugin --profile desktop add <解压目录>`（或按 `file:` 依赖加入当前 profile 并合并 `cordis.patch.yml`），重启后点击左侧栏「Atelier Board」即可独立打开画板；Claude Code 可用 `claude --plugin-dir <解压目录>` 加载，Codex 桌面端可用 `codex plugin marketplace add <解压目录> && codex plugin add atelier-board@atelier-board` 一键安装；执行 `npm run pack:release` 会同步生成 7 个免构建分发包（含独立语言包合集 `atelier-board-locale-packs-v0.5.1.zip`）与 `release/SHA256SUMS.txt` 校验清单。

### 3. 给你的 AI 装上通用协同工作流

将 [docs/SKILL_TEMPLATE.zh-CN.md](./docs/SKILL_TEMPLATE.zh-CN.md) 复制为你的 Agent Skill 或 System Prompt，AI 即可掌握 Draft / 多图叠加参考 / Critique 三策略与 4 个 MCP 工具的标准协作节奏。

---

## 文档导航

- [通用 Agent 协同工作流模板（SKILL_TEMPLATE.zh-CN.md）](./docs/SKILL_TEMPLATE.zh-CN.md)
- [模型适配与方言扩展手册（model-adaptation.zh-CN.md）](./docs/model-adaptation.zh-CN.md)
- [5 大 Agent Harness 标准接入指南（harness-setup.zh-CN.md）](./docs/harness-setup.zh-CN.md)
- [多语言与自定义语言包指南（i18n-guide.zh-CN.md）](./docs/i18n-guide.zh-CN.md)

---

## 开发与测试

```bash
# 启动 Vite 开发服务器
npm run dev

# 运行全量单元测试
npm test

# 构建常规前端产物
npm run build

# 构建单文件前端、MCP 服务端与 DSH 插件
npm run build:all

# 一键打包 GitHub Release 免构建分发包（输出至 release/）
npm run pack:release

# 仅启动 Local Bridge 本地服务（默认 http://127.0.0.1:4173）
npm run bridge

# 运行打包后 MCP Server 的 stdio 端到端冒烟测试
ATELIER_BOARD_SMOKE_STDIO=1 npm test -- server/__tests__/mcp-server.test.ts -t "打包产物通过 stdio"
```

---

## Glama MCP 目录与在线调试

[![Glama Score](https://glama.ai/mcp/servers/wice2261-ux/atelier-board/badges/score.svg)](https://glama.ai/mcp/servers/wice2261-ux/atelier-board)

前往 [Glama 上的 Atelier Board 收录页](https://glama.ai/mcp/servers/wice2261-ux/atelier-board) 可以：
- 浏览服务暴露的 MCP 工具与质量/安全评分
- 在本地安装前直接通过 [MCP Inspector](https://glama.ai/mcp/inspector) 在线测试服务协议

---

## License

[MIT](./LICENSE)
