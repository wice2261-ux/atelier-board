import { clampBBox, clampPoint, normalizeBBox, normalizeRotation, type BBoxXYXY, type BoardVector, type VectorKind } from '../core/schema';

export const draftKinds = { subject: '主体', text: '文字块', region: '区域', foreground: '前景遮挡' } as const;
export const critiqueOps = { fix: '修正', move: '位移 / 缩放', lock: '保持', add: '新增', remove: '移除' } as const;
export const colors = {
  subject: '#a5b4fc', text: '#e9a8f9', region: '#65dcca', foreground: '#fbbf91',
  fix: '#ff727e', move: '#fbbf48', lock: '#64df9a', add: '#71bbff', remove: '#c084fc',
};
export const vectorKinds = { light: '主光', gaze: '视线', direction: '指向' } as const satisfies Record<VectorKind, string>;
export const vectorColors = { light: '#fde047', gaze: '#38bdf8', direction: '#fb923c' } as const satisfies Record<VectorKind, string>;
export const handleOffsets = [
  [0, 0], [0.5, 0], [1, 0], [1, 0.5],
  [1, 1], [0.5, 1], [0, 1], [0, 0.5],
];
export const handleCursors = ['nwse', 'ns', 'nesw', 'ew', 'nwse', 'ns', 'nesw', 'ew'];

export function resizeBox(box: BBoxXYXY, handle: number, dx: number, dy: number, width: number, height: number, align = Math.round): BBoxXYXY {
  const next = normalizeBBox(box);
  const [hx, hy] = handleOffsets[handle];
  if (hx !== 0.5 && dx !== 0) {
    const index = hx === 0 ? 0 : 2;
    next[index] = align(next[index] + dx);
  }
  if (hy !== 0.5 && dy !== 0) {
    const index = hy === 0 ? 1 : 3;
    next[index] = align(next[index] + dy);
  }
  return clampBBox(next, width, height);
}

export const GRID = 16;
export type Tool = 'select' | keyof typeof draftKinds | keyof typeof critiqueOps | VectorKind;
export type Point = [number, number];
export type VectorEndpoints = Pick<BoardVector, 'from' | 'to'>;
type Rectangle = ReturnType<typeof boxRect>;

export function isVectorTool(tool: Tool): tool is VectorKind {
  return Object.hasOwn(vectorKinds, tool);
}

export function moveBBox(box: BBoxXYXY, dx: number, dy: number, width: number, height: number): BBoxXYXY {
  const [left, top, right, bottom] = normalizeBBox(box);
  const boxWidth = Math.min(right - left, width);
  const boxHeight = Math.min(bottom - top, height);
  const x = Math.max(0, Math.min(left + dx, width - boxWidth));
  const y = Math.max(0, Math.min(top + dy, height - boxHeight));
  return [x, y, x + boxWidth, y + boxHeight];
}

export function fitEditedBBox(box: BBoxXYXY, width: number, height: number): BBoxXYXY | undefined {
  const fitted = clampBBox(box, width, height);
  if (fitted[2] > fitted[0] && fitted[3] > fitted[1]) return fitted;
}

export function boxCenter(box: BBoxXYXY): Point {
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
}

export function rotatePoint(point: Point, center: Point, degrees: number): Point {
  const radians = normalizeRotation(degrees) * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const x = point[0] - center[0];
  const y = point[1] - center[1];
  return [center[0] + x * cos - y * sin, center[1] + x * sin + y * cos];
}

function recenterBBox(box: BBoxXYXY, oldCenter: Point, [x, y]: Point): BBoxXYXY {
  const halfWidth = (box[2] - box[0]) / 2;
  const halfHeight = (box[3] - box[1]) / 2;
  return [
    x === oldCenter[0] ? box[0] : x - halfWidth,
    y === oldCenter[1] ? box[1] : y - halfHeight,
    x === oldCenter[0] ? box[2] : x + halfWidth,
    y === oldCenter[1] ? box[3] : y + halfHeight,
  ];
}

export function moveFreeBBox(box: BBoxXYXY, dx: number, dy: number, width: number, height: number): BBoxXYXY {
  const center = boxCenter(box);
  const newCenter = clampPoint([center[0] + dx, center[1] + dy], width, height);
  return recenterBBox(box, center, newCenter);
}

export function resizeRotatedBox(box: BBoxXYXY, rotation: number, handle: number, dx: number, dy: number,
  width: number, height: number, align = (value: number) => value): BBoxXYXY {
  const local = normalizeBBox(box);
  const center = boxCenter(local);
  const [hx, hy] = handleOffsets[handle];
  const [ldx, ldy] = rotatePoint([dx, dy], [0, 0], -rotation);
  const minSize = 1;
  const adjusted = (value: number, delta: number) => Math.abs(delta) > 1e-9 ? align(value + delta) : value;
  if (hx === 0) local[0] = Math.min(local[2] - minSize, adjusted(local[0], ldx));
  if (hx === 1) local[2] = Math.max(local[0] + minSize, adjusted(local[2], ldx));
  if (hy === 0) local[1] = Math.min(local[3] - minSize, adjusted(local[1], ldy));
  if (hy === 1) local[3] = Math.max(local[1] + minSize, adjusted(local[3], ldy));
  if (hx === 0.5 && local[2] - local[0] < minSize) {
    local[0] = center[0] - minSize / 2;
    local[2] = center[0] + minSize / 2;
  }
  if (hy === 0.5 && local[3] - local[1] < minSize) {
    local[1] = center[1] - minSize / 2;
    local[3] = center[1] + minSize / 2;
  }

  // Rotate the new center around the old center so the local anchor stays fixed in world space.
  const localCenter = boxCenter(local);
  const worldCenter = clampPoint(rotatePoint(localCenter, center, rotation), width, height);
  return recenterBBox(local, localCenter, worldCenter);
}

export function computeDragRotation(center: Point, startPoint: Point, currentPoint: Point, initialRotation: number, snap15: boolean): number {
  const angle = ([x, y]: Point) => Math.atan2(y - center[1], x - center[0]);
  const step = snap15 ? 15 : 1;
  const degrees = initialRotation + (angle(currentPoint) - angle(startPoint)) * 180 / Math.PI;
  return normalizeRotation(Math.round(degrees / step) * step);
}

export function fitCanvasBBox(box: BBoxXYXY, width: number, height: number): BBoxXYXY | undefined {
  if (!box.every(Number.isFinite) || box[2] <= box[0] || box[3] <= box[1]) return;
  const [x, y] = boxCenter(box);
  if (x >= 0 && x <= width && y >= 0 && y <= height) return box;
}

export function initialTarget(box: BBoxXYXY): BBoxXYXY {
  const offset = Math.max(32, Math.round(Math.min(Math.abs(box[2] - box[0]), Math.abs(box[3] - box[1])) / 3));
  return [box[0] + offset, box[1] + offset, box[2] + offset, box[3] + offset];
}

export function boxRect(box: BBoxXYXY) {
  const [x, y, right, bottom] = normalizeBBox(box);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

/** 优先在框外错开徽章，空间不足时再向框内寻找空位。 */
export function placeBadge(box: BBoxXYXY, width: number, height: number, used: Rectangle[], bounds: { width: number; height: number }, gap = 4): Rectangle {
  const [left, top, , bottom] = normalizeBBox(box);
  width = Math.min(width, bounds.width);
  height = Math.min(height, bounds.height);
  const maxX = bounds.width - width;
  const maxY = bounds.height - height;
  const clampX = (x: number) => Math.max(0, Math.min(x, maxX));
  const x = clampX(left);
  const above = top - gap - height;
  const overlapsRow = (rect: Rectangle, y: number) => rect.y < y + height && rect.y + rect.height > y;
  const collides = (x: number, y: number) => used.some(rect =>
    overlapsRow(rect, y) && rect.x < x + width && rect.x + rect.width > x);
  const place = (x: number, y: number) => {
    const rect = { x, y, width, height };
    used.push(rect);
    return rect;
  };
  const stacked = used.filter(rect => overlapsRow(rect, above) && rect.x < x + width && rect.x + rect.width > x)
    .map(rect => rect.y - height - gap).sort((a, b) => b - a);
  for (const y of [above, ...stacked, bottom + gap, top + gap, bottom - gap - height]) {
    if (y < 0 || y > maxY) continue;
    if (!collides(x, y)) return place(x, y);
    const candidates = used.filter(rect => overlapsRow(rect, y))
      .flatMap(rect => [clampX(rect.x + rect.width + gap), clampX(rect.x - width - gap)]);
    const freeX = candidates.find(candidate => !collides(candidate, y));
    if (freeX !== undefined) return place(freeX, y);
  }

  // 沿徽章和画布边缘搜索，必要时选择总重叠面积最小的位置。
  const edgeXs = new Set([x, 0, maxX, ...used.flatMap(rect => [
    clampX(rect.x - width), clampX(rect.x), clampX(rect.x + rect.width - width), clampX(rect.x + rect.width),
  ])]);
  const clampY = (y: number) => Math.max(0, Math.min(y, maxY));
  const edgeYs = new Set([clampY(above), 0, maxY, ...used.flatMap(rect => [
    clampY(rect.y - height), clampY(rect.y), clampY(rect.y + rect.height - height), clampY(rect.y + rect.height),
  ])]);
  let best = { x, y: clampY(above), area: Infinity };
  for (const y of edgeYs) {
    for (const candidate of edgeXs) {
      const area = used.reduce((total, rect) => total
        + Math.max(0, Math.min(candidate + width, rect.x + rect.width) - Math.max(candidate, rect.x))
        * Math.max(0, Math.min(y + height, rect.y + rect.height) - Math.max(y, rect.y)), 0);
      if (area === 0) return place(candidate, y);
      if (area < best.area) best = { x: candidate, y, area };
    }
  }
  return place(best.x, best.y);
}

export function badgeMetrics(number: string, label: string, unit: number, bounds: { width: number; height: number }) {
  const numberWidth = number.length * 8 + 12;
  const labelWidth = label ? Math.min(214, [...label].reduce((sum, char) => sum + (/[\u3000-\uffff]/.test(char) ? 12 : 7.5), 14)) : 0;
  const scale = Math.min(unit, bounds.width / (numberWidth + labelWidth), bounds.height / 22);
  return { numberWidth, labelWidth, scale };
}

export function moveArrow(source: BBoxXYXY, target: BBoxXYXY) {
  const start = boxCenter(source);
  const end = boxCenter(target);
  const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
  return { start, end, angle };
}


export function moveVector(vector: VectorEndpoints, dx: number, dy: number, width: number, height: number): VectorEndpoints {
  const [fromX, fromY] = clampPoint(vector.from, width, height);
  const [toX, toY] = clampPoint(vector.to, width, height);
  const x = Math.max(-Math.min(fromX, toX), Math.min(width - Math.max(fromX, toX), dx));
  const y = Math.max(-Math.min(fromY, toY), Math.min(height - Math.max(fromY, toY), dy));
  return { from: [fromX + x, fromY + y], to: [toX + x, toY + y] };
}

export function vectorBadgeAnchor({ from, to }: VectorEndpoints): BBoxXYXY {
  const x = (from[0] + to[0]) / 2;
  const y = (from[1] + to[1]) / 2;
  return [x, y, x, y];
}

export function vectorAppearance(vector: VectorEndpoints & Pick<BoardVector, 'kind' | 'depthHint'>, unit: number) {
  const { from, to, kind, depthHint } = vector;
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const distance = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);
  const gaze = kind === 'gaze';
  const light = kind === 'light';
  const toward = depthHint === 'toward-camera';
  const away = depthHint === 'away-from-camera';
  const headLength = Math.min(distance * 0.5, (gaze ? 11 : 15) * unit * (away ? 0.62 : 1));
  const wings = [-0.52, 0.52].map((offset): Point => [
    to[0] - headLength * Math.cos(angle + offset),
    to[1] - headLength * Math.sin(angle + offset),
  ]);
  const shaftEnd: Point = gaze ? to : [(wings[0][0] + wings[1][0]) / 2, (wings[0][1] + wings[1][1]) / 2];
  return {
    color: vectorColors[kind],
    shaftWidth: (gaze ? 1.8 : light ? 2.8 : 4.2) * unit,
    shaftEnd,
    dash: gaze ? [6 * unit, 5 * unit] : [],
    head: [wings[0], to, wings[1]],
    openHead: gaze,
    glowWidth: light ? 9 * unit : 0,
    sourceDotRadius: light ? 3.5 * unit : 0,
    sourceRingRadius: away ? 7 * unit : 0,
    tipRingRadii: toward ? [7 * unit, 11 * unit] : [],
  };
}

export function critiqueOpShortLabel(op: keyof typeof critiqueOps): string {
  return op === 'remove' ? 'DEL' : op.toUpperCase();
}

export function boardBoxTools(draft: boolean) {
  return Object.keys(draft ? draftKinds : critiqueOps) as (keyof typeof draftKinds | keyof typeof critiqueOps)[];
}

export function boardTools(draft: boolean) {
  return [...boardBoxTools(draft), ...Object.keys(vectorKinds) as VectorKind[]];
}
