import { describe, expect, it } from 'vitest';
import { parseDocument } from '../../adapters/clipboard-file';
import { createInitialDocument } from '../schema';
import { buildSemanticContext } from '../semantic-lens';

const targetImageDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aHsAAAAASUVORK5CYII=';

describe('评审策略', () => {
  it('纯图默认按参考改创给出完整稿与回写指引', () => {
    const doc = createInitialDocument();
    doc.mode = 'critique';
    const markdown = buildSemanticContext(doc);
    expect(markdown).toContain('参考改创');
    expect(markdown).toContain('构图与氛围参考');
    expect(markdown).toContain('不在乎未锁定区域');
    expect(markdown).toContain('sync_prompt_to_board');
  });

  it('从首轮复原切换到带目标原图的双图修订', () => {
    const doc = createInitialDocument();
    doc.mode = 'critique';
    doc.critique.strategy = 'iterative-restore';
    expect(buildSemanticContext(doc)).toContain('首版复原基底稿');
    Object.assign(doc.critique, { targetImageName: 'target.png', targetImageDataUrl, imageName: 'target.png', imageDataUrl: targetImageDataUrl });
    expect(buildSemanticContext(doc)).not.toContain('双图对比');
    Object.assign(doc.critique, { round: 2, targetImageName: 'target.png', targetImageDataUrl, imageName: 'round-2.png', imageDataUrl: undefined,
      sourceContext: { source: 'atelier-ai', positivePrompt: 'A lake at dusk' } });
    const markdown = buildSemanticContext(doc);
    expect(markdown).toContain('第 2 轮');
    expect(markdown).toContain('迭代复原');
    expect(markdown).toContain('双图对比');
    expect(markdown).toContain('sync_prompt_to_board');
  });

  it('接收目标图和 AI 来源', () => {
    const doc = createInitialDocument();
    Object.assign(doc.critique, { strategy: 'iterative-restore', targetImageName: 'target.png', targetImageDataUrl,
      sourceContext: { source: 'atelier-ai', positivePrompt: 'A lake' } });
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it.each([
    { strategy: 'unknown' }, { strategy: null }, { targetImageName: 42 }, { targetImageName: '' },
    { targetImageDataUrl: 'https://example.com/target.png' }, { targetImageDataUrl: 'data:image/png;base64,??' },
    { sourceContext: { source: 'unknown', positivePrompt: 'A lake' } },
  ])('拒绝无效评审字段 %j', patch => {
    const doc = createInitialDocument();
    Object.assign(doc.critique, patch);
    expect(() => parseDocument(JSON.stringify(doc))).toThrow();
  });
});
