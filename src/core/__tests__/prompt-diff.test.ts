import { expect, it } from 'vitest';
import { diffPromptParameters, diffPromptText, tokenizePrompt } from '../prompt-diff';

it.each([
  ['a red fox', 'a blue fox', 'red', 'blue'],
  ['1girl, long_hair, (blue_eyes:1.2)', '1girl, short_hair, (blue_eyes:1.2)', 'long_hair', 'short_hair'],
  ['작은 여우', '커다란 여우', '작은', '커다란'],
  ['夕阳下的红狐狸', '夕阳下的白狐狸', '红', '白'],
])('仅高亮 %s 中替换的词或字', (before, after, removed, added) => {
  expect(diffPromptText(before, after)).toMatchObject({
    mode: 'token', changed: true, removedCount: 1, addedCount: 1,
    segments: expect.arrayContaining([{ type: 'removed', text: removed }, { type: 'added', text: added }]),
  });
});

it.each([
  ['', ''], ['', '云'], ['云', ''], ['一样 🦊', '一样 🦊'],
  ['  A\t(雾:1.25),\r\n晴天🦊！', 'A\t(雾:1.5)，\n晴天🦝！'],
  ['one two one', 'two one two'],
])('保留 %j 到 %j 的完整原文', (before, after) => {
  const result = diffPromptText(before, after);
  expect(tokenizePrompt(before).join('')).toBe(before);
  expect(result.segments.filter(segment => segment.type !== 'added').map(segment => segment.text).join('')).toBe(before);
  expect(result.segments.filter(segment => segment.type !== 'removed').map(segment => segment.text).join('')).toBe(after);
  expect(result.changed).toBe(before !== after);
});

it('词数乘积超限时按子句保留共同前后文', () => {
  const prefix = '蓝'.repeat(650);
  const before = prefix + ',旧区域,尾部';
  const after = prefix + ',新区域,尾部';
  expect(diffPromptText(before, after)).toEqual({
    mode: 'clause', changed: true, removedCount: 1, addedCount: 1,
    segments: [
      { type: 'equal', text: prefix + ',' },
      { type: 'removed', text: '旧区域' },
      { type: 'added', text: '新区域' },
      { type: 'equal', text: ',尾部' },
    ],
  });
});

it('单侧超过词数上限时降级，即使另一侧为空', () => {
  const before = '云'.repeat(2001);
  expect(diffPromptText(before, '')).toMatchObject({
    mode: 'clause', addedCount: 0, removedCount: 1, segments: [{ type: 'removed', text: before }],
  });
});

it('大量子句仍能从各自的差异片段还原', () => {
  const before = '旧区域,\n'.repeat(10_000);
  const after = '新区域，'.repeat(10_000);
  const { segments, mode } = diffPromptText(before, after);
  expect(mode).toBe('clause');
  expect(segments.filter(segment => segment.type !== 'added').map(segment => segment.text).join('')).toBe(before);
  expect(segments.filter(segment => segment.type !== 'removed').map(segment => segment.text).join('')).toBe(after);
});

it('比较生成参数，保留零值、LoRA 权重及单边尺寸', () => {
  expect(diffPromptParameters(
    { model: '甲', loras: [{ name: '雾', strengthModel: 0 }], sampler: '甲', scheduler: '甲', steps: 20, cfg: 4, guidance: 3, shift: 2, seed: 0, width: 512 },
    { model: '乙', loras: [{ name: '雾', strengthModel: 1 }], sampler: '乙', scheduler: '乙', steps: 21, cfg: 5, guidance: 4, shift: 3, width: 512, height: 768 },
    'en',
  )).toEqual([
    { key: 'model', before: '甲', after: '乙' },
    { key: 'loras', before: '雾 (Model 0)', after: '雾 (Model 1)' },
    { key: 'sampler', before: '甲', after: '乙' },
    { key: 'scheduler', before: '甲', after: '乙' },
    { key: 'steps', before: '20', after: '21' },
    { key: 'cfg', before: '4', after: '5' },
    { key: 'guidance', before: '3', after: '4' },
    { key: 'shift', before: '2', after: '3' },
    { key: 'seed', before: '0', after: undefined },
    { key: 'size', before: 'width 512', after: '512 × 768' },
  ]);
  expect(diffPromptParameters({ loras: [{ name: '雾' }] }, { loras: [{ name: '雾' }] })).toEqual([]);
});
