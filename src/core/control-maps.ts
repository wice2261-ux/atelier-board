import { draftOrder, openItems, type AtelierBoardDocument, type BBoxXYXY, type BoardSketchStroke } from './schema';
import { isClosedSketchLoop } from './sketch';

export { isClosedSketchLoop } from './sketch';

export type SketchControlBackground = 'black' | 'white';

export interface CleanSketchOptions {
  background?: SketchControlBackground;
  includeFlow?: boolean;
  strokeWidth?: number;
  maxPixels?: number;
}

export type MaskScope = 'all' | 'selected';

export interface CleanMaskOptions {
  scope?: MaskScope;
  selectedId?: string;
  invert?: boolean;
  featherPx?: number;
  includeClosedContours?: boolean;
  maxPixels?: number;
}

export interface MaskRectShape {
  id: string;
  bbox: BBoxXYXY;
  rotation?: number;
}

export interface CollectedMaskGeometry {
  rects: MaskRectShape[];
  closedLoops: Array<{ id: string; points: [number, number][] }>;
  totalCount: number;
}

export function collectSketchStrokes(
  doc: AtelierBoardDocument,
  options?: Pick<CleanSketchOptions, 'includeFlow'>,
): BoardSketchStroke[] {
  return (doc.sketches ?? []).filter(stroke => stroke.points.length >= 2
    && (options?.includeFlow !== false || stroke.kind === 'contour'));
}

export function hasFillableContourArea(points: [number, number][]): boolean {
  if (points.length < 3) return false;
  const [x, y] = points[0];
  let dx = 0, dy = 0, length = 0;
  for (const [px, py] of points) {
    const distance = Math.hypot(px - x, py - y);
    if (distance > length) {
      dx = px - x;
      dy = py - y;
      length = distance;
    }
  }
  return length > 1e-6 && points.some(([px, py]) => Math.abs(dx * (py - y) - dy * (px - x)) / length > 0.5);
}

export function collectMaskGeometry(
  doc: AtelierBoardDocument,
  options: Pick<CleanMaskOptions, 'scope' | 'selectedId' | 'includeClosedContours'> = {},
): CollectedMaskGeometry {
  const rects: MaskRectShape[] = [];
  const { scope, selectedId, includeClosedContours } = options;
  if (doc.mode === 'critique') {
    for (const item of openItems(doc)) {
      if (scope === 'selected' ? item.id !== selectedId : item.op === 'lock') continue;
      rects.push({ id: item.id, bbox: item.actualBbox, rotation: item.actualRotation });
      if (item.op === 'move' && item.targetBbox) {
        rects.push({ id: `${item.id}:target`, bbox: item.targetBbox, rotation: item.targetRotation });
      }
    }
  } else {
    const visible = draftOrder(doc).filter(element => element.reference?.visible !== false);
    const unlocked = visible.filter(element => !element.locked);
    const layers = scope === 'selected' ? visible.filter(element => element.id === selectedId)
      : unlocked.length ? unlocked : visible;
    for (const { id, bbox, rotation } of layers) rects.push({ id, bbox, rotation });
  }
  const closedLoops = includeClosedContours
    ? collectSketchStrokes(doc, { includeFlow: false })
      .filter(stroke => isClosedSketchLoop(stroke.points) && hasFillableContourArea(stroke.points))
      .map(({ id, points }) => ({ id, points }))
    : [];
  return { rects, closedLoops, totalCount: rects.length + closedLoops.length };
}

export function hasCleanSketchContent(doc: AtelierBoardDocument, options?: Pick<CleanSketchOptions, 'includeFlow'>): boolean {
  return collectSketchStrokes(doc, options).length > 0;
}

export function hasCleanMaskContent(
  doc: AtelierBoardDocument,
  options?: Pick<CleanMaskOptions, 'scope' | 'selectedId' | 'includeClosedContours'>,
): boolean {
  return collectMaskGeometry(doc, options).totalCount > 0;
}

export function sketchControlRenderSignature(doc: AtelierBoardDocument, options?: Pick<CleanSketchOptions, 'includeFlow'>) {
  const { width, height } = doc.canvas;
  return { canvas: { width, height }, strokes: collectSketchStrokes(doc, options).map(({ kind, points }) => ({ kind, points })) };
}

export function maskControlRenderSignature(
  doc: AtelierBoardDocument, options?: Pick<CleanMaskOptions, 'scope' | 'selectedId' | 'includeClosedContours'>,
) {
  const { width, height } = doc.canvas;
  return { mode: doc.mode, canvas: { width, height }, geometry: collectMaskGeometry(doc, options) };
}
