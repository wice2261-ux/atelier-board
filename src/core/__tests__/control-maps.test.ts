import { describe, expect, it } from 'vitest';
import { collectMaskGeometry, collectSketchStrokes, hasCleanMaskContent, hasCleanSketchContent, hasFillableContourArea, isClosedSketchLoop,
  maskControlRenderSignature, sketchControlRenderSignature } from '../control-maps';
import { createInitialDocument, type BoardSketchStroke, type CritiqueItem, type DraftElement } from '../schema';

const loop: BoardSketchStroke['points'] = [[0, 0], [40, 0], [40, 40], [0, 40], [2, 1]];

function stroke(id: string, kind: BoardSketchStroke['kind'], points: BoardSketchStroke['points']): BoardSketchStroke {
  return { id, kind, points, label: '', comment: '' };
}

function layer(id: string, zIndex: number, locked = false): DraftElement {
  return { id, kind: 'subject', label: '', caption: '', bbox: [10, 20, 110, 120], zIndex, locked };
}

function item(id: string, op: CritiqueItem['op']): CritiqueItem {
  return { id, op, status: 'open', label: '', comment: '', actualBbox: [20, 30, 60, 70] };
}

describe('纯净控制图几何', () => {
  it('识别端点接近的闭环并排除短笔画、退化点与开放曲线', () => {
    expect(isClosedSketchLoop(loop)).toBe(true);
    expect(isClosedSketchLoop([[0, 0], [40, 0], [0, 0]])).toBe(true);
    expect(isClosedSketchLoop(loop.slice(0, -1))).toBe(false);
    expect(isClosedSketchLoop([[0, 0], [40, 0]])).toBe(false);
    expect(isClosedSketchLoop([[5, 5], [5, 5], [5, 5]])).toBe(false);
    expect(isClosedSketchLoop([])).toBe(false);
  });

  it('遮罩排除往返直线并保留三角形和交叉闭环', () => {
    const retraced = stroke('retraced', 'contour', [[10, 10], [150, 10], [10, 10]]);
    const triangle = stroke('triangle', 'contour', [[10, 10], [150, 10], [80, 80], [10, 10]]);
    const crossed = stroke('crossed', 'contour', [[20, 20], [100, 100], [20, 100], [100, 20], [20, 20]]);
    expect(isClosedSketchLoop(retraced.points)).toBe(true);
    expect(hasFillableContourArea(retraced.points)).toBe(false);
    expect(hasFillableContourArea(triangle.points)).toBe(true);
    expect(hasFillableContourArea(crossed.points)).toBe(true);
    const doc = { ...createInitialDocument(), sketches: [retraced, triangle, crossed] };
    expect(collectMaskGeometry(doc, { includeClosedContours: true }).closedLoops.map(({ id }) => id))
      .toEqual(['triangle', 'crossed']);
  });

  it('渲染签名忽略笔画与图层文字，并区分实际坐标变化', () => {
    const doc = { ...createInitialDocument(), sketches: [stroke('loop', 'contour', loop)], draftElements: [layer('box', 0)] };
    const edited = structuredClone(doc);
    edited.sketches[0].comment = '修改笔画备注';
    edited.draftElements[0].label = '修改图层名称';
    const maskOpts = { includeClosedContours: true };
    expect(sketchControlRenderSignature(edited)).toEqual(sketchControlRenderSignature(doc));
    expect(maskControlRenderSignature(edited, maskOpts)).toEqual(maskControlRenderSignature(doc, maskOpts));
    edited.sketches[0].points[1] = [50, 0];
    expect(sketchControlRenderSignature(edited)).not.toEqual(sketchControlRenderSignature(doc));
    expect(maskControlRenderSignature(edited, maskOpts)).not.toEqual(maskControlRenderSignature(doc, maskOpts));
  });

  it('按原有顺序选取有效草图笔画，也可只保留轮廓', () => {
    const contour = stroke('contour', 'contour', loop);
    const flow = stroke('flow', 'flow', [[1, 1], [30, 60]]);
    const doc = { ...createInitialDocument(), sketches: [flow, stroke('dot', 'contour', [[10, 10]]), contour] };
    expect(collectSketchStrokes(doc)).toEqual([flow, contour]);
    expect(collectSketchStrokes(doc, { includeFlow: false })).toEqual([contour]);
    expect(hasCleanSketchContent(doc)).toBe(true);
    expect(hasCleanSketchContent({ ...doc, sketches: [flow] }, { includeFlow: false })).toBe(false);
    expect(hasCleanSketchContent(createInitialDocument())).toBe(false);
  });

  it('草案遮罩只选可见图层，默认优先未锁定图层', () => {
    const foreground = { ...layer('front', 3), rotation: -18 };
    const locked = layer('locked', 2, true);
    const background = layer('back', 0);
    const hidden: DraftElement = {
      ...layer('hidden', 1),
      reference: { assetId: 'ref', role: 'none', cropBbox: [0, 0, 40, 40], visible: false, opacity: 1 },
    };
    const doc = { ...createInitialDocument(), draftElements: [foreground, locked, background, hidden] };
    expect(collectMaskGeometry(doc)).toEqual({
      rects: [
        { id: background.id, bbox: background.bbox },
        { id: foreground.id, bbox: foreground.bbox, rotation: -18 },
      ],
      closedLoops: [],
      totalCount: 2,
    });
    expect(collectMaskGeometry(doc, { scope: 'selected', selectedId: locked.id }).rects).toEqual([{ id: locked.id, bbox: locked.bbox }]);
    expect(hasCleanMaskContent(doc, { scope: 'selected', selectedId: hidden.id })).toBe(false);
    expect(hasCleanMaskContent(doc, { scope: 'selected' })).toBe(false);

    const allLocked = { ...doc, draftElements: doc.draftElements.map(element => ({ ...element, locked: true })) };
    expect(collectMaskGeometry(allLocked).rects.map(rect => rect.id)).toEqual(['back', 'locked', 'front']);
  });

  it('评审遮罩覆盖移动的实际框和目标框，且可单独选取保留条目', () => {
    const draft = createInitialDocument();
    const move: CritiqueItem = { ...item('move', 'move'), actualRotation: 15, targetBbox: [80, 90, 120, 130], targetRotation: -25 };
    const lock = item('keep', 'lock');
    const remove = item('remove', 'remove');
    const resolved: CritiqueItem = { ...item('resolved', 'fix'), status: 'resolved' };
    const doc = {
      ...draft, mode: 'critique' as const, draftElements: [layer('draft', 0)],
      critique: { ...draft.critique, items: [move, lock, remove, resolved] },
    };
    const geometry = collectMaskGeometry(doc);
    expect(geometry).toEqual({
      rects: [
        { id: 'move', bbox: move.actualBbox, rotation: 15 },
        { id: 'move:target', bbox: move.targetBbox, rotation: -25 },
        { id: 'remove', bbox: remove.actualBbox },
      ],
      closedLoops: [],
      totalCount: 3,
    });
    expect(collectMaskGeometry(doc, { scope: 'selected', selectedId: move.id }).rects).toEqual(geometry.rects.slice(0, 2));
    expect(collectMaskGeometry(doc, { scope: 'selected', selectedId: lock.id }).rects).toEqual([{ id: lock.id, bbox: lock.actualBbox }]);
    expect(hasCleanMaskContent(doc, { scope: 'selected', selectedId: resolved.id })).toBe(false);
  });

  it.each(['draft', 'critique'] as const)('仅按需填充闭合轮廓（%s）', mode => {
    const doc = { ...createInitialDocument(), mode, sketches: [
      stroke('loop', 'contour', loop), stroke('open', 'contour', loop.slice(0, -1)),
      stroke('flow', 'flow', loop),
    ] };
    expect(hasCleanMaskContent(doc)).toBe(false);
    const options = { scope: 'selected', includeClosedContours: true } as const;
    expect(collectMaskGeometry(doc, options)).toEqual({
      rects: [], closedLoops: [{ id: 'loop', points: loop }], totalCount: 1,
    });
    expect(hasCleanMaskContent(doc, options)).toBe(true);
  });
});
