import { clampPoint, draftOrder, normalizeBBox, scalePoint, resolveBoardLocale, vectorKindLabel, VECTOR_KIND_LABELS, type AtelierBoardDocument, type BoardLocale, type BBoxXYXY, type BoardMode,
  type BoardVector, type CritiqueItem, type DraftElement, type ReferenceAsset, type ReferenceClipBinding,
  type ReferenceSourceVector } from '../core/schema';
import { rotateAroundBoxCenter } from '../core/vector-anchors';
import { initialTarget, moveBBox, vectorBadgeAnchor, type Point } from './geometry';

export type ReferenceSelectionBox = Pick<ReferenceClipBinding, 'cropBbox' | 'role' | 'visible' | 'flipX' | 'flipY'> & {
  kind: DraftElement['kind'] | Exclude<CritiqueItem['op'], 'remove'>;
  label: string;
  caption: string;
};

export type ReferenceSelection = {
  targetMode: BoardMode;
  boxes: ReferenceSelectionBox[];
  sourceVectors: ReferenceSourceVector[];
  addCanvasVectors: boolean;
};

export type ReferenceEditTarget = { targetMode: 'draft'; layerId: string } | { targetMode: 'critique'; itemId: string };

function wholeImage({ naturalWidth, naturalHeight }: ReferenceAsset): BBoxXYXY {
  return [0, 0, naturalWidth, naturalHeight];
}

function referencePlacements(canvas: AtelierBoardDocument['canvas'], asset: ReferenceAsset, { targetMode, boxes }: ReferenceSelection) {
  const { width, height } = canvas;
  const full = wholeImage(asset);
  const whole = boxes.map(({ cropBbox }) => cropBbox.every((value, index) => value === full[index]));
  const staggered = targetMode === 'draft' ? whole.map(value => !value) : boxes.map(() => true);
  const count = staggered.filter(Boolean).length;
  const step = Math.min(32, Math.min(width, height) * 0.14 / Math.max(1, count - 1));
  let rank = 0;
  return boxes.map(({ cropBbox, role }, index): BBoxXYXY => {
    if (targetMode === 'draft' && role === 'background' && (whole[index] || boxes.length === 1)) {
      return [0, 0, width, height];
    }
    const [left, top, right, bottom] = cropBbox;
    const cropWidth = right - left;
    const cropHeight = bottom - top;
    const scale = Math.min(width * 0.85 / cropWidth, height * 0.5 / cropHeight);
    const halfWidth = cropWidth * scale / 2;
    const halfHeight = cropHeight * scale / 2;
    const offset = staggered[index] ? (rank++ - (count - 1) / 2) * step : 0;
    return [width / 2 - halfWidth + offset, height / 2 - halfHeight + offset,
      width / 2 + halfWidth + offset, height / 2 + halfHeight + offset];
  });
}

function closestCrop([x, y]: Point, boxes: ReferenceSelectionBox[]) {
  let closest = 0;
  let distance = Infinity;
  let area = Infinity;
  boxes.forEach(({ cropBbox: [left, top, right, bottom] }, index) => {
    const candidateDistance = Math.hypot(Math.max(left - x, x - right, 0), Math.max(top - y, y - bottom, 0));
    const candidateArea = (right - left) * (bottom - top);
    if (candidateDistance < distance || (candidateDistance === distance && candidateArea < area)) {
      closest = index;
      distance = candidateDistance;
      area = candidateArea;
    }
  });
  return closest;
}

function referenceCanvasVector(
  source: ReferenceSourceVector, asset: ReferenceAsset, { cropBbox, flipX, flipY }: ReferenceSelectionBox, bbox: BBoxXYXY,
  { width, height }: AtelierBoardDocument['canvas'], id: string, locale: BoardLocale, rotation?: number,
): BoardVector {
  const [x, y, right, bottom] = normalizeBBox(bbox);
  function map(point: Point, sourceBbox: BBoxXYXY): Point {
    const [left, top, sourceRight, sourceBottom] = sourceBbox;
    const mapped: Point = [
      x + (flipX ? sourceRight - point[0] : point[0] - left) * (right - x) / (sourceRight - left),
      y + (flipY ? sourceBottom - point[1] : point[1] - top) * (bottom - y) / (sourceBottom - top),
    ];
    return clampPoint(rotateAroundBoxCenter(mapped, [x, y, right, bottom], rotation), width, height);
  }
  let from = map(source.from, cropBbox);
  let to = map(source.to, cropBbox);
  const collapsed = () => from[0] === to[0] && from[1] === to[1];
  // 两端压到同一点时，先将整张源图映射到贴片，再用整张画布承接越界旧框的箭头。
  if (collapsed()) {
    const full = wholeImage(asset);
    from = map(source.from, full);
    to = map(source.to, full);
  }
  if (collapsed()) {
    const sourceSize = { width: asset.naturalWidth, height: asset.naturalHeight };
    const canvasSize = { width, height };
    const reflect = ([px, py]: Point): Point => [flipX ? sourceSize.width - px : px, flipY ? sourceSize.height - py : py];
    from = scalePoint(reflect(source.from), sourceSize, canvasSize);
    to = scalePoint(reflect(source.to), sourceSize, canvasSize);
  }
  return { ...source, id, label: `Ref ${asset.code} · ${locale === 'en' ? vectorKindLabel(source.kind, locale) : VECTOR_KIND_LABELS[source.kind]}`, comment: '', from, to };
}

export function applyReferenceSelection(
  doc: AtelierBoardDocument, assetId: string, selection: ReferenceSelection, ids: { boxes: string[]; vectors: string[] },
  editing?: ReferenceEditTarget,
): AtelierBoardDocument {
  const asset = doc.references?.find(entry => entry.id === assetId);
  const { targetMode, boxes, sourceVectors, addCanvasVectors } = selection;
  if (!asset || boxes.length === 0 || (editing && (editing.targetMode !== targetMode || boxes.length !== 1))) return doc;

  const layer = editing?.targetMode === 'draft' ? doc.draftElements.find(entry => entry.id === editing.layerId) : undefined;
  const item = editing?.targetMode === 'critique' ? doc.critique.items.find(entry => entry.id === editing.itemId) : undefined;
  if (editing?.targetMode === 'draft' && layer?.reference?.assetId !== assetId) return doc;
  if (editing?.targetMode === 'critique' && (item?.reference?.assetId ?? item?.referenceAssetId) !== assetId) return doc;

  const bboxes = layer ? [layer.bbox] : item ? [item.actualBbox] : referencePlacements(doc.canvas, asset, selection);
  const rotation = layer?.rotation ?? item?.actualRotation;
  const buckets: ReferenceSourceVector[][] = boxes.map(() => []);
  const placedVectors: BoardVector[] = [];
  sourceVectors.forEach((source, index) => {
    const [x, y] = vectorBadgeAnchor(source);
    const owner = closestCrop([x, y], boxes);
    buckets[owner].push(source);
    if (addCanvasVectors) {
      placedVectors.push(referenceCanvasVector(source, asset, boxes[owner], bboxes[owner], doc.canvas, ids.vectors[index],
        resolveBoardLocale(doc.locale), rotation));
    }
  });
  const next: AtelierBoardDocument = {
    ...doc, mode: targetMode,
    vectors: placedVectors.length > 0 ? [...(doc.vectors ?? []), ...placedVectors] : doc.vectors,
  };
  const placements = boxes.map(({ kind, label, caption, cropBbox, role, visible, flipX, flipY }, index) => {
    const arrows = buckets[index];
    const reference: ReferenceClipBinding = {
      assetId, cropBbox, role, visible, flipX: flipX || undefined, flipY: flipY || undefined,
      opacity: (layer?.reference ?? item?.reference)?.opacity ?? 1,
      sourceVector: arrows.length === 1 ? arrows[0] : undefined,
      sourceVectors: arrows.length > 1 ? arrows : undefined,
    };
    return { kind, label: label.trim() || asset.name, caption, bbox: bboxes[index], id: ids.boxes[index], reference };
  });

  if (targetMode === 'draft') {
    const ordered = draftOrder(doc);
    const numBackgrounds = placements.filter(placement => placement.reference.role === 'background').length;
    let back = (ordered[0]?.zIndex ?? 1) - numBackgrounds;
    let front = (ordered.at(-1)?.zIndex ?? 0) + 1;
    const elements = placements.map(({ kind, label, caption, bbox, id, reference }): DraftElement => ({
      id, bbox, locked: false,
      zIndex: reference.role === 'background' ? back++ : front++,
      ...layer, kind: kind as DraftElement['kind'], label, caption, reference,
    }));
    return { ...next, draftElements: layer
      ? doc.draftElements.map(entry => entry.id === layer.id ? elements[0] : entry)
      : [...doc.draftElements, ...elements] };
  }
  const { width, height } = doc.canvas;
  const items = placements.map(({ kind, label, caption, bbox, id, reference }): CritiqueItem => ({
    id, status: 'open', actualBbox: bbox, ...item, op: item?.op === 'remove' ? 'remove' : kind as CritiqueItem['op'],
    label, comment: caption, reference, referenceAssetId: assetId,
    targetBbox: kind === 'move' && item?.op !== 'remove' ? item?.targetBbox ?? moveBBox(initialTarget(bbox), 0, 0, width, height) : undefined,
  }));
  return { ...next, critique: { ...doc.critique, items: item
    ? doc.critique.items.map(entry => entry.id === item.id ? items[0] : entry)
    : [...doc.critique.items, ...items] } };
}

export function removeReferenceAsset(doc: AtelierBoardDocument, assetId: string): AtelierBoardDocument {
  return {
    ...doc,
    references: doc.references?.filter(asset => asset.id !== assetId),
    draftElements: doc.draftElements.filter(layer => layer.reference?.assetId !== assetId),
    critique: { ...doc.critique, items: doc.critique.items.map(item =>
      item.reference?.assetId === assetId || item.referenceAssetId === assetId
        ? { ...item, reference: undefined, referenceAssetId: undefined } : item) },
  };
}