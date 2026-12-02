import type { AtelierBoardDocument, BoardMode, CameraSpec } from '../core/schema';
import { detachVectorsForDeletedBox, sanitizeVectorAnchors } from '../core/vector-anchors';
import { normalizeCamera } from './camera';

function clearCameraFocus(camera: CameraSpec | undefined): CameraSpec | undefined {
  return camera && normalizeCamera({ ...camera, focusElementId: undefined });
}

export function sanitizeBoardBoxReferences(doc: AtelierBoardDocument): AtelierBoardDocument {
  const layerIds = new Set(doc.draftElements.map(layer => layer.id));
  const boxIds = new Set([...layerIds, ...doc.critique.items.map(item => item.id)]);
  const vectors = sanitizeVectorAnchors(doc.vectors, boxIds);
  const focus = doc.camera?.focusElementId;
  const camera = focus && !layerIds.has(focus) ? clearCameraFocus(doc.camera) : doc.camera;
  return vectors === doc.vectors && camera === doc.camera ? doc : { ...doc, vectors, camera };
}

export function removeBoardBox(doc: AtelierBoardDocument, mode: BoardMode, id: string): AtelierBoardDocument {
  if (mode === 'draft') {
    if (!doc.draftElements.some(layer => layer.id === id)) return doc;
    return {
      ...doc,
      draftElements: doc.draftElements.filter(layer => layer.id !== id),
      vectors: detachVectorsForDeletedBox(doc.vectors, id),
      camera: doc.camera?.focusElementId === id ? clearCameraFocus(doc.camera) : doc.camera,
    };
  }
  if (!doc.critique.items.some(item => item.id === id)) return doc;
  return {
    ...doc,
    critique: { ...doc.critique, items: doc.critique.items.filter(item => item.id !== id) },
    vectors: detachVectorsForDeletedBox(doc.vectors, id),
  };
}
