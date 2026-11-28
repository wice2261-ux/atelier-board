import { describe, expect, it } from 'vitest';
import { historyReducer } from '../../App';
import { createInitialDocument } from '../schema';

describe('画板历史', () => {
  it('冷启动同步不入栈，后续推送可撤销和重做', () => {
    const blank = createInitialDocument();
    const loaded = { ...blank, summary: { ...blank.summary, caption: '恢复会话' } };
    const draft = { ...loaded, summary: { ...loaded.summary, caption: '新草稿' } };
    const initial = historyReducer({ past: [], present: blank, future: [], coldStart: true }, { type: 'remote', doc: loaded });
    expect(historyReducer(initial, { type: 'undo' })).toBe(initial);
    const pushed = historyReducer(initial, { type: 'remote', doc: draft });
    const undone = historyReducer(pushed, { type: 'undo' });
    expect(undone.present).toBe(loaded);
    expect(historyReducer(undone, { type: 'redo' }).present).toBe(draft);
  });

  it('同一文本字段在 1500 毫秒窗口内的输入只占一帧，暂停后另起一帧', () => {
    const blank = createInitialDocument();
    const initial = { past: [], present: blank, future: [] };
    const first = historyReducer(initial, {
      type: 'edit', coalesceKey: 'summary:caption', editedAt: 100,
      change: doc => ({ ...doc, summary: { ...doc.summary, caption: '构' } }),
    });
    const second = historyReducer(first, {
      type: 'edit', coalesceKey: 'summary:caption', editedAt: 1600,
      change: doc => ({ ...doc, summary: { ...doc.summary, caption: '构图' } }),
    });
    expect(second.past).toEqual([blank]);
    expect(historyReducer(second, { type: 'undo' }).present).toBe(blank);
    const third = historyReducer(second, {
      type: 'edit', coalesceKey: 'summary:caption', editedAt: 3101,
      change: doc => ({ ...doc, summary: { ...doc.summary, caption: '构图说明' } }),
    });
    expect(historyReducer(third, { type: 'undo' }).present).toBe(second.present);
  });

  it('切换文本字段或进行普通画板编辑时分别记录历史', () => {
    const blank = createInitialDocument();
    const initial = { past: [], present: blank, future: [] };
    const first = historyReducer(initial, {
      type: 'edit', coalesceKey: 'summary:caption', editedAt: 100,
      change: doc => ({ ...doc, summary: { ...doc.summary, caption: '海报' } }),
    });
    const second = historyReducer(first, {
      type: 'edit', coalesceKey: 'summary:feeling', editedAt: 200,
      change: doc => ({ ...doc, summary: { ...doc.summary, feeling: '轻松' } }),
    });
    const third = historyReducer(second, {
      type: 'edit', change: doc => ({ ...doc, mode: 'critique' }),
    });
    const fourth = historyReducer(third, {
      type: 'edit', coalesceKey: 'summary:feeling', editedAt: 300,
      change: doc => ({ ...doc, summary: { ...doc.summary, feeling: '舒适' } }),
    });
    expect(fourth.past).toEqual([blank, first.present, second.present, third.present]);
  });

  it('初次同步前已进行的本地编辑仍可恢复', () => {
    const blank = createInitialDocument();
    const edited = historyReducer({ past: [], present: blank, future: [], coldStart: true }, {
      type: 'edit', change: doc => ({ ...doc, mode: 'critique' }),
    });
    const pushed = historyReducer(edited, { type: 'remote', doc: blank });
    expect(historyReducer(pushed, { type: 'undo' }).present).toBe(edited.present);
  });
});
