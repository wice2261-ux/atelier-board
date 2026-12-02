import { describe, expect, it } from 'vitest';
import { parseDocument } from '../../adapters/clipboard-file';
import { createInitialDocument, draftOrder, referenceSourceVectors, type ReferenceAsset, type ReferenceSourceVector } from '../../core/schema';
import { applyReferenceSelection, removeReferenceAsset, type ReferenceSelection, type ReferenceSelectionBox } from '../reference-placement';

const asset: ReferenceAsset = {
  id: 'ref-a', code: 'A', name: '参考素材', imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', naturalWidth: 200, naturalHeight: 100,
};
const box = (kind: ReferenceSelectionBox['kind'], cropBbox: ReferenceSelectionBox['cropBbox']): ReferenceSelectionBox => ({
  kind, cropBbox, role: 'none', label: '', caption: '保留颜色', visible: true,
});
const vectors: ReferenceSourceVector[] = [
  { kind: 'light', from: [12, 15], to: [28, 30], depthHint: 'toward-camera' },
  { kind: 'gaze', from: [166, 22], to: [180, 41] },
  { kind: 'direction', from: [70, 75], to: [95, 86] },
];
const ids = { boxes: ['box-a', 'box-b', 'box-c'], vectors: ['vector-a', 'vector-b', 'vector-c'] };
const documentWithAsset = () => ({ ...createInitialDocument(), references: [asset] });

describe('参考图批量叠入', () => {
  it.each([
    { flipX: true, flipY: false },
    { flipX: false, flipY: true },
    { flipX: true, flipY: true },
  ])('按贴片中心镜像主画布箭头 $flipX/$flipY，保留源图箭头', ({ flipX, flipY }) => {
    const selection: ReferenceSelection = {
      targetMode: 'draft', boxes: [box('subject', [0, 0, 60, 50])],
      sourceVectors: [vectors[0]], addCanvasVectors: true,
    };
    const base = applyReferenceSelection(documentWithAsset(), asset.id, selection, ids);
    const mirrored = applyReferenceSelection(documentWithAsset(), asset.id, {
      ...selection, boxes: [{ ...selection.boxes[0], flipX, flipY }],
    }, ids);
    const [layer] = mirrored.draftElements;
    const [left, top, right, bottom] = layer.bbox;
    expect(layer.reference?.flipX).toBe(flipX || undefined);
    expect(layer.reference?.flipY).toBe(flipY || undefined);
    expect(referenceSourceVectors(layer.reference!)).toEqual([vectors[0]]);
    for (const endpoint of ['from', 'to'] as const) {
      const [x, y] = base.vectors![0][endpoint];
      const [actualX, actualY] = mirrored.vectors![0][endpoint];
      expect(actualX).toBeCloseTo(flipX ? left + right - x : x);
      expect(actualY).toBeCloseTo(flipY ? top + bottom - y : y);
    }
  });


  it('在评审画布批量创建评审项，为每根源图箭头保留唯一归属', () => {
    const selection: ReferenceSelection = {
      targetMode: 'critique',
      boxes: [{ ...box('fix', [0, 0, 60, 50]), label: '左侧光线' }, { ...box('move', [140, 0, 200, 60]), visible: false }],
      sourceVectors: vectors, addCanvasVectors: true,
    };
    const doc = applyReferenceSelection(documentWithAsset(), asset.id, selection, ids);
    const [left, right] = doc.critique.items;
    expect(doc.mode).toBe('critique');
    expect(doc.draftElements).toEqual([]);
    expect(left).toMatchObject({ id: 'box-a', op: 'fix', label: '左侧光线', comment: '保留颜色', status: 'open', referenceAssetId: asset.id });
    expect(right).toMatchObject({ id: 'box-b', op: 'move', label: asset.name, reference: { visible: false, role: 'none', opacity: 1 } });
    expect(right.targetBbox).toBeDefined();
    expect(left.actualBbox[0]).not.toBe(right.actualBbox[0]);
    expect(referenceSourceVectors(left.reference!)).toEqual([vectors[0], vectors[2]]);
    expect(referenceSourceVectors(right.reference!)).toEqual([vectors[1]]);
    expect(doc.vectors?.map(vector => [vector.id, vector.kind])).toEqual(ids.vectors.map((id, index) => [id, vectors[index].kind]));
    expect(parseDocument(JSON.stringify(doc)).critique.items).toEqual(JSON.parse(JSON.stringify(doc.critique.items)));
  });

  it('构图贴片等比错位，把背景沉底且将重叠范围内的箭头归到较小的框', () => {
    const selection: ReferenceSelection = {
      targetMode: 'draft', boxes: [box('subject', [0, 0, 60, 50]), box('text', [30, 20, 160, 90]),
        { ...box('region', [0, 0, 200, 100]), role: 'background' }],
      sourceVectors: [vectors[0]], addCanvasVectors: false,
    };
    const doc = applyReferenceSelection(documentWithAsset(), asset.id, selection, ids);
    const [subject, title, background] = doc.draftElements;
    const [x1, y1, x2, y2] = subject.bbox;
    expect((x2 - x1) / (y2 - y1)).toBeCloseTo(60 / 50);
    expect((x1 + x2) / 2).toBeLessThan((title.bbox[0] + title.bbox[2]) / 2);
    for (const { bbox } of doc.draftElements) {
      expect(bbox[0]).toBeGreaterThanOrEqual(0);
      expect(bbox[1]).toBeGreaterThanOrEqual(0);
      expect(bbox[2]).toBeLessThanOrEqual(doc.canvas.width);
      expect(bbox[3]).toBeLessThanOrEqual(doc.canvas.height);
    }
    expect(title.kind).toBe('text');
    expect(draftOrder(doc)[0]).toBe(background);
    expect(referenceSourceVectors(subject.reference!)).toEqual([vectors[0]]);
    expect(referenceSourceVectors(background.reference!)).toEqual([]);
    expect(doc.vectors).toEqual([]);
  });

  it('在原位重裁评审条目，保留透明度和已解决状态', () => {
    const placed = applyReferenceSelection(documentWithAsset(), asset.id, {
      targetMode: 'critique', boxes: [box('move', [0, 0, 200, 100])], sourceVectors: vectors, addCanvasVectors: false,
    }, ids);
    const existing = placed.critique.items[0];
    existing.status = 'resolved';
    existing.reference!.opacity = 0.35;
    const edited = applyReferenceSelection(placed, asset.id, {
      targetMode: 'critique', boxes: [{ ...box('add', [50, 20, 90, 70]), label: '新标签' }],
      sourceVectors: [], addCanvasVectors: false,
    }, ids, { targetMode: 'critique', itemId: existing.id });
    expect(edited.critique.items).toHaveLength(1);
    expect(edited.critique.items[0]).toMatchObject({
      id: existing.id, op: 'add', actualBbox: existing.actualBbox, status: 'resolved', label: '新标签',
      reference: { cropBbox: [50, 20, 90, 70], opacity: 0.35 },
    });
    expect(edited.critique.items[0].targetBbox).toBeUndefined();
    expect(referenceSourceVectors(edited.critique.items[0].reference!)).toEqual([]);
  });

  it.each(['draft', 'critique'] as const)('重裁旋转的 %s 贴片时同步旋转新箭头', targetMode => {
    const selection: ReferenceSelection = {
      targetMode, boxes: [box(targetMode === 'draft' ? 'subject' : 'fix', [0, 0, 200, 100])],
      sourceVectors: [{ kind: 'direction', from: [0, 50], to: [200, 50] }], addCanvasVectors: false,
    };
    const placed = applyReferenceSelection(documentWithAsset(), asset.id, selection, ids);
    const bbox: ReferenceSelectionBox['cropBbox'] = [100, 100, 200, 200];
    if (targetMode === 'draft') Object.assign(placed.draftElements[0], { bbox, rotation: 90 });
    else Object.assign(placed.critique.items[0], { actualBbox: bbox, actualRotation: 90 });
    const edited = applyReferenceSelection(placed, asset.id, { ...selection, addCanvasVectors: true }, ids,
      targetMode === 'draft' ? { targetMode, layerId: ids.boxes[0] } : { targetMode, itemId: ids.boxes[0] });
    expect(edited.vectors?.[0]).toMatchObject({ from: [150, 100], to: [150, 200] });
  });

  it('旧评审框超出当前画幅时仍生成合法的主画布箭头', () => {
    const doc = documentWithAsset();
    doc.canvas = { width: 50, height: 50, gridMultiple: 16 };
    const actualBbox: ReferenceSelectionBox['cropBbox'] = [500, 500, 600, 600];
    doc.critique.items.push({
      id: 'review-a', op: 'fix', actualBbox, status: 'open', label: '评审', comment: '', referenceAssetId: asset.id,
    });
    const edited = applyReferenceSelection(doc, asset.id, {
      targetMode: 'critique', boxes: [box('fix', [0, 0, 60, 50])], sourceVectors: [vectors[0]], addCanvasVectors: true,
    }, ids, { targetMode: 'critique', itemId: 'review-a' });
    expect(edited.critique.items[0].actualBbox).toEqual(actualBbox);
    expect(edited.vectors?.[0]).toMatchObject({ from: [3, 7.5], to: [7, 15] });
    expect(() => parseDocument(JSON.stringify(edited))).not.toThrow();
  });

  it('可从整图关联创建评审贴片，删除素材后保留评审框和修改意见', () => {
    const doc = documentWithAsset();
    doc.critique.items.push({
      id: 'review-a', op: 'fix', actualBbox: [1, 2, 41, 42], status: 'open', label: '评审', comment: '原修改意见', referenceAssetId: asset.id,
    });
    const selection: ReferenceSelection = {
      targetMode: 'critique', boxes: [{ ...box('fix', [0, 0, 200, 100]), caption: '新修改意见' }], sourceVectors: [], addCanvasVectors: false,
    };
    const edited = applyReferenceSelection(doc, asset.id, selection, ids, { targetMode: 'critique', itemId: 'review-a' });
    expect(edited.critique.items[0].reference?.assetId).toBe(asset.id);
    const draft = applyReferenceSelection(edited, asset.id, {
      ...selection, targetMode: 'draft', boxes: [box('subject', [0, 0, 200, 100])],
    }, ids);
    const removed = removeReferenceAsset(draft, asset.id);
    expect(removed).toMatchObject({ references: [], draftElements: [], critique: { items: [{
      id: 'review-a', actualBbox: [1, 2, 41, 42], comment: '新修改意见', reference: undefined, referenceAssetId: undefined,
    }] } });
  });
});