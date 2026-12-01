import {
  MAX_SCAN_BYTES, MAX_SCAN_CHUNKS, MAX_TEXT_BYTES,
  parseComfyPromptGraph, parseSourceMossDraft, sanitizeNonStandardJson,
} from './comfy-metadata';
import { pngChunkCrc } from './png';
import type { CanvasSpec, CritiqueSourceContext, CritiqueSourceLora } from './schema';

export interface ImageMetadata {
  context: CritiqueSourceContext;
  mossDraft?: ReturnType<typeof parseSourceMossDraft>;
}

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const utf8 = new TextDecoder('utf-8', { fatal: true });
const latin1 = new TextDecoder('latin1');
const exifPrefix = 'Exif\0\0';
const xmpPrefix = 'http://ns.adobe.com/xap/1.0/\0';
const MAX_METADATA_KEY_LENGTH = 128;

function viewOf(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function decodeText(bytes: Uint8Array) {
  try { return utf8.decode(bytes); }
  catch { return latin1.decode(bytes); }
}

function matches(bytes: Uint8Array, prefix: string, offset = 0) {
  for (let index = 0; index < prefix.length; index++) {
    if (bytes[offset + index] !== prefix.charCodeAt(index)) return false;
  }
  return true;
}

async function inflateText(bytes: Uint8Array, budget: { remaining: number }, strictUtf8: boolean) {
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let totalTextBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalTextBytes += value.byteLength;
      budget.remaining -= value.byteLength;
      if (budget.remaining < 0) {
        try { await reader.cancel(); } catch { /* 已超过文本上限。 */ }
        return undefined;
      }
      parts.push(value);
    }
    const decoded = new Uint8Array(totalTextBytes);
    let offset = 0;
    for (const part of parts) {
      decoded.set(part, offset);
      offset += part.byteLength;
    }
    return strictUtf8 ? utf8.decode(decoded) : decodeText(decoded);
  } finally {
    reader.releaseLock();
  }
}

export async function extractPngTextChunksAsync(bytes: Uint8Array): Promise<Record<string, string> | undefined> {
  if (bytes.length > MAX_SCAN_BYTES) return undefined;
  const chunks = Object.create(null) as Record<string, string>;
  if (!pngSignature.every((byte, index) => bytes[index] === byte)) return chunks;

  const view = viewOf(bytes);
  const budget = { remaining: MAX_TEXT_BYTES };
  let storedTextBytes = 0;
  let count = 0;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    if (++count > MAX_SCAN_CHUNKS) return undefined;
    const size = view.getUint32(offset);
    const start = offset + 8;
    const end = start + size;
    if (size > 0x7fffffff || end + 4 > bytes.length) break;
    const type = latin1.decode(bytes.subarray(offset + 4, start));
    if (pngChunkCrc(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) break;
    offset = end + 4;
    if (type === 'IEND') break;
    if (type !== 'tEXt' && type !== 'iTXt' && type !== 'zTXt') continue;
    storedTextBytes += size;
    if (storedTextBytes > MAX_TEXT_BYTES) return undefined;

    const data = bytes.subarray(start, end);
    const separator = data.indexOf(0);
    if (separator < 1 || separator > 79) break;
    const key = latin1.decode(data.subarray(0, separator));
    let textStart = separator + 1;
    let compressed = type === 'zTXt';
    if (type === 'zTXt') {
      if (data[textStart++] !== 0) continue;
    } else if (type === 'iTXt') {
      const flag = data[textStart++];
      const method = data[textStart++];
      if ((flag !== 0 && flag !== 1) || method !== 0) continue;
      compressed = flag === 1;
      const languageEnd = data.indexOf(0, textStart);
      const translationEnd = languageEnd < 0 ? -1 : data.indexOf(0, languageEnd + 1);
      if (translationEnd < 0) continue;
      textStart = translationEnd + 1;
    }

    const value = data.subarray(textStart);
    try {
      if (compressed) {
        const result = await inflateText(value, budget, type === 'iTXt');
        if (result === undefined) return undefined;
        chunks[key] = result;
      } else {
        budget.remaining -= value.byteLength;
        if (budget.remaining < 0) return undefined;
        chunks[key] = type === 'iTXt' ? utf8.decode(value) : decodeText(value);
      }
    } catch {
      // 损坏的文本块不影响后续块。
    }
  }
  return chunks;
}

function jsonObject(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(sanitizeNonStandardJson(raw));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // 无效 JSON 允许交由其他格式继续尝试。
  }
  return undefined;
}

function textValue(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function numberValue(value: unknown) {
  if (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    value = Number(value);
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function positiveInteger(value: unknown) {
  const number = numberValue(value);
  return number !== undefined && Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function sourceResult(context: CritiqueSourceContext, fallbackCanvas: CanvasSpec): ImageMetadata | null {
  if (!Object.entries(context).some(([key, value]) => key !== 'source' && value !== undefined && value !== '')) return null;
  const mossDraft = parseSourceMossDraft(context, fallbackCanvas);
  if (mossDraft) context.hasMossLayout = true;
  return { context, mossDraft };
}

function isParameterDelimiter(char: string | undefined) {
  return char === ',' || char === '\r' || char === '\n';
}

function readParameters(raw: string) {
  const fields = new Map<string, string>();
  let hasUnquotedSteps = false;
  let hasUnclosedQuote = false;
  let index = 0;
  while (index < raw.length) {
    const start = index;
    while (index < raw.length && raw[index] !== ':' && !isParameterDelimiter(raw[index])) index++;
    if (raw[index] !== ':') {
      index++;
      continue;
    }
    const key = index - start <= MAX_METADATA_KEY_LENGTH ? raw.slice(start, index).trim() : '';
    index++;
    while (raw[index] === ' ' || raw[index] === '\t') index++;
    const valueStart = index;
    let quoted = false;
    if (raw[index] === '"' && !hasUnclosedQuote) {
      index++;
      while (index < raw.length) {
        const char = raw[index++];
        if (char === '\\' && index < raw.length) index++;
        else if (char === '"') {
          quoted = true;
          break;
        }
      }
      if (!quoted) {
        // 未闭合的引号按普通文本处理，剩余参数无需再次向后查找闭合引号。
        hasUnclosedQuote = true;
        index = valueStart;
      }
    }
    if (!quoted) {
      while (index < raw.length && !isParameterDelimiter(raw[index])) index++;
    }
    if (key) {
      let value = raw.slice(valueStart, index).trim();
      if (quoted) {
        try { value = JSON.parse(value); }
        catch { value = value.slice(1, -1); }
      } else if (key === 'Steps' && /^\d+$/.test(value)) {
        hasUnquotedSteps = true;
      }
      fields.set(key, value);
    }
    while (index < raw.length && !isParameterDelimiter(raw[index])) index++;
    index++;
  }
  return { fields, hasUnquotedSteps };
}

export function parseA1111Parameters(
  raw: string, fallbackCanvas: CanvasSpec, source: 'a1111-png' | 'image-exif' = 'a1111-png',
): ImageMetadata | null {
  let parameterStart = raw.length;
  let hasSteps = false;
  for (const line of raw.matchAll(/[^\r\n]+/g)) {
    if (!line[0].includes('Steps:')) continue;
    const { fields, hasUnquotedSteps } = readParameters(line[0]);
    if (hasUnquotedSteps && /^\d+$/.test(fields.get('Steps') ?? '')) {
      parameterStart = line.index!;
      hasSteps = true;
    }
  }
  const body = raw.slice(0, parameterStart).replace(/\r?\n$/, '');
  const negative = /^[ \t]*Negative prompt:[ \t]*/m.exec(body);
  if (!hasSteps && !negative) return null;
  const positivePrompt = negative ? body.slice(0, negative.index).replace(/\r?\n$/, '') : body;
  const negativePrompt = negative ? textValue(body.slice(negative.index + negative[0].length)) : undefined;
  const { fields } = readParameters(raw.slice(parameterStart));
  const size = /^(\d+)x(\d+)$/i.exec(fields.get('Size') ?? '');
  const loras = new Map<string, CritiqueSourceLora>();
  for (const [, name, model, clip] of positivePrompt.matchAll(/<lora:([^:<>]+):([^:<>]+)(?::([^:<>]+))?>/gi)) {
    const strengthModel = numberValue(model);
    const strengthClip = numberValue(clip);
    if (name.trim() && strengthModel !== undefined && (clip === undefined || strengthClip !== undefined)) {
      loras.set(name.trim(), { name: name.trim(), strengthModel, ...(strengthClip === undefined ? {} : { strengthClip }) });
    }
  }
  for (const hash of (fields.get('Lora hashes') ?? '').split(',')) {
    const separator = hash.indexOf(':');
    const name = separator < 0 ? '' : hash.slice(0, separator).trim();
    if (name && !loras.has(name)) loras.set(name, { name });
  }
  return sourceResult({
    source, positivePrompt, negativePrompt,
    steps: positiveInteger(fields.get('Steps')),
    sampler: textValue(fields.get('Sampler')),
    scheduler: textValue(fields.get('Schedule type')),
    cfg: numberValue(fields.get('CFG scale')),
    guidance: numberValue(fields.get('Distilled CFG Scale')),
    seed: numberValue(fields.get('Seed')),
    width: positiveInteger(size?.[1]),
    height: positiveInteger(size?.[2]),
    model: textValue(fields.get('Model')),
    shift: numberValue(fields.get('Shift')),
    loras: loras.size ? [...loras.values()] : undefined,
  }, fallbackCanvas);
}

function novelAiResult(
  comment: Record<string, unknown>, fallbackCanvas: CanvasSpec,
  source: 'novelai-png' | 'image-exif', description?: string, model?: string,
) {
  return sourceResult({
    source, positivePrompt: textValue(comment.prompt) ?? textValue(description) ?? '',
    negativePrompt: textValue(comment.uc), model: textValue(model),
    steps: positiveInteger(comment.steps), cfg: numberValue(comment.scale),
    sampler: textValue(comment.sampler), scheduler: textValue(comment.noise_schedule),
    seed: numberValue(comment.seed), width: positiveInteger(comment.width), height: positiveInteger(comment.height),
  }, fallbackCanvas);
}

export function parseNovelAiChunks(chunks: Record<string, string>, fallbackCanvas: CanvasSpec): ImageMetadata | null {
  const comment = jsonObject(chunks.Comment);
  if (chunks.Software !== 'NovelAI' && !(comment && (chunks.Description !== undefined || chunks.Source !== undefined)
    && ['prompt', 'uc', 'steps', 'scale'].every(key => Object.hasOwn(comment, key)))) return null;
  return novelAiResult(comment ?? {}, fallbackCanvas, 'novelai-png', chunks.Description, chunks.Source);
}

function trimTrailingNulls(value: string) {
  let end = value.length;
  while (value[end - 1] === '\0') end--;
  return value.slice(0, end);
}

function textCollector() {
  const texts: string[] = [];
  let remaining = MAX_TEXT_BYTES;
  return {
    texts,
    add(bytes: Uint8Array, decode = decodeText) {
      if (bytes.length > remaining) {
        remaining = 0;
        return;
      }
      remaining -= bytes.length;
      const value = trimTrailingNulls(decode(bytes));
      if (value.trim()) texts.push(value);
    },
  };
}

function decodeUserComment(bytes: Uint8Array, littleEndian: boolean) {
  if (matches(bytes, 'ASCII\0\0\0')) return decodeText(bytes.subarray(8));
  if (matches(bytes, 'UNICODE\0')) {
    const text = bytes.subarray(8);
    const little = text[0] === 0xff && text[1] === 0xfe;
    const big = text[0] === 0xfe && text[1] === 0xff;
    return new TextDecoder(little || (!big && littleEndian) ? 'utf-16le' : 'utf-16be').decode(text);
  }
  try {
    const value = trimTrailingNulls(utf8.decode(bytes));
    return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) ? '' : value;
  } catch { return ''; }
}

function readExif(tiffBytes: Uint8Array, collector: ReturnType<typeof textCollector>) {
  if (tiffBytes.length < 8) return;
  const little = matches(tiffBytes, 'II');
  if (!little && !matches(tiffBytes, 'MM')) return;
  const view = viewOf(tiffBytes);
  if (view.getUint16(2, little) !== 42) return;

  function* entries(offset: number) {
    if (offset < 8 || offset + 2 > tiffBytes.length) return;
    const count = view.getUint16(offset, little);
    if (offset + 2 + count * 12 > tiffBytes.length) return;
    for (let index = 0; index < Math.min(count, 256); index++) yield offset + 2 + index * 12;
  }

  function readValue(entry: number, type: number) {
    if (view.getUint16(entry + 2, little) !== type) return;
    const size = view.getUint32(entry + 4, little);
    const start = size <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
    if (start >= 8 && start + size <= tiffBytes.length) return tiffBytes.subarray(start, start + size);
  }

  const first = view.getUint32(4, little);
  let subIfd = 0;
  for (const entry of entries(first)) {
    const tag = view.getUint16(entry, little);
    if (tag === 0x8769 && view.getUint16(entry + 2, little) === 4 && view.getUint32(entry + 4, little) === 1) {
      subIfd = view.getUint32(entry + 8, little);
    } else if (tag === 0x010e || tag === 0x010f || tag === 0x0131) {
      const value = readValue(entry, 2);
      if (value) collector.add(value);
    }
  }
  if (subIfd === first) return;
  for (const entry of entries(subIfd)) {
    if (view.getUint16(entry, little) !== 0x9286) continue;
    const value = readValue(entry, 7) ?? readValue(entry, 2);
    if (value) collector.add(value, bytes => decodeUserComment(bytes, little));
  }
}

export function extractExifTexts(tiffBytes: Uint8Array): string[] {
  const collector = textCollector();
  readExif(tiffBytes, collector);
  return collector.texts;
}

export function extractJpegMetadataTexts(bytes: Uint8Array): string[] {
  const collector = textCollector();
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.length > MAX_SCAN_BYTES) return collector.texts;
  const view = viewOf(bytes);
  let offset = 2;
  for (let count = 0; count < MAX_SCAN_CHUNKS && bytes[offset] === 0xff; count++) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (!marker || marker === 0xda || marker === 0xd9) break;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const size = view.getUint16(offset);
    if (size < 2 || offset + size > bytes.length) break;
    const data = bytes.subarray(offset + 2, offset + size);
    offset += size;
    if (marker === 0xfe) collector.add(data);
    if (marker !== 0xe1) continue;
    if (matches(data, exifPrefix)) readExif(data.subarray(exifPrefix.length), collector);
    else if (matches(data, xmpPrefix)) collector.add(data.subarray(xmpPrefix.length));
  }
  return collector.texts;
}

export function extractWebpMetadataTexts(bytes: Uint8Array): string[] {
  const collector = textCollector();
  if (!matches(bytes, 'RIFF') || !matches(bytes, 'WEBP', 8) || bytes.length > MAX_SCAN_BYTES) return collector.texts;
  const view = viewOf(bytes);
  const limit = view.getUint32(4, true) + 8;
  if (limit < 12 || limit > bytes.length) return collector.texts;
  let offset = 12;
  for (let count = 0; count < MAX_SCAN_CHUNKS && offset + 8 <= limit; count++) {
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size;
    const next = end + (size % 2);
    if (next > limit) break;
    const data = bytes.subarray(offset + 8, end);
    if (matches(bytes, 'EXIF', offset)) {
      readExif(matches(data, exifPrefix) ? data.subarray(exifPrefix.length) : data, collector);
    } else if (matches(bytes, 'XMP ', offset)) {
      collector.add(data);
    }
    offset = next;
  }
  return collector.texts;
}

function decodeXmlEntities(text: string) {
  const entities: Record<string, string> = { quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' };
  return text.replace(/&(quot|apos|lt|gt|amp|#x[\da-f]+|#\d+);/gi, (entity, key: string) => {
    if (key[0] !== '#') return entities[key] ?? entity;
    const hex = key[1].toLowerCase() === 'x';
    const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function isXmlNameChar(char: string | undefined) {
  return char !== undefined && /[\w:.-]/.test(char);
}

function isXmlSpace(char: string | undefined) {
  return char !== undefined && /\s/.test(char);
}

function xmlCandidate(raw: string, start: number, end: number, decode: boolean) {
  if (end - start > MAX_TEXT_BYTES) return '';
  const value = raw.slice(start, end);
  return (decode ? decodeXmlEntities(value) : value).trim();
}

function* xmlAttributes(raw: string, index: number, end: number) {
  while (index < end && isXmlNameChar(raw[index])) index++;
  while (index < end) {
    const start = index;
    while (index < end && isXmlNameChar(raw[index])) index++;
    const nameLength = index - start;
    if (!nameLength) {
      index++;
      continue;
    }
    while (index < end && isXmlSpace(raw[index])) index++;
    if (raw[index] !== '=') continue;
    index++;
    while (index < end && isXmlSpace(raw[index])) index++;
    const quote = raw[index];
    if (quote !== '"' && quote !== "'") continue;
    const valueStart = ++index;
    while (index < end && raw[index] !== quote) index++;
    if (index < end && nameLength <= MAX_METADATA_KEY_LENGTH) {
      const candidate = xmlCandidate(raw, valueStart, index, true);
      if (candidate) yield candidate;
    }
    index++;
  }
}

function* metadataCandidates(text: string) {
  const raw = text.trim();
  if (raw.length > MAX_TEXT_BYTES) return;
  const selfClosing = raw.startsWith('<') && isXmlNameChar(raw[1]) && raw.endsWith('/>');
  if (!selfClosing && !/^<[!?]|<\/[\w:.-]+\s*>/.test(raw)) {
    yield raw;
    const decoded = decodeXmlEntities(raw);
    if (decoded !== raw) yield decoded;
    return;
  }

  let index = 0;
  while (index < raw.length) {
    if (raw[index] !== '<') {
      const next = raw.indexOf('<', index);
      const end = next === -1 ? raw.length : next;
      const candidate = xmlCandidate(raw, index, end, true);
      if (candidate) yield candidate;
      index = end;
      continue;
    }
    const cdata = raw.startsWith('<![CDATA[', index);
    if (cdata || raw.startsWith('<!--', index)) {
      const start = index + (cdata ? 9 : 4);
      const end = raw.indexOf(cdata ? ']]>' : '-->', start);
      if (end === -1) break;
      if (cdata) {
        const candidate = xmlCandidate(raw, start, end, false);
        if (candidate) yield candidate;
      }
      index = end + 3;
      continue;
    }
    const start = ++index;
    let quote = '';
    while (index < raw.length) {
      const char = raw[index];
      if (quote) {
        if (char === quote) quote = '';
      } else if (char === '"' || char === "'") quote = char;
      else if (char === '<' || char === '>') break;
      index++;
    }
    if (raw[index] !== '>') continue;
    if (raw[start] !== '!' && raw[start] !== '/') {
      yield* xmlAttributes(raw, start + (raw[start] === '?' ? 1 : 0), index);
    }
    index++;
  }
}

function comfyResult(raw: string | undefined, fallbackCanvas: CanvasSpec) {
  const graph = jsonObject(raw);
  return graph ? parseComfyPromptGraph(graph, fallbackCanvas) : null;
}

function parseMetadataTexts(texts: string[], fallbackCanvas: CanvasSpec): ImageMetadata | null | undefined {
  for (const text of texts) {
    for (const candidate of metadataCandidates(text)) {
      const comfy = comfyResult(candidate.replace(/^prompt:\s*/i, ''), fallbackCanvas);
      if (comfy === undefined) return undefined;
      if (comfy) {
        comfy.context.source = 'image-exif';
        return comfy;
      }
      const a1111 = parseA1111Parameters(candidate, fallbackCanvas, 'image-exif');
      if (a1111) return a1111;
      const comment = jsonObject(candidate);
      if (comment && Object.hasOwn(comment, 'prompt') && ['steps', 'scale', 'uc'].some(key => Object.hasOwn(comment, key))) {
        const novelAi = novelAiResult(comment, fallbackCanvas, 'image-exif');
        if (novelAi) return novelAi;
      }
    }
  }
  return null;
}

export async function parseImageMetadata(bytes: Uint8Array, fallbackCanvas: CanvasSpec): Promise<ImageMetadata | null | undefined> {
  if (bytes.length > MAX_SCAN_BYTES) return undefined;
  if (pngSignature.every((byte, index) => bytes[index] === byte)) {
    const chunks = await extractPngTextChunksAsync(bytes);
    if (!chunks) return undefined;
    const comfy = comfyResult(chunks.prompt, fallbackCanvas);
    if (comfy !== null) return comfy;
    return (chunks.parameters && parseA1111Parameters(chunks.parameters, fallbackCanvas))
      || parseNovelAiChunks(chunks, fallbackCanvas);
  }
  if (matches(bytes, 'RIFF') && matches(bytes, 'WEBP', 8)) {
    return parseMetadataTexts(extractWebpMetadataTexts(bytes), fallbackCanvas);
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return parseMetadataTexts(extractJpegMetadataTexts(bytes), fallbackCanvas);
  }
  return null;
}
