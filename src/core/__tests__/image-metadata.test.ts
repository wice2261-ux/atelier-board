import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import {
  extractPngTextChunksAsync, extractJpegMetadataTexts, extractWebpMetadataTexts,
  parseA1111Parameters, parseImageMetadata,
} from '../image-metadata';
import { pngChunkCrc } from '../png';
import { createInitialDocument } from '../schema';

const canvas = createInitialDocument().canvas;
const params = '山间海报\nSteps: 24, Seed: 0';
const graph = JSON.stringify({ '1': { class_type: 'CLIPTextEncode', inputs: { text: '山间海报' } } });

function pngChunk(type: string, ...parts: (Uint8Array | string)[]) {
  const data = Buffer.concat(parts.map(part => Buffer.from(part)));
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(pngChunkCrc(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function png(...chunks: Uint8Array[]) {
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks, pngChunk('IEND')]);
}

function tiffComment(comment: Buffer, little: boolean, invalidOffset = false) {
  const tiff = Buffer.alloc(44 + comment.length);
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length);
  tiff.write(little ? 'II' : 'MM');
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  view.setUint16(8, 1, little);
  view.setUint16(10, 0x8769, little);
  view.setUint16(12, 4, little);
  view.setUint32(14, 1, little);
  view.setUint32(18, 26, little);
  view.setUint16(26, 1, little);
  view.setUint16(28, 0x9286, little);
  view.setUint16(30, 7, little);
  view.setUint32(32, comment.length, little);
  view.setUint32(36, invalidOffset ? 0xffffffff : 44, little);
  comment.copy(tiff, 44);
  return tiff;
}

function jpeg(data: Buffer, marker = 0xe1) {
  const header = Buffer.from([0xff, 0xd8, 0xff, marker, 0, 0]);
  header.writeUInt16BE(data.length + 2, 4);
  return Buffer.concat([header, data, Buffer.from([0xff, 0xd9])]);
}

function jpegExif(tiff: Buffer) {
  return jpeg(Buffer.concat([Buffer.from('Exif\0\0'), tiff]));
}

function riffChunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(8 + data.length + data.length % 2);
  chunk.write(type);
  chunk.writeUInt32LE(data.length, 4);
  data.copy(chunk, 8);
  return chunk;
}

function webp(...chunks: Buffer[]) {
  const header = Buffer.from('RIFF\0\0\0\0WEBP');
  header.writeUInt32LE(4 + chunks.reduce((size, chunk) => size + chunk.length, 0), 4);
  return Buffer.concat([header, ...chunks]);
}

it.each([
  ['prompt', graph, 'comfyui-png'],
  ['parameters', params, 'a1111-png'],
])('复活 zTXt 中的 %s', async (key, raw, source) => {
  const image = png(pngChunk('zTXt', key + '\0\0', deflateSync(raw)));
  expect((await parseImageMetadata(image, canvas))?.context).toMatchObject({ source, positivePrompt: '山间海报' });
});

it('复活压缩 iTXt 并跳过损坏的压缩块', async () => {
  const image = png(
    pngChunk('zTXt', 'prompt\0\0invalid'),
    pngChunk('iTXt', 'parameters\0\x01\0zh\0参数\0', deflateSync(params)),
  );
  expect((await parseImageMetadata(image, canvas))?.context).toMatchObject({ source: 'a1111-png', steps: 24 });
});

it('拒绝 CRC 错误的文本块', async () => {
  const chunk = pngChunk('tEXt', 'parameters\0' + params);
  chunk[chunk.length - 1] ^= 1;
  expect(await parseImageMetadata(png(chunk), canvas)).toBeNull();
});

it('在解压输出超过累计上限时中止', async () => {
  const chunk = pngChunk('zTXt', 'parameters\0\0', deflateSync(Buffer.alloc(9 * 1024 * 1024)));
  expect(await extractPngTextChunksAsync(png(chunk))).toBeUndefined();
  expect(await parseImageMetadata(png(chunk), canvas)).toBeUndefined();
}, 2000);

it('保留多行提示词并解析 Forge 参数和 LoRA', () => {
  const positive = '第一行\n第二行 <lora:style:0.8:0.6> <lora:ink:-0.5> <lora:bad:NaN>';
  const raw = positive + '\nNegative prompt: 模糊\n低清晰度\n'
    + 'Steps: 30, Sampler: Euler, Schedule type: Karras,\n'
    + 'CFG scale: 7, Distilled CFG Scale: 3.5, Seed: 0, Size: 1024x768,\n'
    + 'Model: "foo, bar", Shift: 2.5, Lora hashes: "style: 123, extra: 456, extra: 456"\n';
  expect(parseA1111Parameters(raw, canvas)?.context).toMatchObject({
    positivePrompt: positive, negativePrompt: '模糊\n低清晰度', steps: 30, sampler: 'Euler',
    scheduler: 'Karras', cfg: 7, guidance: 3.5, seed: 0, width: 1024, height: 768,
    model: 'foo, bar', shift: 2.5,
    loras: [{ name: 'style', strengthModel: 0.8, strengthClip: 0.6 }, { name: 'ink', strengthModel: -0.5 }, { name: 'extra' }],
  });
  const context = parseA1111Parameters(params, canvas)?.context;
  expect(context?.positivePrompt).toBe('山间海报');
  expect(context?.negativePrompt).toBeUndefined();
  expect(parseA1111Parameters('普通文本', canvas)).toBeNull();
});

it('复活 NovelAI PNG 并使用 Description 兜底', async () => {
  const image = png(
    pngChunk('tEXt', 'Software\0NovelAI'),
    pngChunk('iTXt', 'Description\0\0\0\0\0山间海报'),
    pngChunk('tEXt', 'Source\0NovelAI Diffusion'),
    pngChunk('tEXt', 'Comment\0{"uc":"模糊","steps":28,"scale":5,"sampler":"k_euler","noise_schedule":"karras","seed":9,"width":832,"height":1216}'),
  );
  expect((await parseImageMetadata(image, canvas))?.context).toMatchObject({
    source: 'novelai-png', positivePrompt: '山间海报', negativePrompt: '模糊', steps: 28, cfg: 5,
    sampler: 'k_euler', scheduler: 'karras', seed: 9, model: 'NovelAI Diffusion', width: 832, height: 1216,
  });
});

it('在线性时间内跳过无冒号片段和超长键，并识别引号中的分隔符', () => {
  const fragment = '    word'.repeat(25_000);
  const raw = `山\nSteps: 24,${' '.repeat(200_000)}word, ${fragment}: ignored, Model: "foo: bar, \\"baz\\"", Seed: 7`;
  const start = performance.now();
  expect(parseA1111Parameters(raw, canvas)?.context).toMatchObject({
    steps: 24, model: 'foo: bar, "baz"', seed: 7,
  });
  expect(performance.now() - start).toBeLessThan(500);
});

it.each([
  ['小端 ASCII', Buffer.from('ASCII\0\0\0' + params), true, '山间海报'],
  ['大端 UTF-16BE', Buffer.concat([Buffer.from('UNICODE\0'), Buffer.from(params + '\0', 'utf16le').swap16()]), false, '山间海报'],
  ['ComfyUI JSON', Buffer.from('prompt: ' + graph), true, '山间海报'],
  ['NovelAI JSON', Buffer.from('{"prompt":"山间海报","steps":20,"scale":NaN}'), true, '山间海报'],
])('复活 JPEG EXIF UserComment 中的%s', async (_label, comment, little, positivePrompt) => {
  const image = jpegExif(tiffComment(comment, little));
  expect(extractJpegMetadataTexts(image)).toHaveLength(1);
  expect((await parseImageMetadata(image, canvas))?.context).toMatchObject({ source: 'image-exif', positivePrompt });
});

it.each([false, true])('读取 WebP EXIF（Exif 前缀=%s）和奇数 RIFF padding', async prefixed => {
  const tiff = tiffComment(Buffer.from('ASCII\0\0\0' + params), true);
  const data = prefixed ? Buffer.concat([Buffer.from('Exif\0\0'), tiff]) : tiff;
  const image = webp(riffChunk('JUNK', Buffer.from('x')), riffChunk('EXIF', data));
  expect(extractWebpMetadataTexts(image)).toEqual([params]);
  expect((await parseImageMetadata(image, canvas))?.context).toMatchObject({ source: 'image-exif', steps: 24 });
});

it('从 WebP XMP 属性、JPEG XMP 文本及 JPEG COM 恢复参数', async () => {
  const xmp = Buffer.from('<x:xmpmeta><rdf:Description data="&lt;lora:style:0.8&gt; &amp; 山&#xA;Steps: 24, Model: &quot;foo, bar&quot;" /></x:xmpmeta>');
  const image = webp(riffChunk('XMP ', xmp));
  expect(extractWebpMetadataTexts(image)).toEqual([xmp.toString()]);
  expect((await parseImageMetadata(image, canvas))?.context).toMatchObject({
    source: 'image-exif', steps: 24, positivePrompt: '<lora:style:0.8> & 山', model: 'foo, bar',
  });
  const jpegXmp = jpeg(Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:li>' + params + '</rdf:li></x:xmpmeta>'));
  expect((await parseImageMetadata(jpegXmp, canvas))?.context.steps).toBe(24);
  expect((await parseImageMetadata(jpeg(Buffer.from(params), 0xfe), canvas))?.context.steps).toBe(24);
});

it('安全处理 JPEG 和 WebP 的畸形 TIFF 偏移与截断数据', async () => {
  const invalid = tiffComment(Buffer.from(params), true, true);
  const truncated = tiffComment(Buffer.from(params), false).subarray(0, 34);
  for (const tiff of [invalid, truncated, Buffer.from('II')]) {
    expect(await parseImageMetadata(jpegExif(tiff), canvas)).toBeNull();
    expect(await parseImageMetadata(webp(riffChunk('EXIF', tiff)), canvas)).toBeNull();
  }
  expect(await parseImageMetadata(jpegExif(invalid).subarray(0, 7), canvas)).toBeNull();
  expect(await parseImageMetadata(webp(riffChunk('EXIF', invalid)).subarray(0, 20), canvas)).toBeNull();
});

it('在线性时间内扫描没有等号的 XMP 属性，并保留标签内容和 CDATA', async () => {
  const fragment = '    word'.repeat(25_000);
  const xmp = '<x:xmpmeta><rdf:Description ' + fragment + ' ' + 'a'.repeat(200_000)
    + '><rdf:li><![CDATA[' + params + ']]></rdf:li></rdf:Description></x:xmpmeta>';
  const image = webp(riffChunk('XMP ', Buffer.from(xmp)));
  const start = performance.now();
  expect((await parseImageMetadata(image, canvas))?.context).toMatchObject({
    source: 'image-exif', positivePrompt: '山间海报', steps: 24,
  });
  expect(performance.now() - start).toBeLessThan(500);
});

it('多个压缩文本块共享解压预算', async () => {
  const value = deflateSync(Buffer.alloc(5 * 1024 * 1024, 65));
  const image = png(pngChunk('zTXt', 'first\0\0', value), pngChunk('zTXt', 'second\0\0', value));
  expect(await extractPngTextChunksAsync(image)).toBeUndefined();
});

it('从 A1111 正向提示词恢复 MOSS 版式', () => {
  const moss = JSON.stringify({
    bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized',
    summary: { caption: '雾中松树', meta: ['poster'] },
    items: [{ label: '松树', bbox: [-192, -256, 192, 256] }],
  });
  const result = parseA1111Parameters(moss + '\nSteps: 20, Size: 1024x768', canvas);
  expect(result?.context).toMatchObject({ positivePrompt: moss, hasMossLayout: true });
  expect(result?.mossDraft?.canvas).toMatchObject({ width: 1024, height: 768 });
});
