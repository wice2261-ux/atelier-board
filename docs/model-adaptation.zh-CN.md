> **Language**: [English](./model-adaptation.md) | **简体中文**

# 模型适配与方言扩展手册

Atelier Board 采用 **「统一结构层 + 可插拔输出方言」** 设计：无论你使用哪一款 AI 生图模型，画板里的构图框、矢量箭头、多图参考贴片与出图差异评审流程完全一致，只在**提示词编译与元数据提取**环节按模型特性适配。

本手册分两部分：
- **第一部分（零代码适配）**：面向创作者与提示词作者，直接说明主流开源/闭源生图模型与 ComfyUI 节点如何最佳搭配 Atelier Board；
- **第二部分（方言扩展开发）**：面向开发者，说明如何通过 `LayoutDialectCompiler` 注册新的结构化输出方言。

---

## 一、零代码模型适配指南

### 1. 主流生图模型推荐配置对照表

| 模型家族 | 推荐 Draft 输出意图 | 提示词风格建议 | ComfyUI PNG 元数据复活支持 |
| --- | --- | --- | --- |
| **FLUX.1 / FLUX.2**（Dev / Schnell / Kontext） | `纯画面空间讨论` 或 `通用区域 / ComfyUI Area` | 流畅自然语言长句，强调镜头机位、景深、材质与光影方向；通常不需要复杂负向提示词 | **已内置**：自动识别 `UNETLoader` / `CheckpointLoader`、`FluxGuidance`（`guidance`）、`ModelSamplingFlux`（`shift`）、LoRA、采样器、调度器、步数、Seed |
| **Qwen-Image** | `纯画面空间讨论` 或 `通用区域 / ComfyUI Area` | 支持高密度中英文自然语言描述与画面内文字精准排版（可用画板 `文字` 类型框标注需渲染文字） | **已内置**：自动识别 `UNETLoader` / `AuraFlow` / `ModelSamplingAuraFlow`（`shift`）、双编码器提示词与常规采样参数 |
| **MOSS-Image** | `MOSS JSON 版式` | 原生双向编译 `abs_centralized yxyx` 单行 JSON，自动校验 16 像素画幅对齐与越界；也支持粘贴已有 MOSS JSON 一键导入为可编辑画框 | **已内置**：若原图 PNG 的正向提示词本身就是 MOSS JSON，拖入 Critique 底图时会自动解析为「幽灵蓝图」叠在原图上对比 |
| **SDXL / Pony / Illustrious / NoobAI** | `纯画面空间讨论` 或 `通用区域 / ComfyUI Area` | 结合画板空间方位词与多图参考，交由 Agent 转写为高质量标签组 + 权重语法；分区构图可用通用区域 JSON 对接 ComfyUI 区域条件节点 | **已内置**：自动兼容 `CLIPTextEncodeSDXL`（合并 `text_g` / `text_l`）、双文本编码与常规 `KSampler` / LoRA 节点 |
| **SD 3.5 / HiDream / Wan / 其他模型** | `纯画面空间讨论` 或 `通用区域 / ComfyUI Area` | 以自然语言为主，配合矢量箭头与多图参考贴片表达构图和光线 | **通用兼容**：自动兜底解析标准 `KSampler` / `SamplerCustomAdvanced` / `CLIPTextEncode` / `LoraLoader` 链路 |
| **NovelAI / Midjourney / 闭源在线生图** | `纯画面空间讨论` + `多图叠加参考` | 利用 `Ref A–F` 多图裁选拼贴 + 隐藏光影参考层组织画面方案，让 Agent 翻译为对应平台的参数与提示词语法；出图后拖入 Critique 选「参考改创」继续迭代 | 非 ComfyUI PNG 无元数据，拖入 Critique 后自动切换为「参考改创」或「迭代复原」策略 |

> **如何把你的模型规则告诉 AI？**
> 在 Agent 的对话开头或你自己的 `SKILL.md`（参考 [SKILL_TEMPLATE.zh-CN.md](./SKILL_TEMPLATE.zh-CN.md)）里加一句即可，例如：
> - 「本轮目标模型为 **FLUX.2 Dev**，请根据画板空间分布与光线箭头，输出英文自然语言提示词，不要使用权重括号。」
> - 「本轮目标模型为 **Illustrious XL**，请把画板元素转换为 Danbooru 风格标签，并单独给出每个区域的 `ConditioningSetArea` 分区描述。」

---

### 2. 「通用区域 / ComfyUI Area」JSON 字段与节点映射

当 Draft 模式的「输出意图」切换为 **`通用区域 / ComfyUI Area`** 时，画板会编译出 `atelier-regional-area/v1` 格式的 JSON（源码见 [regional-compiler.ts](../src/core/regional-compiler.ts)）：

```json
{
  "format": "atelier-regional-area/v1",
  "canvas": { "width": 1536, "height": 1024 },
  "base_prompt": "整张画面的全局描述",
  "meta": ["cinematic", "3:2"],
  "regions": [
    {
      "index": 1,
      "label": "左侧主角",
      "kind": "subject",
      "prompt": "画面左侧的人物外观与动作描述",
      "locked": true,
      "strength": 1,
      "area_px_8": { "x": 128, "y": 192, "width": 512, "height": 768 },
      "bbox_xyxy_norm": [0.0833, 0.1875, 0.4167, 0.9375],
      "area_pct": { "x": 0.0833, "y": 0.1875, "width": 0.3334, "height": 0.75 }
    }
  ]
}
```

#### 各字段对应的 ComfyUI 节点用法
- **`area_px_8`（`x, y, width, height`）**：已自动按 **8 像素 latent 栅格对齐**（防止边缘越界），可直接填入 ComfyUI 原生 **`ConditioningSetArea`** 节点的 `x`、`y`、`width`、`height`。
- **`area_pct`（`x, y, width, height`）**：4 位小数归一化比例坐标（`0..1`），可直接填入 **`ConditioningSetAreaPercentage`**（分辨率变化时无需重新换算）。
- **`bbox_xyxy_norm`（`[x1, y1, x2, y2]`）**：归一化左上/右下角坐标，适用于 **Attention Couple**、**Regional Prompter**、**IP-Adapter Mask** 等需要 `[x1, y1, x2, y2]` 区间的工作流节点或自定义脚本。
- **隐藏参考贴片自动过滤**：在画板中设为「隐藏（仅作光影/风格参考）」的贴片图层**不会**生成区域遮罩框，避免污染 ComfyUI 空间条件；它们仍会保留在语义稿的「多图参考取用清单」中，供 Agent 融入 `base_prompt`。
- **旋转元素框与出画延伸**：由于 MOSS 与 ComfyUI `ConditioningSetArea` 原生仅接受水平矩形，带旋转的元素框会自动按裁切至画幅内的外接轴对齐矩形（AABB）编译并给出非阻断 `warning`，同时在语义稿中保留倾斜构图描述，并在 `atelier-regional-area/v1` 区域对象中附带可选字段 `rotation_deg`。

---

### 3. ComfyUI PNG 元数据解析说明

在 Critique 模式下拖入 ComfyUI 原生导出的 PNG 时，[comfy-metadata.ts](../src/core/comfy-metadata.ts) 会解析 PNG **未压缩的 `tEXt` / `iTXt` 文本块中的 `prompt`（ComfyUI API 图）字段**，并做以下兼容与保护：
- 兼容 Python 导出的非标准 `NaN` / `Infinity` JSON 字段与原始 UTF-8 文本；
- 内置前端解析安全预算（单文本块上限 8 MiB、最多扫描 4096 个 PNG 块、最多遍历 10,000 个图节点），超限时跳过元数据提取但完整保留图片本体；
- 自动追溯 `KSampler`、`KSamplerAdvanced`、`SamplerCustom`、`SamplerCustomAdvanced` 与 `BasicGuider` / `CFGGuider` 的正向与负向提示词上游链路；
- 自动提取 `CheckpointLoaderSimple`、`UNETLoader`、`DiffusionModelLoader`、`LoraLoader` / `Power Lora Loader`、`FluxGuidance`、`ModelSamplingFlux` / `ModelSamplingAuraFlow`（`shift`）；
- 若原图仅含 `workflow` 块、使用了压缩 `iTXt` 块，或经二次压缩丢失了 PNG 元数据，画板不会编造参数，而是自动以 `reference-remix`（参考改创）策略继续工作，你也可以随时让 AI 通过 `sync_prompt_to_board` 补录基底提示词。

---

## 二、开发者指南：扩展自定义方言编译器

如果你希望为特定推理框架或节点格式（例如 **Forge / A1111 Regional Prompter `BREAK` 语法**、**Attention Couple JSON**、**SVG/HTML 版式规范** 或内部私有格式）新增原生导出按钮，只需向结构层的方言注册表注册一个新的 `LayoutDialectCompiler`。

### 1. 核心接口（[src/core/dialect-registry.ts](../src/core/dialect-registry.ts)）

```ts
export interface LayoutDialectCompiler {
  id: string;
  name: string;
  description: string;
  compile(doc: AtelierBoardDocument): {
    format: 'json' | 'markdown';
    content: string;
    valid: boolean;
    warnings: string[];
  };
}
```

系统已内置 3 个标准方言：
1. `moss-json`：MOSS-Image `abs_centralized yxyx` 单行 JSON 编译器
2. `prompt-atelier-lens`：面向 Agent 的高信噪比 Markdown 语义透镜
3. `regional-area`：8 像素对齐与归一化坐标的通用区域 JSON 编译器

### 2. 示例：注册一个「Regional Prompter 语法」方言

新建 `src/core/regional-prompter-compiler.ts`（纯函数，无 DOM 依赖，便于 Vitest 单元测试）：

```ts
import { registerDialect } from './dialect-registry';
import { draftOrder, type AtelierBoardDocument } from './schema';

export function compileRegionalPrompter(doc: AtelierBoardDocument) {
  const regions = draftOrder(doc).filter(el => el.reference?.visible !== false);
  const warnings: string[] = [];

  if (regions.length === 0) {
    warnings.push('[warning] 当前没有可见元素框，仅输出全局底词。');
  }

  const base = doc.summary.caption.trim();
  const blocks = regions.map((el, i) => {
    const desc = el.caption.trim() || el.label.trim();
    if (!desc) warnings.push(`[warning] 元素 #${i + 1} 缺少描述文本。`);
    return desc;
  }).filter(Boolean);

  const content = [base, ...blocks].filter(Boolean).join('\nADDBASE\nBREAK\n');
  return {
    format: 'markdown' as const,
    content,
    valid: content.length > 0,
    warnings,
  };
}

registerDialect({
  id: 'regional-prompter-break',
  name: 'Regional Prompter (BREAK)',
  description: '按图层从后到前编译为 ADDBASE / BREAK 分段提示词',
  compile: compileRegionalPrompter,
});
```

### 3. 接入 UI 与 MCP 落盘的完整检查清单

如果你希望该新方言不仅能通过 `getDialect(id)` 编程调用，还能在画板下拉菜单和服务端落盘中直接切换，按以下 5 处最小改动接入即可：

1. **`src/core/schema.ts`**：在 `DraftOutputIntent` 联合类型中追加新意图 ID（如 `'regional-prompter'`）；
2. **`src/adapters/clipboard-file.ts`**：在 `parseDocument` 的 `outputIntent` 白名单中放行新意图 ID；
3. **`src/core/semantic-lens.ts`**：在 `buildSemanticContext` 中增加对应分支，将编译结果嵌入面向 Agent 的 Markdown 语义稿；
4. **`src/ui/Inspector.tsx` & `src/App.tsx`**：在「输出意图」`<select>` 中添加选项，并接入一键复制按钮与校验折叠面板；
5. **`server/state-store.ts` & `server/mcp-server.ts`**（可选）：若需要自动落盘独立产物文件，参照 `regionalPath` 的写法在 `StateStore` 落盘并在 `get_board_state` 文件清单中暴露路径。

最后补充单元测试并执行 `npm test && npm run build:all` 即可完成扩展。
