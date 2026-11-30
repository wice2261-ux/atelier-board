import { clampBBox, normalizeRotation, rotatedBBoxBounds, type CanvasSpec, type DraftElement } from './schema';

export function layoutBounds(element: DraftElement, { width, height }: CanvasSpec) {
  const rotation = normalizeRotation(element.rotation);
  const bounds = rotation ? clampBBox(rotatedBBoxBounds(element.bbox, rotation), width, height) : element.bbox;
  return { bounds, rotation };
}
