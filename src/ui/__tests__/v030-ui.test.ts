import { describe, expect, it } from 'vitest';
import { historyReducer } from '../../App';
import { applyReferenceSelection } from '../../canvas/reference-placement';
import { createInitialDocument, type AtelierBoardDocument, type ReferenceAsset } from '../../core/schema';
import { removeBoardBox, sanitizeBoardBoxReferences } from '../board-objects';
import { FacingDial, facingAngleFromOffset } from '../FacingDial';
import { createReferenceEditor, referenceEditorSelection, selectWholeImage, setReferenceFlip } from '../reference-selection';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

describe('主体朝向', () => {
  it.each([
    [0, 12, 0], [10, 10, 45], [12, 0, 90], [10, -10, 135],
    [0, -12, 180], [-10, -10, -135], [-12, 0, -90], [-10, 10, -45],
  ])('偏移 (%s, %s) 对应 %s°', (dx, dy, expected) => {
    expect(facingAngleFromOffset(dx, dy, false)).toBe(expected);
  });

  it('按住 Shift 将正负角度吸附到 15°', () => {
    expect(facingAngleFromOffset(1, 2, false)).toBeCloseTo(26.6);
    expect(facingAngleFromOffset(1, 2, true)).toBe(30);
    expect(facingAngleFromOffset(-1, 2, true)).toBe(-30);
  });

  it('渲染键盘可访问的罗盘和当前角度胶囊', () => {
    const html = renderToStaticMarkup(createElement(FacingDial, { label: '主体朝向', value: 45, onChange: () => {} }));
    expect(html).toContain('role="slider"');
    expect(html).toContain('aria-valuenow="45"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>\+45°/);
  });

  it('长时间拖动仍只添加一个 Undo 步骤，下一次拖动独立记录', () => {
    const present = createInitialDocument();
    const slide = (yaw: number, editedAt: number, sliding: boolean) => ({
      type: 'edit' as const, coalesceKey: 'layer:subject:facingYaw', editedAt, sliding,
      change: (doc: AtelierBoardDocument) => ({ ...doc, summary: { ...doc.summary, caption: String(yaw) } }),
    });
    let history = historyReducer({ present, past: [], future: [] }, slide(40, 0, true));
    history = historyReducer(history, slide(45, 2000, true));
    history = historyReducer(history, slide(50, 5000, false));
    expect(history.past).toEqual([present]);
    expect(history.present.summary.caption).toBe('50');
    history = historyReducer(history, slide(60, 5100, true));
    expect(history.past).toHaveLength(2);
    expect(historyReducer(history, { type: 'undo' }).present.summary.caption).toBe('50');
  });
});

const asset: ReferenceAsset = {
  id: 'ref', code: 'A', name: '参考图', imageDataUrl: 'data:image/png;base64,AA==',
  naturalWidth: 100, naturalHeight: 80,
};

describe('裁选框镜像', () => {
  it('独立切换两个轴，并在确认后恢复重裁状态', () => {
    let editor = selectWholeImage(createReferenceEditor(asset, 'draft'), asset);
    editor = setReferenceFlip(editor, 1, 'flipX', true);
    editor = setReferenceFlip(editor, 1, 'flipY', true);
    editor = setReferenceFlip(editor, 1, 'flipX', false);
    const selection = {
      ...referenceEditorSelection(editor), addCanvasVectors: true,
      sourceVectors: [{ kind: 'direction' as const, from: [20, 20] as [number, number], to: [70, 60] as [number, number] }],
    };
    const doc = applyReferenceSelection({ ...createInitialDocument(), references: [asset] },
      asset.id, selection, { boxes: ['subject'], vectors: ['arrow'] });
    const [layer] = doc.draftElements;
    const [left, top, right, bottom] = layer.bbox;
    const [vector] = doc.vectors!;
    expect(layer.reference?.flipX).toBeUndefined();
    expect(layer.reference?.flipY).toBe(true);
    expect(vector.from[0]).toBeCloseTo(left + 0.2 * (right - left));
    expect(vector.from[1]).toBeCloseTo(bottom - 0.25 * (bottom - top));
    expect(vector.to[0]).toBeCloseTo(left + 0.7 * (right - left));
    expect(vector.to[1]).toBeCloseTo(bottom - 0.75 * (bottom - top));
    const recrop = createReferenceEditor(asset, 'draft', { targetMode: 'draft', layer });
    expect(recrop.boxes[0]).toMatchObject({ flipX: undefined, flipY: true });
  });
});

function boardWithAnchors(): AtelierBoardDocument {
  const doc = createInitialDocument();
  return {
    ...doc, camera: { shotSize: 'auto', focusElementId: 'subject' },
    draftElements: [{ id: 'subject', kind: 'subject', bbox: [0, 0, 40, 40], zIndex: 1, label: '', caption: '', locked: false }],
    critique: { ...doc.critique, items: [{ id: 'fix', op: 'fix', status: 'open', actualBbox: [50, 50, 80, 80], label: '', comment: '' }] },
    vectors: [{
      id: 'arrow', kind: 'light', label: '', comment: '', from: [30, 30], to: [60, 60],
      fromAnchor: { elementId: 'subject', relX: 0.75, relY: 0.75 },
      toAnchor: { elementId: 'fix', relX: 0.3333, relY: 0.3333 },
    }],
  };
}

describe('删除框后的引用清理', () => {
  it('删除 Draft 框后仅解除对应锚点，坐标不变且默认摄影设置归空', () => {
    const doc = boardWithAnchors();
    const next = removeBoardBox(doc, 'draft', 'subject');
    expect(next.draftElements).toEqual([]);
    expect(next.camera).toBeUndefined();
    expect(next.vectors?.[0]).toEqual({ ...doc.vectors?.[0], fromAnchor: undefined });
  });

  it('删除 Critique 框时保留摄影对焦和另一端锚点', () => {
    const doc = boardWithAnchors();
    const next = removeBoardBox(doc, 'critique', 'fix');
    expect(next.critique.items).toEqual([]);
    expect(next.camera).toBe(doc.camera);
    expect(next.vectors?.[0]).toEqual({ ...doc.vectors?.[0], toAnchor: undefined });
  });

  it('替换 Draft 框时清除失效引用并保留其余摄影设置', () => {
    const doc = boardWithAnchors();
    const next = sanitizeBoardBoxReferences({ ...doc, draftElements: [], camera: { ...doc.camera, dof: 'shallow' } });
    expect(next.camera).toEqual({ dof: 'shallow' });
    expect(next.vectors?.[0].fromAnchor).toBeUndefined();
    expect(next.vectors?.[0].toAnchor).toBe(doc.vectors?.[0].toAnchor);
  });
});
