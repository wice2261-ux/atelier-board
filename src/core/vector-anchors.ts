import { clampPoint, normalizeRotation, scalePoint } from './schema';
import type { BBoxXYXY, BoardVector, CanvasSpec, CritiqueItem, DraftElement, VectorAnchor } from './schema';

type Point = BoardVector['from'];
type CanvasSize = Pick<CanvasSpec, 'width' | 'height'>;

export function rotateAroundBoxCenter([x, y]: Point, [x1, y1, x2, y2]: BBoxXYXY, rotation?: number): Point {
  const angle = normalizeRotation(rotation) * Math.PI / 180;
  if (angle === 0) return [x, y];
  const cx = x1 + (x2 - x1) / 2;
  const cy = y1 + (y2 - y1) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
}

function round(value: number, scale: number): number {
  const rounded = Math.round(value * scale) / scale;
  return rounded === 0 ? 0 : rounded;
}

export function resolveAnchoredPoint(
  box: BBoxXYXY, rotation: number | undefined, anchor: Pick<VectorAnchor, 'relX' | 'relY'>,
): Point {
  const [x1, y1, x2, y2] = box;
  const point: Point = [x1 + anchor.relX * (x2 - x1), y1 + anchor.relY * (y2 - y1)];
  const [x, y] = rotateAroundBoxCenter(point, box, rotation);
  return [round(x, 10), round(y, 10)];
}

function relativePosition(value: number, min: number, max: number): number {
  if (min === max) return 0.5;
  return round(Math.max(0, Math.min(1, (value - min) / (max - min))), 10000);
}

export function computeVectorAnchor(
  point: Point, box: BBoxXYXY, rotation: number | undefined, elementId: string, marginPx = 0,
): VectorAnchor | undefined {
  const [x1, y1, x2, y2] = box;
  const [x, y] = rotateAroundBoxCenter(point, box, -normalizeRotation(rotation));
  // 仅容忍旋转计算造成的浮点误差，像素级误差由 marginPx 控制。
  const tolerance = Number.EPSILON * 8 * Math.max(1, Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2));
  const margin = marginPx + tolerance;
  if (x < x1 - margin || x > x2 + margin || y < y1 - margin || y > y2 + margin) return undefined;
  return { elementId, relX: relativePosition(x, x1, x2), relY: relativePosition(y, y1, y2) };
}

function samePoint(a: Point, b: Point): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function updateEndpoints(vector: BoardVector, from: Point, to: Point, { width, height }: CanvasSize, moveFrom: boolean): BoardVector {
  if (samePoint(from, to)) {
    const dx = vector.to[0] - vector.from[0];
    const dy = vector.to[1] - vector.from[1];
    const length = Math.hypot(dx, dy);
    const center = clampPoint(from, width, height);
    const sign = moveFrom ? -1 : 1;
    const x = length > 0 ? sign * dx / length : 1;
    const y = length > 0 ? sign * dy / length : 0;
    const candidates: Point[] = [[x, y], [1, 0], [-1, 0], [0, 1], [0, -1]];
    const available = (position: number, limit: number, direction: number) =>
      direction === 0 ? Infinity : (direction > 0 ? limit - position : position) / Math.abs(direction);
    const displaced = candidates.map(([x, y]) => {
      const step = Math.min(1, available(center[0], width, x), available(center[1], height, y));
      return clampPoint([center[0] + x * step, center[1] + y * step], width, height);
    }).find(point => point.every(Number.isFinite) && !samePoint(center, point));
    if (!displaced) return vector;
    from = moveFrom ? displaced : center;
    to = moveFrom ? center : displaced;
  }
  if (samePoint(from, vector.from) && samePoint(to, vector.to)) return vector;
  return { ...vector, from, to };
}

export function reconcileVectorsForCanvas(
  vectors: BoardVector[] | undefined, draftElements: DraftElement[], critiqueItems: CritiqueItem[],
  fromCanvas: CanvasSize, toCanvas: CanvasSize,
): BoardVector[] | undefined {
  if (!vectors?.length) return vectors;
  const boxes = new Map<string, { box: BBoxXYXY; rotation?: number }>();
  for (const { id, bbox, rotation } of draftElements) boxes.set(id, { box: bbox, rotation });
  for (const { id, actualBbox, actualRotation } of critiqueItems) boxes.set(id, { box: actualBbox, rotation: actualRotation });
  const validVectors = removeAnchors(vectors, id => !boxes.has(id))!;
  const resized = fromCanvas.width !== toCanvas.width || fromCanvas.height !== toCanvas.height;
  const resolve = (point: Point, anchor: VectorAnchor | undefined) => {
    if (!anchor) return resized ? scalePoint(point, fromCanvas, toCanvas) : clampPoint(point, toCanvas.width, toCanvas.height);
    const { box, rotation } = boxes.get(anchor.elementId)!;
    return clampPoint(resolveAnchoredPoint(box, rotation, anchor), toCanvas.width, toCanvas.height);
  };
  return validVectors.map(vector => updateEndpoints(vector, resolve(vector.from, vector.fromAnchor),
    resolve(vector.to, vector.toAnchor), toCanvas, !vector.fromAnchor && !!vector.toAnchor));
}

export function syncVectorsForMovedBox(
  vectors: BoardVector[] | undefined, elementId: string, nextBox: BBoxXYXY, nextRotation: number | undefined,
  canvas: Pick<CanvasSpec, 'width' | 'height'>,
): BoardVector[] | undefined {
  if (!vectors) return undefined;
  const { width, height } = canvas;
  let changed = false;
  const updated = vectors.map(vector => {
    const movedFrom = vector.fromAnchor?.elementId === elementId;
    const movedTo = vector.toAnchor?.elementId === elementId;
    if (!movedFrom && !movedTo) return vector;
    const from = movedFrom && vector.fromAnchor
      ? clampPoint(resolveAnchoredPoint(nextBox, nextRotation, vector.fromAnchor), width, height) : vector.from;
    const to = movedTo && vector.toAnchor
      ? clampPoint(resolveAnchoredPoint(nextBox, nextRotation, vector.toAnchor), width, height) : vector.to;
    const next = updateEndpoints(vector, from, to, canvas, movedTo && !movedFrom);
    changed ||= next !== vector;
    return next;
  });
  return changed ? updated : vectors;
}

function removeAnchors(
  vectors: BoardVector[] | undefined, shouldRemove: (elementId: string) => boolean,
): BoardVector[] | undefined {
  if (!vectors) return undefined;
  let changed = false;
  const updated = vectors.map(vector => {
    const removeFrom = vector.fromAnchor && shouldRemove(vector.fromAnchor.elementId);
    const removeTo = vector.toAnchor && shouldRemove(vector.toAnchor.elementId);
    if (!removeFrom && !removeTo) return vector;
    const copy = { ...vector };
    if (removeFrom) delete copy.fromAnchor;
    if (removeTo) delete copy.toAnchor;
    changed = true;
    return copy;
  });
  return changed ? updated : vectors;
}

export function detachVectorsForDeletedBox(vectors: BoardVector[] | undefined, elementId: string): BoardVector[] | undefined {
  return removeAnchors(vectors, id => id === elementId);
}

export function sanitizeVectorAnchors(vectors: BoardVector[] | undefined, validIds: Set<string>): BoardVector[] | undefined {
  return removeAnchors(vectors, id => !validIds.has(id));
}
