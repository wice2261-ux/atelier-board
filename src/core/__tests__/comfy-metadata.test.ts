import { describe, expect, it } from 'vitest';
import { extractPngTextChunks, parseComfyMetadataFromPng, parseComfyPromptGraph, sanitizeNonStandardJson } from '../comfy-metadata';
import { createInitialDocument } from '../schema';
import { buildCompactSubmissionSummary, buildSemanticContext } from '../semantic-lens';

const encode = (value: string) => new TextEncoder().encode(value);
const canvas = createInitialDocument().canvas;

describe('Draft 关联基底上下文', () => {
  it('在画面元素之后输出 PNG 提取的参数和完整提示词', () => {
    const doc = createInitialDocument();
    doc.outputIntent = 'spatial-discussion';
    doc.critique.sourceContext = parseComfyMetadataFromPng(flowPng('山间海报'), canvas)?.context;
    const markdown = buildSemanticContext(doc);
    const heading = '### 关联基底上下文（来源：ComfyUI PNG 自动提取，供延续原图设定参考）';
    expect(markdown).toContain(heading);
    expect(markdown).toContain('模型 flow.safetensors ｜ LoRA ink.safetensors（模型 0.65） ｜ Sampler euler ｜ Scheduler simple ｜ Steps 28 ｜ CFG 1 ｜ Guidance 3.5 ｜ Shift 3 ｜ Seed 0 ｜ 尺寸 1024 × 768');
    expect(markdown).toContain('**原正向提示词**\n\n```\n山间海报\n```');
    expect(markdown).toContain('**原反向提示词**\n\n```\n低清晰度\n```');
    expect(markdown.indexOf(heading)).toBeGreaterThan(markdown.indexOf('### 画面元素分布'));
    expect(markdown.indexOf(heading)).toBeLessThan(markdown.indexOf('> 提示：'));
  });

  it('在 MOSS 版式之后输出 AI 回写的基底', () => {
    const doc = createInitialDocument();
    doc.outputIntent = 'moss-layout-json';
    doc.critique.sourceContext = { source: 'atelier-ai', positivePrompt: moss };
    const markdown = buildSemanticContext(doc);
    const heading = '### 关联基底上下文（来源：AI 回写，供延续原图设定参考）';
    expect(markdown).toContain(heading);
    expect(markdown).toContain('```json\n' + moss);
    expect(markdown.indexOf(heading)).toBeGreaterThan(markdown.indexOf('### 当前编译出的 MOSS'));
    expect(markdown.indexOf(heading)).toBeLessThan(markdown.indexOf('> 提示：'));
  });

  it.each(['spatial-discussion', 'moss-layout-json'] as const)('在 %s 模式跳过缺失或空白的基底', (intent) => {
    const doc = createInitialDocument();
    doc.outputIntent = intent;
    expect(buildSemanticContext(doc)).not.toContain('关联基底上下文');
    doc.critique.sourceContext = { source: 'manual', positivePrompt: ' ', negativePrompt: '\n', model: ' ' };
    expect(buildSemanticContext(doc)).not.toContain('关联基底上下文');
  });

  it('精简摘要按实际内容列出基底来源和读取提示', () => {
    const doc = createInitialDocument();
    expect(buildCompactSubmissionSummary(doc)).not.toMatch(/关联基底|基底提示词/);
    doc.critique.sourceContext = { source: 'manual', positivePrompt: '', seed: 0 };
    expect(buildSemanticContext(doc)).toContain('Seed 0');
    expect(buildCompactSubmissionSummary(doc)).toContain('- 关联基底：手动填入');
    expect(buildCompactSubmissionSummary(doc)).not.toContain('基底提示词');
    doc.critique.sourceContext.negativePrompt = '低清晰度';
    expect(buildCompactSubmissionSummary(doc)).toContain('基底提示词');
  });
});

function chunk(type: string, data: Uint8Array) {
  const bytes = new Uint8Array(12 + data.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(encode(type), 4);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(4, bytes.length - 4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(bytes.length - 4, crc ^ 0xffffffff);
  return bytes;
}

function png(...metadata: Uint8Array[]) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  const ihdr = chunk('IHDR', Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0));
  // 无压缩 zlib 块，保存一行单像素的全透明 RGBA 数据。
  const idat = chunk('IDAT', Uint8Array.of(120, 1, 1, 5, 0, 250, 255, 0, 0, 0, 0, 0, 0, 5, 0, 1));
  const parts = [Uint8Array.from(signature), ihdr, ...metadata, idat, chunk('IEND', new Uint8Array())];
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function flow(positive: string) {
  return {
    1: { class_type: 'UNETLoader', inputs: { unet_name: 'flow.safetensors' } },
    2: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['1', 0], lora_name: 'ink.safetensors', strength_model: 0.65 } },
    3: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['2', 0], shift: 3 } },
    4: { class_type: 'CLIPTextEncode', _meta: { title: 'Positive' }, inputs: { text: '低清晰度' } },
    5: { class_type: 'StringMultiline', inputs: { value: positive } },
    6: { class_type: 'CLIPTextEncode', _meta: { title: 'Negative' }, inputs: { text: ['5', 0] } },
    7: { class_type: 'FluxGuidance', inputs: { conditioning: ['6', 0], guidance: 3.5 } },
    8: { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
    9: { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 768 } },
    10: { class_type: 'KSampler', inputs: {
      model: ['3', 0], positive: ['7', 0], negative: ['8', 0], latent_image: ['9', 0],
      sampler_name: 'euler', scheduler: 'simple', steps: 28, cfg: 1, seed: 0,
    } },
    11: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'unused.safetensors' } },
  };
}

const moss = JSON.stringify({
  bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized',
  summary: { caption: '雾中松树', meta: ['poster'] },
  items: [{ label: '松树', bbox: [-192, -256, 192, 256] }],
});

function flowPng(positive: string) {
  return png(
    chunk('tEXt', encode('workflow\0{"nodes":[]}')),
    chunk('iTXt', encode('prompt\0\0\0zh\0提示词\0' + JSON.stringify(flow(positive)))),
  );
}

describe('ComfyUI PNG 元数据', () => {
  it('解析 tEXt 中以原始 UTF-8 写入的中文提示词', () => {
    const bytes = png(chunk('tEXt', encode('prompt\0' + JSON.stringify(flow('雨后的山间海报')))));
    expect(parseComfyMetadataFromPng(bytes, canvas)?.context.positivePrompt).toBe('雨后的山间海报');
  });

  it('无效 UTF-8 的 tEXt 回退到 Latin-1', () => {
    const bytes = png(chunk('tEXt', Uint8Array.of(...encode('Title\0caf'), 0xe9)));
    expect(extractPngTextChunks(bytes)?.Title).toBe('café');
  });

  it('读取 tEXt 和未压缩 iTXt，按采样连线区分正反向并提取实际参数', () => {
    const bytes = flowPng('山间海报');
    expect(extractPngTextChunks(bytes)?.workflow).toBe('{"nodes":[]}');
    expect(parseComfyMetadataFromPng(bytes, canvas)?.context).toEqual({
      source: 'comfyui-png', positivePrompt: '山间海报', negativePrompt: '低清晰度',
      model: 'flow.safetensors', loras: [{ name: 'ink.safetensors', strengthModel: 0.65 }],
      sampler: 'euler', scheduler: 'simple', steps: 28, cfg: 1, guidance: 3.5, seed: 0, shift: 3, width: 1024, height: 768,
    });
  });

  it('将 MOSS 居中 yxyx 坐标还原为画布上的幽灵蓝图', () => {
    const result = parseComfyMetadataFromPng(flowPng(moss), canvas);
    expect(result?.context.hasMossLayout).toBe(true);
    expect(result?.mossDraft?.canvas).toEqual({ width: 1024, height: 768, gridMultiple: 16 });
    expect(result?.mossDraft?.elements[0].bbox).toEqual([256, 192, 768, 576]);
    expect(result?.mossDraft?.summaryCaption).toBe('雾中松树');
  });

  it('读取包含非标准字面量的 ComfyUI MOSS tEXt 元数据', () => {
    const layout = JSON.parse(moss);
    layout.summary.caption = 'A "NaN" poster \\ Infinity';
    const positive = JSON.stringify(layout);
    const graph = flow(positive);
    graph[4].inputs.text = 'blurry "NaN"';
    const prompt = JSON.stringify({
      ...graph,
      12: { class_type: 'VAEDecode', inputs: { samples: ['10', 0] } },
      13: { class_type: 'SaveImage', inputs: { images: ['12', 0] }, is_changed: ['NONFINITE'] },
    }).replace('"NONFINITE"', 'NaN, Infinity, -Infinity')
      .replace(/[^\x00-\x7f]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    const bytes = png(chunk('tEXt', encode('prompt\0' + prompt)));
    const result = parseComfyMetadataFromPng(bytes, canvas);
    expect(result?.context).toMatchObject({
      positivePrompt: positive, negativePrompt: 'blurry "NaN"', model: 'flow.safetensors',
      steps: 28, cfg: 1, seed: 0, width: 1024, height: 768, hasMossLayout: true,
    });
    expect(result?.mossDraft?.elements[0].bbox).toEqual([256, 192, 768, 576]);
  });

  it('只替换字符串外部的独立非标准字面量', () => {
    const raw = String.raw`["\"NaN","\\",NaN,Infinity,-Infinity,otherNaN,InfinityLike]`;
    expect(sanitizeNonStandardJson(raw)).toBe(String.raw`["\"NaN","\\",null,null,null,otherNaN,InfinityLike]`);
  });

  it('安全跳过无元数据、非 PNG、压缩文本及损坏的 chunk', () => {
    expect(parseComfyMetadataFromPng(png(), canvas)).toBeNull();
    expect(parseComfyMetadataFromPng(encode('not a PNG'), canvas)).toBeNull();
    expect(parseComfyMetadataFromPng(png(chunk('iTXt', encode('prompt\0\x01\0\0\0ignored'))), canvas)).toBeNull();
    const bytes = flowPng(moss);
    const textOffset = 33 + 12 + encode('workflow\0{"nodes":[]}').length;
    expect(parseComfyMetadataFromPng(bytes.subarray(0, textOffset + 20), canvas)).toBeNull();
    bytes[textOffset + 20] ^= 1;
    expect(parseComfyMetadataFromPng(bytes, canvas)).toBeNull();
  });

  it('追踪自定义采样器的引导、噪声和调度节点，并读取启用的 Power LoRA', () => {
    const result = parseComfyPromptGraph({
      1: { class_type: 'CLIPTextEncode', inputs: { text: 'positive' } },
      2: { class_type: 'CLIPTextEncode', inputs: { text: 'negative' } },
      3: { class_type: 'Power Lora Loader (rgthree)', inputs: {
        lora_1: { on: true, lora: 'enabled.safetensors', strength: 0, strengthTwo: 0.5 },
        lora_2: { on: false, lora: 'disabled.safetensors', strength: 1 },
      } },
      4: { class_type: 'DualCFGGuider', inputs: { cond1: ['1', 0], cond2: ['2', 0], model: ['3', 0], cfg_conds: 2 } },
      5: { class_type: 'RandomNoise', inputs: { noise_seed: 42 } },
      6: { class_type: 'BasicScheduler', inputs: { scheduler: 'normal', steps: 12 } },
      7: { class_type: 'SamplerCustomAdvanced', inputs: { guider: ['4', 0], noise: ['5', 0], sigmas: ['6', 0] } },
    }, canvas);
    expect(result?.context).toEqual({
      source: 'comfyui-png', positivePrompt: 'positive', negativePrompt: 'negative', seed: 42,
      scheduler: 'normal', steps: 12, loras: [{ name: 'enabled.safetensors', strengthModel: 0, strengthClip: 0.5 }],
    });
  });

  it('从 FLUX PNG 追踪 BasicGuider 的有效引导与采样参数，并去重双编码器文本', () => {
    const graph = {
      1: { class_type: 'NunchakuFluxDiTLoaderAdvanced', inputs: { model_path: 'flux.safetensors' } },
      2: { class_type: 'CLIPTextEncodeFlux', inputs: { clip_l: '雪山日出', t5xxl: ' 雪山日出\n', guidance: 2.5 } },
      3: { class_type: 'FluxGuidance', inputs: { conditioning: ['2', 0], guidance: 3.5 } },
      4: { class_type: 'BasicGuider', inputs: { model: ['1', 0], conditioning: ['3', 0] } },
      5: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
      6: { class_type: 'BasicScheduler', inputs: { model: ['1', 0], scheduler: 'simple', steps: 24 } },
      7: { class_type: 'RandomNoise', inputs: { noise_seed: 0 } },
      8: { class_type: 'EmptyFlux2LatentImage', inputs: { width: 1344, height: 896 } },
      9: { class_type: 'SamplerCustomAdvanced', inputs: {
        noise: ['7', 0], guider: ['4', 0], sampler: ['5', 0], sigmas: ['6', 0], latent_image: ['8', 0],
      } },
      10: { class_type: 'VAEDecode', inputs: { samples: ['9', 0] } },
      11: { class_type: 'SaveImage', inputs: { images: ['10', 0] } },
    };
    const bytes = png(chunk('tEXt', encode('prompt\0' + JSON.stringify(graph))));
    expect(parseComfyMetadataFromPng(bytes, canvas)?.context).toEqual({
      source: 'comfyui-png', positivePrompt: '雪山日出', model: 'flux.safetensors',
      sampler: 'euler', scheduler: 'simple', steps: 24, seed: 0, guidance: 3.5, width: 1344, height: 896,
    });
  });

  it('保留不同的 FLUX 编码提示词，并从 CFGGuider 的正向编码读取实际引导值', () => {
    const result = parseComfyPromptGraph({
      1: { class_type: 'CLIPTextEncodeFlux', inputs: { t5xxl: '晨雾中的山口', clip_l: ['5', 0], guidance: ['6', 0] } },
      2: { class_type: 'FluxGuidance', inputs: { conditioning: ['7', 0], guidance: 9 } },
      3: { class_type: 'CFGGuider', inputs: { positive: ['1', 0], negative: ['2', 0], cfg: 1.2 } },
      4: { class_type: 'SamplerCustomAdvanced', inputs: { guider: ['3', 0] } },
      5: { class_type: 'StringMultiline', inputs: { value: '雪山' } },
      6: { class_type: 'PrimitiveFloat', inputs: { value: 0 } },
      7: { class_type: 'CLIPTextEncode', inputs: { text: '模糊' } },
    }, canvas);
    expect(result?.context).toEqual({
      source: 'comfyui-png', positivePrompt: '雪山\n晨雾中的山口', negativePrompt: '模糊', cfg: 1.2, guidance: 0,
    });
  });

  it.each([
    ['TextEncodeQwenImageEdit', 'prompt'],
    ['TextEncodeQwenImageEditPlus', 'prompt'],
    ['CLIPTextEncodeQwenImageCustom', 'text'],
  ])('读取 %s 的 Qwen-Image 提示词和图像 latent 尺寸', (class_type, key) => {
    const result = parseComfyPromptGraph({
      1: { class_type, inputs: { [key]: '把背景改成夜间街景' } },
      2: { class_type: 'EmptyQwenImageLatentImage', inputs: { width: 1280, height: 720 } },
      3: { class_type: 'DiffusionModelLoaderSimple', inputs: { model_name: 'qwen-image.safetensors' } },
      4: { class_type: 'KSampler', inputs: { positive: ['1', 0], latent_image: ['2', 0], model: ['3', 0] } },
    }, canvas);
    expect(result?.context).toEqual({
      source: 'comfyui-png', positivePrompt: '把背景改成夜间街景', model: 'qwen-image.safetensors', width: 1280, height: 720,
    });
  });

  it('读取指定的 Hunyuan latent 尺寸，同时跳过其他视频 latent 节点', () => {
    const result = parseComfyPromptGraph({
      1: { class_type: 'EmptyOtherLatentVideo', inputs: { width: 320, height: 240 } },
      2: { class_type: 'EmptyHunyuanLatentVideo', inputs: { width: 960, height: 544 } },
    }, canvas);
    expect(result?.context).toEqual({ source: 'comfyui-png', positivePrompt: '', width: 960, height: 544 });
  });

  it.each([
    [' 雾中码头\n', '雾中码头'],
    ['小船剪影', '雾中码头\n小船剪影'],
  ])('合并 SDXL 双编码器提示词 %j，回退画幅并筛选开启的 LoRA', (localText, positivePrompt) => {
    const result = parseComfyPromptGraph({
      1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'pony.safetensors' } },
      2: { class_type: 'CR LoRA Stack', inputs: {
        switch_1: 'On', lora_name_1: 'ink.safetensors', model_weight_1: 0.6, clip_weight_1: 0,
        switch_2: 'Off', lora_name_2: 'unused.safetensors', model_weight_2: 1,
        switch_3: false, lora_name_3: 'disabled.safetensors', clip_weight_3: 1,
        switch_4: true, lora_name_4: 'fog.safetensors', strength_model_4: 0.4,
        switch_5: 'On', lora_name_5: 'None', model_weight_5: 1,
      } },
      3: { class_type: 'CR Apply LoRA Stack', inputs: { model: ['1', 0], clip: ['1', 1], lora_stack: ['2', 0] } },
      4: { class_type: 'CLIPTextEncodeSDXL', inputs: { text_g: '雾中码头', text_l: localText, width: 1216, height: 832, clip: ['3', 1] } },
      5: { class_type: 'CLIPTextEncodeSDXLRefiner', inputs: { text: '低质量' } },
      6: { class_type: 'KSampler', inputs: { model: ['3', 0], positive: ['4', 0], negative: ['5', 0] } },
    }, canvas);
    expect(result?.context).toEqual({
      source: 'comfyui-png', positivePrompt, negativePrompt: '低质量', model: 'pony.safetensors', width: 1216, height: 832,
      loras: [{ name: 'ink.safetensors', strengthModel: 0.6, strengthClip: 0 }, { name: 'fog.safetensors', strengthModel: 0.4 }],
    });
  });

  it('优先读取图像 latent 的尺寸，并在回退提示词中去重 SDXL 编码', () => {
    const result = parseComfyPromptGraph({
      1: { class_type: 'CLIPTextEncodeSDXL', inputs: { text_g: '海报', text_l: ' 海报 ', width: 1216, height: 832 } },
      2: { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 512 } },
      3: { class_type: 'LoraLoaderStack', inputs: { lora_name_1: 'lighting.safetensors', strength_clip_1: 0.8 } },
    }, canvas);
    expect(result?.context).toEqual({
      source: 'comfyui-png', positivePrompt: '海报', width: 768, height: 512,
      loras: [{ name: 'lighting.safetensors', strengthClip: 0.8 }],
    });
  });

  it('温和回退到文本编码节点标题，且不补造参数', () => {
    const bytes = png(chunk('tEXt', encode('prompt\0' + JSON.stringify({
      1: { class_type: 'CLIPTextEncode', inputs: { text: 'mist' } },
      2: { class_type: 'TextEncodeCustom', _meta: { title: 'Negative Prompt' }, inputs: { prompt: 'blur' } },
    }))));
    expect(parseComfyMetadataFromPng(bytes, canvas)?.context).toEqual({
      source: 'comfyui-png', positivePrompt: 'mist', negativePrompt: 'blur',
    });
  });

  it('在语义稿中先给出完整基底和实际参数，再输出差异清单', () => {
    const doc = createInitialDocument();
    doc.mode = 'critique';
    expect(buildSemanticContext(doc)).toContain('原图基底稿**：未提供');
    doc.critique.sourceContext = parseComfyMetadataFromPng(flowPng(moss), canvas)?.context;
    doc.critique.items.push({
      id: 'lock', op: 'lock', label: '松树', comment: '保留松树', actualBbox: [1, 2, 3, 4], status: 'open',
    });
    const markdown = buildSemanticContext(doc);
    expect(markdown).toContain('### 原图基底上下文（来源：ComfyUI PNG 自动提取）');
    expect(markdown).toContain('\u0060\u0060\u0060json\n' + moss);
    expect(markdown).toContain('低清晰度');
    expect(markdown).toContain('模型 flow.safetensors ｜ LoRA ink.safetensors（模型 0.65） ｜ Sampler euler ｜ Scheduler simple ｜ Steps 28 ｜ CFG 1 ｜ Guidance 3.5 ｜ Shift 3 ｜ Seed 0 ｜ 尺寸 1024 × 768');
    expect(markdown).toContain('增量改稿');
    expect(markdown).toContain('[LOCK 保持不变] 松树');
    expect(markdown.indexOf(moss)).toBeLessThan(markdown.indexOf('### 局部差异清单'));
  });
});

describe('PNG 元数据工作量限制', () => {
  it('超大文本块会停止解析，即使前面存在有效提示词', () => {
    const oversized = new Uint8Array(8 * 1024 * 1024 + 1);
    const bytes = png(chunk('tEXt', encode('prompt' + String.fromCharCode(0) + '{"1":{"class_type":"CLIPTextEncode","inputs":{"text":"树"}}}')),
      chunk('iTXt', oversized));
    expect(parseComfyMetadataFromPng(bytes, canvas)).toBeUndefined();
  });

  it('超出 chunk 数或图节点预算时返回空结果', () => {
    const extra = chunk('tEXt', encode('标题' + String.fromCharCode(0) + '值'));
    expect(parseComfyMetadataFromPng(png(...Array(4097).fill(extra)), canvas)).toBeUndefined();
    const graph = Object.fromEntries(Array.from({ length: 10_001 }, (_, id) => [id, { class_type: 'Test', inputs: {} }]));
    expect(parseComfyMetadataFromPng(png(chunk('tEXt', encode('prompt' + String.fromCharCode(0) + JSON.stringify(graph)))), canvas))
      .toBeUndefined();
  });
});
