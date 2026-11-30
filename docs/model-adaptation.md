> **Language**: **English** | [简体中文](./model-adaptation.zh-CN.md)

# Model Adaptation & Dialect Extension Guide

Atelier Board uses a **Unified Core + Pluggable Output Dialects** architecture: framing boxes, directional vectors, multi-reference collages, and Critique diff loops stay identical across every image model—only the prompt compiler and metadata recovery adapt to your target workflow.

---

## Part 1: Zero-Code Model Adaptation (For Creators)

### 1. Recommended Settings by Model Family

| Model Family | Recommended Draft Intent | Prompting Tips | ComfyUI PNG Metadata Recovery |
| --- | --- | --- | --- |
| **FLUX.1 / FLUX.2** (Dev / Schnell / Kontext) | `Spatial Discussion` or `Regional Area / ComfyUI` | Rich natural-language sentences covering camera angle, depth of field, materials, and light direction; usually no heavy negative prompt needed | **Built-in**: `UNETLoader` / `CheckpointLoader`, `FluxGuidance` (`guidance`), `ModelSamplingFlux` (`shift`), LoRAs, sampler, scheduler, steps, seed |
| **Qwen-Image** | `Spatial Discussion` or `Regional Area / ComfyUI` | Dense English/Chinese natural descriptions plus precise in-image typography (use `Text` boxes for rendered text) | **Built-in**: `UNETLoader` / `AuraFlow` / `ModelSamplingAuraFlow` (`shift`), dual encoders, standard sampler params |
| **MOSS-Image** | `MOSS JSON Layout` | Native bidirectional `abs_centralized yxyx` single-line JSON with 16px alignment & bounds checks; supports paste-to-import | **Built-in**: MOSS JSON positive prompts automatically populate the Critique **Ghost Blueprint** overlay |
| **SDXL / Pony / Illustrious / NoobAI** | `Spatial Discussion` or `Regional Area / ComfyUI` | Let your agent translate spatial cues and multi-ref patches into structured Danbooru/weighted tags; use Regional Area JSON for multi-character scenes | **Built-in**: `CLIPTextEncodeSDXL` (`text_g` + `text_l` merged), dual text encoders, standard `KSampler` & LoRA chains |
| **SD 3.5 / HiDream / Wan / Others** | `Spatial Discussion` or `Regional Area / ComfyUI` | Natural-language prompting paired with light/gaze/direction vectors and reference collages | **Generic fallback**: Standard `KSampler`, `SamplerCustomAdvanced`, `CLIPTextEncode`, and `LoraLoader` graphs |
| **NovelAI / Midjourney / Hosted Generators** | `Spatial Discussion` + `Multi-Reference Collage` | Use `Ref A–F` crop collages and hidden lighting/style layers to plan multi-source scenes, then iterate via Critique `Reference Remix` | No ComfyUI PNG chunks; automatically falls back to `Reference Remix` or `Iterative Restore` |

> **Tip**: Tell your agent your target model once at the start of a session (or inside your own Skill file), e.g.:
> - *"Target model: **FLUX.2 Dev**. Translate the board layout and key-light arrow into natural English prose without weight parentheses."*
> - *"Target model: **Illustrious XL**. Output Danbooru tags plus per-region prompts matching the `ConditioningSetArea` coordinates."*

---

### 2. Regional Area JSON (`atelier-regional-area/v1`) & ComfyUI Node Mapping

Selecting **`Regional Area / ComfyUI`** in Draft mode compiles your visible boxes into `atelier-regional-area/v1` ([src/core/regional-compiler.ts](../src/core/regional-compiler.ts)):

```json
{
  "format": "atelier-regional-area/v1",
  "canvas": { "width": 1536, "height": 1024 },
  "base_prompt": "Overall scene description",
  "meta": ["cinematic", "3:2"],
  "regions": [
    {
      "index": 1,
      "label": "Left Hero",
      "kind": "subject",
      "prompt": "Appearance and pose of the left character",
      "locked": true,
      "strength": 1,
      "area_px_8": { "x": 128, "y": 192, "width": 512, "height": 768 },
      "bbox_xyxy_norm": [0.0833, 0.1875, 0.4167, 0.9375],
      "area_pct": { "x": 0.0833, "y": 0.1875, "width": 0.3334, "height": 0.75 }
    }
  ]
}
```

#### Direct ComfyUI Node Mapping
- **`area_px_8` (`x, y, width, height`)**: Snapped to **8px latent grid** within canvas bounds—plug straight into ComfyUI's built-in **`ConditioningSetArea`**.
- **`area_pct` (`x, y, width, height`)**: 4-decimal normalized ratios (`0..1`)—plug straight into **`ConditioningSetAreaPercentage`** for resolution-independent workflows.
- **`bbox_xyxy_norm` (`[x1, y1, x2, y2]`)**: Normalized box bounds for **Attention Couple**, **Regional Prompter**, **IP-Adapter Mask**, or custom scripts.
- **Hidden reference layers excluded automatically**: Hidden lighting/style reference layers will **not** pollute regional masks; they stay in the semantic brief's multi-reference checklist so your agent weaves them into `base_prompt`.
- **Rotated boxes & off-canvas bleed**: Because MOSS and ComfyUI `ConditioningSetArea` accept axis-aligned rectangles only, rotated elements are compiled using their canvas-clamped axis-aligned bounding box (AABB) with a non-blocking warning, preserving the exact tilt angle in the semantic brief and exposing optional `rotation_deg` in `atelier-regional-area/v1` regions.

---

### 3. ComfyUI PNG Metadata Recovery Details

When dropping an uncompressed ComfyUI PNG into Critique mode, [src/core/comfy-metadata.ts](../src/core/comfy-metadata.ts) parses **uncompressed `tEXt` / `iTXt` chunks containing the `prompt` (ComfyUI API graph) field**:
- Handles Python-emitted non-standard `NaN` / `Infinity` tokens and raw UTF-8 text;
- Enforces frontend safety budgets (8 MiB max text chunk, 4,096 max chunks scanned, 10,000 max graph nodes traversed)—if exceeded, metadata is skipped safely while keeping the image;
- Traces upstream positive/negative prompts from `KSampler`, `KSamplerAdvanced`, `SamplerCustom`, `SamplerCustomAdvanced`, `BasicGuider`, and `CFGGuider`;
- Extracts models, LoRAs (including `Power Lora Loader`), `FluxGuidance`, and `ModelSamplingFlux` / `ModelSamplingAuraFlow` (`shift`);
- PNGs that only store `workflow` without `prompt`, use compressed `iTXt`, or had metadata stripped by re-compression never get hallucinated parameters—the board switches cleanly to `Reference Remix` and lets your agent write back a baseline via `sync_prompt_to_board`.

---

## Part 2: Developer Guide — Registering Custom Dialects

To add a native compiler for another framework (e.g. **A1111/Forge Regional Prompter `BREAK` syntax**, **Attention Couple JSON**, or custom internal formats), implement `LayoutDialectCompiler` in [src/core/dialect-registry.ts](../src/core/dialect-registry.ts):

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

Built-in dialect IDs:
1. `moss-json` — MOSS-Image `abs_centralized yxyx` single-line JSON compiler
2. `prompt-atelier-lens` — High-signal Markdown semantic lens (Draft & Critique)
3. `regional-area` — 8px latent-aligned & normalized regional JSON compiler

### Example: Registering a Regional Prompter (`BREAK`) Dialect

Create `src/core/regional-prompter-compiler.ts` (pure function, zero DOM dependency):

```ts
import { registerDialect } from './dialect-registry';
import { draftOrder, type AtelierBoardDocument } from './schema';

export function compileRegionalPrompter(doc: AtelierBoardDocument) {
  const regions = draftOrder(doc).filter(el => el.reference?.visible !== false);
  const warnings: string[] = [];

  if (regions.length === 0) {
    warnings.push('[warning] No visible element boxes; emitting base prompt only.');
  }

  const base = doc.summary.caption.trim();
  const blocks = regions
    .map((el, i) => {
      const desc = el.caption.trim() || el.label.trim();
      if (!desc) warnings.push(`[warning] Element #${i + 1} is missing a description.`);
      return desc;
    })
    .filter(Boolean);

  const content = [base, ...blocks].filter(Boolean).join('\nADDBASE\nBREAK\n');
  return { format: 'markdown' as const, content, valid: content.length > 0, warnings };
}

registerDialect({
  id: 'regional-prompter-break',
  name: 'Regional Prompter (BREAK)',
  description: 'Compiles back-to-front layers into ADDBASE / BREAK regional prompt syntax',
  compile: compileRegionalPrompter,
});
```

### UI & Persistence Integration Checklist

To expose a new dialect in the board dropdown and persisted outputs:
1. **`src/core/schema.ts`**: Add the new ID to `DraftOutputIntent`.
2. **`src/adapters/clipboard-file.ts`**: Allow the new `outputIntent` in `parseDocument`.
3. **`src/core/semantic-lens.ts`**: Add a branch in `buildSemanticContext` for Markdown output.
4. **`src/ui/Inspector.tsx` & `src/App.tsx`**: Add the `<select>` option, copy button, and validation panel.
5. **`server/state-store.ts` & `server/mcp-server.ts`** (optional): Persist a dedicated output file alongside `regionalPath`.

Finish by adding Vitest tests and running `npm test && npm run build:all`.
