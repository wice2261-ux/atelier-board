import { MAX_SKETCH_POINTS, clampPoint, describeSpatialPosition } from './schema';
import type { BBoxXYXY, BoardLocale, BoardSketchStroke, CanvasSpec } from './schema';

type Point = BoardSketchStroke['points'][number];
type CanvasSize = Pick<CanvasSpec, 'width' | 'height'>;

function distance(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function rdp(points: Point[], epsilon: number): Point[] {
  const last = points.length - 1;
  const retained = new Uint8Array(points.length);
  retained[0] = retained[last] = 1;
  const stack: [number, number][] = [[0, last]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    const [x, y] = points[start];
    const dx = points[end][0] - x;
    const dy = points[end][1] - y;
    const lengthSquared = dx * dx + dy * dy;
    let farthest = -1;
    let maxDistanceSquared = epsilon * epsilon;
    for (let i = start + 1; i < end; i++) {
      const px = points[i][0] - x;
      const py = points[i][1] - y;
      const ratio = lengthSquared ? Math.min(1, Math.max(0, (px * dx + py * dy) / lengthSquared)) : 0;
      const offsetX = px - ratio * dx;
      const offsetY = py - ratio * dy;
      const deviationSquared = offsetX * offsetX + offsetY * offsetY;
      if (deviationSquared > maxDistanceSquared) {
        maxDistanceSquared = deviationSquared;
        farthest = i;
      }
    }
    if (farthest >= 0) {
      retained[farthest] = 1;
      stack.push([start, farthest], [farthest, end]);
    }
  }
  return points.filter((_, index) => retained[index] === 1);
}

export function simplifySketchPoints(points: Point[], epsilon = 4, maxPoints = MAX_SKETCH_POINTS): Point[] {
  const distinct: Point[] = [];
  for (const point of points) {
    if (!point.every(Number.isFinite)) continue;
    if (distinct.length === 0 || distance(distinct[distinct.length - 1], point) >= 1e-6) {
      distinct.push(point);
    }
  }
  const limit = Math.max(2, Math.min(Math.floor(Number.isNaN(maxPoints) ? MAX_SKETCH_POINTS : maxPoints), MAX_SKETCH_POINTS));
  let simplified = distinct;
  if (distinct.length > 2) {
    let tolerance = Number.isNaN(epsilon) ? 4 : Math.max(0, epsilon);
    for (let attempt = 0; attempt < 32; attempt++) {
      simplified = rdp(distinct, tolerance);
      if (simplified.length <= limit) break;
      tolerance = Math.max(1e-6, tolerance * 2);
    }
    if (simplified.length > limit) {
      const last = simplified.length - 1;
      simplified = Array.from({ length: limit }, (_, index) => simplified[Math.round(index * last / (limit - 1))]);
    }
  }
  const quantize = (point: Point): Point => point.map(value =>
    Math.abs(value) >= Number.MAX_SAFE_INTEGER ? value : Math.round(value * 10) / 10) as Point;
  const rounded = simplified.map(quantize);
  if (rounded.length < 2) return rounded;
  const first = rounded[0];
  const last = rounded[rounded.length - 1];
  const endDistance = distance(first, last);
  let farthestIndex = -1;
  let maxDistance = endDistance * 4;
  for (let i = 1; i < distinct.length - 1; i++) {
    const point = quantize(distinct[i]);
    const deviation = Math.min(distance(first, point), distance(last, point));
    if (deviation > maxDistance) {
      farthestIndex = i;
      maxDistance = deviation;
    }
  }
  if (farthestIndex >= 0) {
    const farthest = quantize(distinct[farthestIndex]);
    if (!rounded.some(point => distance(point, farthest) === 0)) {
      if (limit === 2) return [first, farthest];
      // 按原始顺序补回闭环最远点，超限时移除相邻的内部采样点。
      const laterPoints = new Set(distinct.slice(farthestIndex + 1));
      const insert = simplified.findIndex(point => laterPoints.has(point));
      rounded.splice(insert, 0, farthest);
      if (rounded.length > limit) rounded.splice(insert === 1 ? 2 : insert - 1, 1);
    }
  }
  return rounded.some(point => distance(first, point) > 0) ? rounded : [first];
}

export function prepareSketchPoints(points: Point[], { width, height }: CanvasSize): Point[] {
  return simplifySketchPoints(points.filter(point => point.every(Number.isFinite))
    .map(point => clampPoint(point, width, height)));
}

export function appendSketchSample(points: Point[], point: Point, minDistance: number): boolean {
  const gap = distance(points[points.length - 1], point);
  if (!Number.isFinite(gap) || gap === 0 || gap < minDistance) return false;
  if (points.length >= 512) {
    const last = points.length - 1;
    for (let i = 1; i < 256; i++) points[i] = points[Math.round(i * last / 255)];
    points.length = 256;
  }
  points.push(point);
  return true;
}

export function scaleSketchStroke(stroke: BoardSketchStroke, fromCanvas: CanvasSize, toCanvas: CanvasSize): BoardSketchStroke {
  const { width, height } = toCanvas;
  const scale = Math.min(width / fromCanvas.width, height / fromCanvas.height);
  return { ...stroke, points: stroke.points.map(([x, y]) => clampPoint([x * scale, y * scale], width, height)) };
}

export function sketchBounds(points: Point[]): BBoxXYXY {
  if (points.length === 0) return [0, 0, 0, 0];
  let [left, top] = points[0];
  let right = left;
  let bottom = top;
  for (const [x, y] of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return [left, top, right, bottom];
}

const POSITIONS = {
  zh: ['左上', '上方', '右上', '左侧', '中央', '右侧', '左下', '下方', '右下'],
  en: ['top-left', 'top-center', 'top-right', 'center-left', 'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right'],
};

function position([x, y]: Point, width: number, height: number, locale: BoardLocale): string {
  const col = Math.max(0, Math.min(2, Math.floor(3 * x / Math.max(1, width))));
  const row = Math.max(0, Math.min(2, Math.floor(3 * y / Math.max(1, height))));
  return POSITIONS[locale][row * 3 + col];
}

function hasClosedPath(points: Point[], diagonal: number): boolean {
  if (points.length < 3 || diagonal <= 0) return false;
  const endDistance = distance(points[0], points[points.length - 1]);
  if (endDistance > diagonal * 0.2) return false;
  let pathLength = 0;
  for (let i = 1; i < points.length; i++) pathLength += distance(points[i - 1], points[i]);
  return pathLength > 2 * endDistance;
}

export function isClosedSketchLoop(points: Point[]): boolean {
  const [left, top, right, bottom] = sketchBounds(points);
  return hasClosedPath(points, Math.hypot(right - left, bottom - top));
}

function describeCurve(points: Point[], diagonal: number): keyof typeof SHAPES {
  if (hasClosedPath(points, diagonal)) return 'loop';

  // 先滤去相对笔画尺度很小的抖动，再比较各拐点的转向。
  const path = rdp(points, diagonal * 0.01);
  let lastTurn = 0;
  for (let i = 1; i < path.length - 1; i++) {
    const [ax, ay] = [path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]];
    const [bx, by] = [path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]];
    const turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    if (Math.abs(turn) < 0.08) continue;
    const sign = Math.sign(turn);
    if (lastTurn !== 0 && sign !== lastTurn) return 's';
    lastTurn = sign;
  }
  return lastTurn ? 'arc' : 'straight';
}

const SHAPES = {
  loop: { zh: '闭环圈选', en: 'closed loop' },
  s: { zh: 'S 型双弯曲线', en: 'S-curve' },
  arc: { zh: 'C 型弧线', en: 'curved arc' },
  straight: { zh: '近似直线', en: 'near-straight path' },
};

export function describeSketchGeometry(stroke: BoardSketchStroke, width: number, height: number, locale: BoardLocale): string {
  const { points } = stroke;
  if (points.length === 0) return locale === 'zh' ? '无笔画坐标' : 'No stroke coordinates';
  const bounds = sketchBounds(points);
  const diagonal = distance([bounds[0], bounds[1]], [bounds[2], bounds[3]]);
  const shape = SHAPES[describeCurve(points, diagonal)][locale];
  const start = position(points[0], width, height, locale);
  const end = position(points[points.length - 1], width, height, locale);
  const coverage = describeSpatialPosition(bounds, width, height, locale);
  return locale === 'zh' ? `${shape}，${start} → ${end}，覆盖${coverage}`
    : `${shape}, ${start} → ${end}, spanning ${coverage}`;
}
