import { describe, expect, it } from 'vitest';
import { boardTools } from '../../canvas/geometry';
import { createPromptHistoryEntry } from '../../core/prompt-history';
import { createInitialDocument } from '../../core/schema';
import { restorePromptBaseline } from '../prompt-baseline';

describe('画布工具顺序', () => {
  it('Draft 的矢量快捷键为 5–7，Critique 的矢量快捷键为 6–8', () => {
    expect(boardTools(true)).toEqual(['subject', 'text', 'region', 'foreground', 'light', 'gaze', 'direction']);
    expect(boardTools(false)).toEqual(['fix', 'move', 'lock', 'add', 'remove', 'light', 'gaze', 'direction']);
  });
});

it('恢复快照保留历史、当前轮次与底图，并清除旧基底的 MOSS 标记', () => {
  const doc = createInitialDocument();
  const entry = createPromptHistoryEntry({ source: 'novelai-png', positivePrompt: 'lake', negativePrompt: 'fog', cfg: 5 }, { round: 1 });
  const history = [entry];
  doc.critique = {
    ...doc.critique, history, round: 3, imageName: 'current.png',
    sourceContext: { source: 'manual', positivePrompt: 'previous', hasMossLayout: true },
  };
  const restored = restorePromptBaseline(doc, entry);
  expect(restored.critique.history).toBe(history);
  expect(restored.critique.round).toBe(3);
  expect(restored.critique.imageName).toBe('current.png');
  expect(restored.critique.sourceContext).toMatchObject({
    source: 'novelai-png', positivePrompt: 'lake', negativePrompt: 'fog', cfg: 5,
  });
  expect(restored.critique.sourceContext?.hasMossLayout).toBeUndefined();
  expect(doc.critique.sourceContext?.positivePrompt).toBe('previous');
});

it('恢复合法的 MOSS 快照时重新启用幽灵蓝图', () => {
  const doc = createInitialDocument();
  const positivePrompt = JSON.stringify({
    bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized',
    summary: { caption: '松树', meta: [] },
    items: [{ label: '松树', bbox: [-192, -256, 192, 256] }],
  });
  const entry = createPromptHistoryEntry({ source: 'atelier-ai', positivePrompt }, { round: 1 });
  expect(restorePromptBaseline(doc, entry).critique.sourceContext?.hasMossLayout).toBe(true);
});
