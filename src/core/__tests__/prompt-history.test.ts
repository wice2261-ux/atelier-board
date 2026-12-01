import { expect, it } from 'vitest';
import { appendPromptHistory, createPromptHistoryEntry, historyEntryToSourceContext, isSamePromptSnapshot } from '../prompt-history';
import type { CritiqueSourceContext } from '../schema';

const context: CritiqueSourceContext = {
  source: 'a1111-png', positivePrompt: '雾中森林', negativePrompt: '路灯',
  seed: 0, shift: 3, width: 512, height: 768, loras: [{ name: '晨雾', strengthModel: 0.8 }],
};

it('创建快照并还原干净的来源上下文，独立复制 LoRA', () => {
  const source = { ...context, hasMossLayout: true, imageDataUrl: 'data:image/png;base64,abc' };
  const meta = { id: '稿件', round: 2, createdAt: '2026-12-01T00:00:00.000Z', imageName: '底图.png', note: '保持晨雾' };
  const entry = createPromptHistoryEntry(source, meta);
  expect(entry).toEqual({ ...context, ...meta });
  expect(entry).not.toHaveProperty('imageDataUrl');
  expect(entry.loras?.[0]).not.toBe(source.loras?.[0]);
  const restored = historyEntryToSourceContext(entry);
  expect(restored).toEqual(context);
  expect(restored.loras?.[0]).not.toBe(entry.loras?.[0]);
});

it('对最新一条去重，仅更新不同的非空备注', () => {
  const latest = createPromptHistoryEntry(context, { round: 1, note: '初版', imageName: '底图.png' });
  const duplicate = createPromptHistoryEntry(context, { round: 2, imageName: ' 底图.png ' });
  const history = [latest];
  expect(isSamePromptSnapshot(latest, duplicate)).toBe(true);
  expect(appendPromptHistory(history, duplicate)).toBe(history);
  expect(appendPromptHistory(history, { ...duplicate, note: ' 初版 ' })).toBe(history);
  expect(appendPromptHistory(history, { ...duplicate, note: '   ' })).toBe(history);
  expect(appendPromptHistory(history, { ...duplicate, note: '确认' })).toEqual([{ ...latest, note: '确认' }]);
  expect(latest.note).toBe('初版');
  expect(isSamePromptSnapshot(latest, { ...duplicate, loras: [{ name: '晨雾', strengthModel: 0.9 }] })).toBe(false);
  expect(isSamePromptSnapshot(latest, { ...duplicate, seed: 1 })).toBe(false);
});

it('分别保留不同尺寸或文件名的图片快照', () => {
  const entry = createPromptHistoryEntry(context, { round: 1, imageName: '底图.png' });
  const history = [entry];
  for (const patch of [{ width: 768 }, { height: 512 }, { imageName: '新图.png' }]) {
    const incoming = { ...entry, ...patch, id: 'incoming' };
    expect(appendPromptHistory(history, incoming)).toEqual([entry, incoming]);
  }
});

it('默认保留最近 30 条并保持时间顺序，支持指定容量', () => {
  const entries = Array.from({ length: 33 }, (_, index) =>
    createPromptHistoryEntry({ ...context, seed: index }, { round: index + 1 }));
  const history = entries.reduce((current, entry) => appendPromptHistory(current, entry), [] as typeof entries);
  expect(history).toEqual(entries.slice(-30));
  expect(appendPromptHistory(history, { ...entries[32], seed: 33 }, 2).map(entry => entry.seed)).toEqual([32, 33]);
  expect(appendPromptHistory(history, entries[32], 0)).toEqual([]);
});

it('累计提示词超过预算时仅淘汰最早的记录', () => {
  const entries = Array.from({ length: 9 }, (_, seed) =>
    createPromptHistoryEntry({ ...context, positivePrompt: '字'.repeat(250_000), negativePrompt: '', seed }, { round: 1 }));
  const history = entries.reduce((previous, entry) => appendPromptHistory(previous, entry), [] as typeof entries);
  expect(history).toEqual(entries.slice(1));
});

it('超出单条预算的快照保留原历史引用', () => {
  const entry = createPromptHistoryEntry(context, { round: 1 });
  const history = [entry];
  expect(appendPromptHistory(history, { ...entry, positivePrompt: '字'.repeat(256_001) })).toBe(history);
  expect(appendPromptHistory(history, { ...entry, loras: Array.from({ length: 65 }, () => ({ name: 'LoRA' })) })).toBe(history);
});

it('仅忽略正负提示词均为空的记录，并返回独立数组', () => {
  const entry = createPromptHistoryEntry({ ...context, positivePrompt: '  ', negativePrompt: '\t' }, { round: 1 });
  const history = [createPromptHistoryEntry(context, { round: 1 })];
  const result = appendPromptHistory(history, entry);
  expect(result).toEqual(history);
  expect(result).not.toBe(history);
  const negativeOnly = { ...entry, negativePrompt: '路灯' };
  expect(appendPromptHistory(undefined, negativeOnly)).toEqual([negativeOnly]);
});
