import { pngChunkCrc } from './png';
import { parseMossJsonToDraft } from './moss-compiler';
import { isValidCanvasSize, type CanvasSpec, type CritiqueSourceContext, type CritiqueSourceLora } from './schema';

export const MAX_TEXT_BYTES = 8 * 1024 * 1024;
export const MAX_SCAN_BYTES = 64 * 1024 * 1024;
export const MAX_SCAN_CHUNKS = 4096;
const MAX_GRAPH_NODES = 10_000;
const metadataLimit = Symbol('元数据解析超过工作量限制');

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8', { fatal: true });

export function extractPngTextChunks(bytes: Uint8Array): Record<string, string> | undefined {
  const chunks = Object.create(null) as Record<string, string>;
  if (!pngSignature.every((byte, index) => bytes[index] === byte)) return chunks;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let textBytes = 0;
  let count = 0;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    if (++count > MAX_SCAN_CHUNKS) return undefined;
    const size = view.getUint32(offset);
    const start = offset + 8;
    const end = start + size;
    if (size > 0x7fffffff || end + 4 > bytes.length) break;
    const type = latin1.decode(bytes.subarray(offset + 4, start));
    if (end + 4 > MAX_SCAN_BYTES) return undefined;
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      textBytes += size;
      if (textBytes > MAX_TEXT_BYTES) return undefined;
    }
    if (pngChunkCrc(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) break;
    offset = end + 4;
    if (type === 'IEND') break;
    if (type !== 'tEXt' && type !== 'iTXt') continue;

    const data = bytes.subarray(start, end);
    const separator = data.indexOf(0);
    if (separator < 1 || separator > 79) break;
    const key = latin1.decode(data.subarray(0, separator));
    if (type === 'tEXt') {
      const value = data.subarray(separator + 1);
      try { chunks[key] = utf8.decode(value); }
      catch { chunks[key] = latin1.decode(value); }
      continue;
    }
    if (separator + 3 > data.length || data[separator + 1] > 1 || data[separator + 2] !== 0) break;
    const languageEnd = data.indexOf(0, separator + 3);
    const translationEnd = languageEnd < 0 ? -1 : data.indexOf(0, languageEnd + 1);
    if (translationEnd < 0) break;
    if (data[separator + 1] === 1) continue;
    try { chunks[key] = utf8.decode(data.subarray(translationEnd + 1)); }
    catch { break; }
  }
  return chunks;
}

type GraphNode = { type: string; title: string; inputs: Record<string, unknown> };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function dimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

const positiveInputs = ['positive', 'positive_cond', 'cond1', 'conditioning'];
const negativeInputs = ['negative', 'negative_cond', 'cond2'];
const textInputs = ['text', 'prompt', 'string', 'value', 'text_g', 'text_l', 'clip_l', 'clip_g', 't5xxl', 'llama'];
const conditioningInputs = ['conditioning', 'cond', 'conditioning_to', 'conditioning_from', 'conditioning_1', 'conditioning_2'];
const encoder = /(?:cliptextencode|textencode)/i;
const dualTextEncoder = /^CLIPTextEncode(?:Flux|SDXL(?:Refiner)?)$/i;
const fluxGuidance = /^(?:FluxGuidance|CLIPTextEncodeFlux)$/i;
const sdxlEncoder = /^CLIPTextEncodeSDXL$/i;
const sampler = /^(?:KSampler|SamplerCustom)/i;
const guider = /Guider/i;
const imageLatent = /^Empty.*LatentImage$/i;
const hunyuanLatent = /^EmptyHunyuanLatentVideo$/i;
const checkpoint = /^(?:CheckpointLoader|UNETLoader|DiffusionModelLoader|NunchakuFluxDiTLoader)/i;
const loraLoader = /lora.*loader|^CR LoRA Stack$/i;

export function parseSourceMossDraft(
  context: Pick<CritiqueSourceContext, 'positivePrompt' | 'width' | 'height'>,
  fallbackCanvas: CanvasSpec,
) {
  if (!context.positivePrompt.trimStart().startsWith('{')) return undefined;
  try {
    const draft = parseMossJsonToDraft(context.positivePrompt, {
      width: context.width ?? fallbackCanvas.width,
      height: context.height ?? fallbackCanvas.height,
      gridMultiple: 16,
    });
    if (isValidCanvasSize(draft.canvas.width, draft.canvas.height)
      && draft.elements.every(element => element.bbox.every(Number.isFinite))) return draft;
  } catch {
    // 普通提示词可以包含 JSON，不一定是 MOSS 版式。
  }
  return undefined;
}

export function parseComfyPromptGraph(promptGraph: Record<string, unknown>, fallbackCanvas: CanvasSpec) {
  try { return readPromptGraph(promptGraph, fallbackCanvas); }
  catch (error) {
    if (error === metadataLimit) return undefined;
    throw error;
  }
}

function readPromptGraph(promptGraph: Record<string, unknown>, fallbackCanvas: CanvasSpec) {
  const nodes = new Map<string, GraphNode>();
  let graphSize = 0;
  for (const id in promptGraph) {
    if (!Object.hasOwn(promptGraph, id)) continue;
    if (++graphSize > MAX_GRAPH_NODES) return undefined;
    const node = record(promptGraph[id]);
    if (typeof node.class_type === 'string') {
      nodes.set(id, { type: node.class_type, title: stringValue(record(node._meta).title) ?? '', inputs: record(node.inputs) });
    }
  }
  const all = [...nodes.values()];
  const linked = (value: unknown) => Array.isArray(value) && value.length === 2
    && (typeof value[0] === 'string' || typeof value[0] === 'number') && Number.isInteger(value[1])
    ? nodes.get(String(value[0])) : undefined;

  let visits = 0;
  let textUnits = 0;
  function countVisit() {
    if (++visits > MAX_GRAPH_NODES) throw metadataLimit;
  }

  function traceText(inputs: unknown[], deduplicateTrimmed = false) {
    const seen = new Set<GraphNode>();
    const trimmedTexts = deduplicateTrimmed ? new Set<string>() : undefined;
    const pending = inputs.map(value => ({ value, trimmedTexts })).reverse();
    const texts = new Set<string>();
    while (pending.length) {
      const { value, trimmedTexts } = pending.pop()!;
      const node = linked(value);
      if (node) {
        if (seen.has(node)) continue;
        countVisit();
        seen.add(node);
        const keys = /ZeroOut/i.test(node.type) ? conditioningInputs : [...textInputs, ...conditioningInputs];
        const encoderTexts = dualTextEncoder.test(node.type) ? new Set<string>() : trimmedTexts;
        pending.push(...keys.map(key => ({ value: node.inputs[key], trimmedTexts: encoderTexts })).reverse());
      } else {
        const text = stringValue(value);
        if (!text) continue;
        textUnits += text.length;
        if (textUnits > MAX_TEXT_BYTES) throw metadataLimit;
        if (trimmedTexts?.has(text.trim())) continue;
        trimmedTexts?.add(text.trim());
        texts.add(text);
      }
    }
    return [...texts].join('\n') || undefined;
  }

  function upstream(roots: GraphNode[]) {
    const seen = new Set(roots);
    const queue = [...seen];
    for (const node of queue) {
      countVisit();
      for (const value of Object.values(node.inputs)) {
        const parent = linked(value);
        if (parent && !seen.has(parent)) {
          seen.add(parent);
          queue.push(parent);
        }
      }
    }
    return queue;
  }

  const imageOutputs = all.filter(node => /^(?:SaveImage|PreviewImage)/i.test(node.type));
  const outputGraph = upstream(imageOutputs);
  const samplingNodes = (outputGraph.some(node => sampler.test(node.type)) ? outputGraph : all)
    .filter(node => sampler.test(node.type));
  const samplingNode = samplingNodes.find(node => positiveInputs.some(key => node.inputs[key] !== undefined) || linked(node.inputs.guider));
  const graph = samplingNode ? upstream([samplingNode]) : all;
  const conditioningNodes = graph.filter(node => node === samplingNode || sampler.test(node.type) || guider.test(node.type));

  function conditioning(keys: string[], negative: boolean) {
    const values = conditioningNodes.flatMap(node => keys.map(key => node.inputs[key]));
    for (const value of values) {
      const prompt = traceText([value]);
      if (prompt) return prompt;
    }
    const hasPositiveLink = conditioningNodes.some(node => positiveInputs.some(key => node.inputs[key] !== undefined));
    if (negative && hasPositiveLink && values.every(value => value === undefined)) return undefined;
    const encoders = all.filter(node => encoder.test(node.type) && /negative/i.test(node.title + node.type) === negative);
    const oppositeKeys = negative ? positiveInputs : negativeInputs;
    const opposite = traceText(conditioningNodes.flatMap(node => oppositeKeys.map(key => node.inputs[key])));
    return traceText(encoders.map(node => traceText(textInputs.map(key => node.inputs[key]), dualTextEncoder.test(node.type)))
      .filter(text => text !== opposite));
  }

  function parameter<T>(keys: string[], read: (value: unknown) => T | undefined, candidates = graph): T | undefined {
    for (const node of candidates) {
      for (const key of keys) {
        const value = node.inputs[key];
        const source = linked(value);
        const result = source ? textInputs.map(input => read(source.inputs[input])).find(entry => entry !== undefined) : read(value);
        if (result !== undefined) return result;
      }
    }
    return undefined;
  }

  const loras: CritiqueSourceLora[] = [];
  for (const node of graph) {
    if (!loraLoader.test(node.type)) continue;
    const name = parameter(['lora_name'], stringValue, [node]);
    if (name && name !== 'None') loras.push({
      name,
      strengthModel: parameter(['strength_model'], numberValue, [node]),
      strengthClip: parameter(['strength_clip'], numberValue, [node]),
    });
    for (const [key, value] of Object.entries(node.inputs)) {
      const slot = /^lora_name_(\d+)$/i.exec(key)?.[1];
      if (slot) {
        const enabled = parameter([`switch_${slot}`], input => typeof input === 'boolean' ? input : stringValue(input), [node]);
        const loraName = parameter([key], stringValue, [node]);
        if (loraName && loraName !== 'None' && enabled !== false
          && !(typeof enabled === 'string' && enabled.trim().toLowerCase() === 'off')) {
          loras.push({
            name: loraName,
            strengthModel: parameter([`model_weight_${slot}`, `strength_model_${slot}`], numberValue, [node]),
            strengthClip: parameter([`clip_weight_${slot}`, `strength_clip_${slot}`], numberValue, [node]),
          });
        }
        continue;
      }
      if (!/^lora_\d+$/i.test(key)) continue;
      const entry = record(value);
      const loraName = stringValue(entry.lora ?? entry.lora_name);
      if (loraName && loraName !== 'None' && entry.on !== false) loras.push({
        name: loraName,
        strengthModel: numberValue(entry.strength_model ?? entry.strength),
        strengthClip: numberValue(entry.strength_clip ?? entry.strengthTwo),
      });
    }
  }

  const latentNodes = graph.filter(node => imageLatent.test(node.type));
  const sizeNodes = latentNodes.length ? latentNodes : graph.filter(node => hunyuanLatent.test(node.type));
  const dimensionNodes = sizeNodes.length ? sizeNodes : graph.filter(node => sdxlEncoder.test(node.type));
  const width = parameter(['width'], dimension, dimensionNodes);
  const height = parameter(['height'], dimension, dimensionNodes);
  const positiveRoots = conditioningNodes.flatMap(node => positiveInputs.map(key => linked(node.inputs[key])))
    .filter(node => node !== undefined);
  // 优先读取正向链路中离采样器最近的引导值，避免把反向分支的引导当成正向设置。
  const positiveGraph = samplingNode ? upstream(positiveRoots) : graph.filter(node => !/negative/i.test(node.title + node.type));
  const positivePrompt = conditioning(positiveInputs, false) ?? '';
  const context: CritiqueSourceContext = {
    source: 'comfyui-png',
    positivePrompt,
    negativePrompt: conditioning(negativeInputs, true),
    model: parameter(['ckpt_name', 'unet_name', 'model_name', 'model_path'], stringValue, graph.filter(node => checkpoint.test(node.type))),
    loras: loras.length ? loras : undefined,
    sampler: parameter(['sampler_name'], stringValue),
    scheduler: parameter(['scheduler'], stringValue),
    steps: parameter(['steps'], numberValue),
    cfg: parameter(['cfg'], numberValue),
    guidance: parameter(['guidance'], numberValue, positiveGraph.filter(node => fluxGuidance.test(node.type))),
    seed: parameter(['seed', 'noise_seed'], numberValue),
    shift: parameter(['shift'], numberValue, graph.filter(node => /^ModelSampling/i.test(node.type))),
    width,
    height,
  };
  if (!Object.entries(context).some(([key, value]) => key !== 'source' && value !== undefined && value !== '')) return null;
  const mossDraft = parseSourceMossDraft(context, fallbackCanvas);
  if (mossDraft) context.hasMossLayout = true;
  return { context, mossDraft };
}

export function sanitizeNonStandardJson(raw: string): string {
  let quoted = false;
  let start = 0;
  const parts: string[] = [];
  const literal = /(?:NaN|-?Infinity)(?=$|[\t\r\n ,}\]])/y;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (quoted && char === '\\') {
      index++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && (char === 'N' || char === 'I' || char === '-')
      && (index === 0 || /[\t\r\n :,[{]/.test(raw[index - 1]))) {
      literal.lastIndex = index;
      if (literal.test(raw)) {
        parts.push(raw.slice(start, index), 'null');
        start = literal.lastIndex;
        index = start - 1;
      }
    }
  }
  return parts.length ? parts.join('') + raw.slice(start) : raw;
}

export function parseComfyMetadataFromPng(bytes: Uint8Array, fallbackCanvas: CanvasSpec) {
  const chunks = extractPngTextChunks(bytes);
  if (!chunks) return undefined;
  const { prompt } = chunks;
  if (!prompt) return null;
  try {
    return parseComfyPromptGraph(record(JSON.parse(sanitizeNonStandardJson(prompt))), fallbackCanvas);
  } catch {
    return null;
  }
}
