import { describe, expect, it } from 'vitest';
import { createInitialDocument, type ReferenceAsset } from '../../core/schema';
import { buildSubmissionContent } from '../mcp-app';
import { UNCHANGED_IMAGE_REF } from '../port';
import { restoreRemoteImages } from '../use-realtime-board';

describe('远端画板图片缓存', () => {
  const imageDataUrl = 'data:image/png;base64,AA==';
  const targetImageDataUrl = 'data:image/png;base64,BB==';
  const imageHash = '0123456789abcdef';
  const targetImageHash = 'fedcba9876543210';
  const cache = { imageDataUrl, targetImageDataUrl, knownImageHash: imageHash, knownTargetImageHash: targetImageHash };
  const doc = createInitialDocument();
  const wire = { ...doc, critique: {
    ...doc.critique, imageDataUrl: UNCHANGED_IMAGE_REF, targetImageDataUrl: UNCHANGED_IMAGE_REF,
  } };

  it('独立还原底图和目标图，保持远端文档不可变', () => {
    const restored = restoreRemoteImages(wire, { imageHash, targetImageHash }, cache);
    expect(restored.critique).toMatchObject({ imageDataUrl, targetImageDataUrl });
    expect(wire.critique.imageDataUrl).toBe(UNCHANGED_IMAGE_REF);
  });

  it('拒绝使用哈希不匹配的缓存', () => {
    expect(() => restoreRemoteImages(wire, { imageHash: targetImageHash, targetImageHash }, cache)).toThrow();
  });

  it('按素材 ID 和哈希还原参考图，保留其他新图', () => {
    const first: ReferenceAsset = { id: 'ref-a', code: 'A', name: '背景', imageDataUrl, naturalWidth: 10, naturalHeight: 20 };
    const second: ReferenceAsset = { ...first, id: 'ref-b', code: 'B', imageDataUrl: targetImageDataUrl };
    const document = { ...doc, references: [{ ...first, imageDataUrl: UNCHANGED_IMAGE_REF }, second] };
    const hashes = { 'ref-a': imageHash, 'ref-b': targetImageHash };
    const local = { references: new Map([['ref-a', imageDataUrl]]), knownReferenceHashes: hashes };
    const restored = restoreRemoteImages(document, { referenceHashes: hashes }, local);
    expect(restored.references).toEqual([first, second]);
    expect(restored.references?.[1]).toBe(second);
    expect(document.references[0].imageDataUrl).toBe(UNCHANGED_IMAGE_REF);
    expect(() => restoreRemoteImages(document, { referenceHashes: { 'ref-a': targetImageHash } }, local)).toThrow('缓存不一致');
  });

  it('参考素材提交时按主画布和拼版顺序附图，迭代复原保留目标对比', () => {
    const images = (content: ReturnType<typeof buildSubmissionContent>) => content.flatMap(block => block.type === 'image' ? [block.data] : []);
    expect(images(buildSubmissionContent(doc, 'AA==', 'BB=='))).toEqual(['AA==', 'BB==']);
    const restore = { ...doc, mode: 'critique' as const, critique: { ...doc.critique, strategy: 'iterative-restore' as const, targetImageDataUrl } };
    expect(images(buildSubmissionContent(restore, 'AA==', 'CC=='))).toEqual(['BB==', 'AA==']);
    expect(images(buildSubmissionContent(doc, 'A'.repeat(4 * 1024 * 1024 + 4), 'BB=='))).toEqual(['BB==']);
  });

  it('远端发送完整图片或清除图片时不读取缓存', () => {
    const next = { ...doc, critique: { ...doc.critique, imageDataUrl: targetImageDataUrl } };
    expect(restoreRemoteImages(next, { imageHash: targetImageHash }, cache)).toBe(next);
  });
});
