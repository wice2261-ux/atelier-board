import { describe, expect, it } from 'vitest';
import {
  computeVectorAnchor, detachVectorsForDeletedBox, reconcileVectorsForCanvas, resolveAnchoredPoint, sanitizeVectorAnchors, syncVectorsForMovedBox,
} from '../vector-anchors';
import type { BBoxXYXY, BoardVector } from '../schema';

const box: BBoxXYXY = [100, 100, 300, 200];
const canvas = { width: 500, height: 400 };
const arrow: BoardVector = {
  id: 'arrow', kind: 'gaze', label: 'Glance', comment: '',
  from: [150, 150], to: [250, 150],
  fromAnchor: { elementId: 'subject', relX: 0.25, relY: 0.5 },
  toAnchor: { elementId: 'subject', relX: 0.75, relY: 0.5 },
};

describe('vector anchor projection', () => {
  it.each([
    { rotation: undefined, expected: [150, 150] },
    { rotation: 45, expected: [164.6, 114.6] },
    { rotation: 90, expected: [200, 100] },
  ])('maps both ways at $rotation degrees', ({ rotation, expected }) => {
    const point = resolveAnchoredPoint(box, rotation, arrow.fromAnchor!);
    expect(point).toEqual(expected);
    const recovered = computeVectorAnchor(point, box, rotation, 'subject');
    expect(recovered?.elementId).toBe('subject');
    expect(recovered?.relX).toBeCloseTo(0.25, 3);
    expect(recovered?.relY).toBeCloseTo(0.5, 3);
    expect(resolveAnchoredPoint(box, rotation, recovered!)).toEqual(point);
  });

  it('hit-tests in box-local coordinates and clamps anchors found within the margin', () => {
    expect(computeVectorAnchor([252, 55], box, 90, 'subject')).toBeUndefined();
    expect(computeVectorAnchor([252, 55], box, 90, 'subject', 5))
      .toEqual({ elementId: 'subject', relX: 0.025, relY: 0 });
    expect(computeVectorAnchor([100, 100], box, undefined, 'subject'))
      .toEqual({ elementId: 'subject', relX: 0, relY: 0 });
  });
});

describe('vector anchor updates', () => {
  it('moves a coincident anchored endpoint by half a pixel on a 1×1 canvas', () => {
    const coincident = { ...arrow, fromAnchor: { ...arrow.fromAnchor!, relX: 0.5 }, toAnchor: { ...arrow.toAnchor!, relX: 0.5 } };
    const result = syncVectorsForMovedBox([coincident], 'subject', [0, 0, 1, 1], undefined, { width: 1, height: 1 });
    expect(result?.[0]).toMatchObject({ from: [0.5, 0.5], to: [1, 0.5] });
  });
  it('moves both anchored endpoints with box translation, scaling, and rotation', () => {
    const updated = syncVectorsForMovedBox([arrow], 'subject', [200, 50, 600, 250], 90, canvas);
    expect(updated).toEqual([{ ...arrow, from: [400, 50], to: [400, 250] }]);
    const clamped = syncVectorsForMovedBox([arrow], 'subject', [450, 50, 850, 250], undefined, canvas);
    expect(clamped).toEqual([{ ...arrow, from: [500, 150], to: [499, 150] }]);

    const oneEnd = { ...arrow, toAnchor: { ...arrow.toAnchor!, elementId: 'other' } };
    expect(syncVectorsForMovedBox([oneEnd], 'subject', [450, 50, 850, 250], undefined, canvas))
      .toEqual([{ ...oneEnd, from: [500, 150] }]);
  });

  it('returns the original array if no endpoint changes', () => {
    const vectors = [arrow];
    expect(syncVectorsForMovedBox(vectors, 'other', box, 0, canvas)).toBe(vectors);
    expect(syncVectorsForMovedBox(vectors, 'subject', box, 0, canvas)).toBe(vectors);
    expect(syncVectorsForMovedBox(undefined, 'subject', box, 0, canvas)).toBeUndefined();
  });

  it('锚点移动后与固定端重合时，在新位置分离 1px', () => {
    const oneEnd = { ...arrow, toAnchor: undefined };
    expect(syncVectorsForMovedBox([oneEnd], 'subject', [200, 100, 400, 200], 0, canvas))
      .toEqual([{ ...oneEnd, from: [250, 150], to: [251, 150] }]);
    const collapsed = { ...arrow, toAnchor: arrow.fromAnchor };
    expect(syncVectorsForMovedBox([collapsed], 'subject', [100, 50, 400, 150], 45, canvas))
      .toEqual([{ ...collapsed, from: [197, 47], to: [198, 47] }]);
  });

  it('改画幅时解析两类最终框的旋转锚点，并仅缩放自由端点', () => {
    const nextCanvas = { width: 250, height: 800 };
    const layer = { id: 'subject', bbox: box, rotation: 90, kind: 'subject' as const, label: '', caption: '', zIndex: 1, locked: false };
    const item = { id: 'review', actualBbox: [180, 100, 380, 200] as BBoxXYXY, actualRotation: 90,
      op: 'move' as const, status: 'open' as const, label: '', comment: '' };
    const toAnchor = { ...arrow.toAnchor!, elementId: item.id };
    const result = reconcileVectorsForCanvas([
      { ...arrow, toAnchor }, { ...arrow, toAnchor: undefined }, { ...arrow, fromAnchor: undefined, toAnchor },
    ], [layer], [item], canvas, nextCanvas);
    expect(result?.map(({ from, to }) => [from, to])).toEqual([
      [[200, 100], [250, 200]], [[200, 100], [125, 300]], [[75, 300], [250, 200]],
    ]);
  });

  it('自由端缩放到同一画幅边缘时使用画幅内的 1px 偏移', () => {
    const vector = { ...arrow, from: [500, 400] as [number, number], to: [600, 400] as [number, number],
      fromAnchor: undefined, toAnchor: undefined };
    expect(reconcileVectorsForCanvas([vector], [], [], canvas, { width: 250, height: 200 }))
      .toEqual([{ ...vector, from: [250, 200], to: [249, 200] }]);
  });

  it('detaches or sanitizes only matching anchors while retaining absolute coordinates', () => {
    const { fromAnchor, ...detached } = arrow;
    const split = { ...arrow, toAnchor: { ...arrow.toAnchor!, elementId: 'other' } };
    const vectors = [split];
    expect(detachVectorsForDeletedBox(vectors, 'missing')).toBe(vectors);
    const expected = [{ ...detached, toAnchor: split.toAnchor }];
    expect(detachVectorsForDeletedBox(vectors, 'subject')).toEqual(expected);
    expect(sanitizeVectorAnchors(vectors, new Set(['other']))).toEqual(expected);
    expect(sanitizeVectorAnchors(vectors, new Set(['subject', 'other']))).toBe(vectors);
    expect(detachVectorsForDeletedBox([arrow], 'subject')?.[0])
      .not.toHaveProperty('toAnchor');
  });
});
