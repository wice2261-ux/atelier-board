import type { ReferenceSelection, ReferenceSelectionBox } from '../canvas/reference-placement';
import { fitEditedBBox, isVectorTool, moveBBox, moveVector, resizeBox, type Point, type Tool } from '../canvas/geometry';
import { clampPoint, referenceSourceVectors, type BBoxXYXY, type BoardMode, type CritiqueItem, type DraftElement,
  type ReferenceAsset, type ReferenceRole, type ReferenceSourceVector, type VectorKind } from '../core/schema';

export type ReferenceEditing = { targetMode: 'draft'; layer: DraftElement } | { targetMode: 'critique'; item: CritiqueItem };
type BoxKind = ReferenceSelectionBox['kind'];
type BoxTool = Extract<Tool, BoxKind>;
export type ReferenceTool = Exclude<Tool, 'remove' | 'flow' | 'contour'>;
export type EditorBox = ReferenceSelectionBox & { id: number; visibilityChosen: boolean };
export type EditorVector = ReferenceSourceVector & { id: number };
export type ReferenceObject = { type: 'box' | 'vector'; id: number };

type ReferenceEditorState = {
  targetMode: BoardMode;
  editing: boolean;
  tool: ReferenceTool;
  boxes: EditorBox[];
  vectors: EditorVector[];
  selected: ReferenceObject | null;
  nextId: number;
  addCanvasVectors: boolean;
};

export type ReferenceGesture =
  | { type: 'draw-box'; kind: BoxKind; start: Point }
  | { type: 'draw-vector'; kind: VectorKind; start: Point }
  | { type: 'edit-box'; box: EditorBox; handle?: number; start: Point }
  | { type: 'edit-vector'; vector: EditorVector; endpoint?: 'from' | 'to'; start: Point };

const correspondingKind: Record<BoxTool, BoxTool> = {
  subject: 'fix', region: 'add', text: 'move', foreground: 'lock',
  fix: 'subject', add: 'region', move: 'text', lock: 'foreground',
};

const defaultTool: Record<BoardMode, BoxTool> = { draft: 'region', critique: 'fix' };

function wholeImage({ naturalWidth, naturalHeight }: ReferenceAsset): BBoxXYXY {
  return [0, 0, naturalWidth, naturalHeight];
}

function defaultVisibility(role: ReferenceRole) {
  return role !== 'lighting' && role !== 'style';
}

export function createReferenceEditor(asset: ReferenceAsset, mode: BoardMode, editing?: ReferenceEditing): ReferenceEditorState {
  const base: ReferenceEditorState = {
    targetMode: mode, editing: false, tool: defaultTool[mode], boxes: [], vectors: [],
    selected: null, nextId: 1, addCanvasVectors: false,
  };
  if (!editing) return base;
  const targetMode = editing.targetMode;
  const reference = targetMode === 'draft' ? editing.layer.reference : editing.item.reference;
  const role = reference?.role ?? 'none';
  const visible = reference?.visible ?? defaultVisibility(role);
  const box: EditorBox = {
    id: 1,
    kind: targetMode === 'draft' ? editing.layer.kind : editing.item.op === 'remove' ? 'fix' : editing.item.op,
    label: targetMode === 'draft' ? editing.layer.label : editing.item.label,
    caption: targetMode === 'draft' ? editing.layer.caption : editing.item.comment,
    cropBbox: reference?.cropBbox ?? wholeImage(asset),
    flipX: reference?.flipX || undefined, flipY: reference?.flipY || undefined,
    role, visible, visibilityChosen: visible !== defaultVisibility(role),
  };
  const vectors = reference ? referenceSourceVectors(reference).map((vector, index) => ({ ...vector, id: index + 2 })) : [];
  return {
    ...base, targetMode, editing: true, tool: 'select', boxes: [box], vectors,
    selected: { type: 'box', id: box.id }, nextId: vectors.length + 2,
  };
}

export function changeReferenceTarget(state: ReferenceEditorState, targetMode: BoardMode): ReferenceEditorState {
  if (state.editing || state.targetMode === targetMode) return state;
  const { tool } = state;
  return {
    ...state, targetMode,
    tool: tool === 'select' || isVectorTool(tool) ? tool : correspondingKind[tool],
    boxes: state.boxes.map(box => ({ ...box, kind: correspondingKind[box.kind as BoxTool] })),
  };
}

export function updateReferenceBox(state: ReferenceEditorState, id: number, patch: Partial<Omit<EditorBox, 'id'>>): ReferenceEditorState {
  return { ...state, boxes: state.boxes.map(box => box.id === id ? { ...box, ...patch } : box) };
}

export function updateReferenceVector(state: ReferenceEditorState, id: number, patch: Partial<ReferenceSourceVector>): ReferenceEditorState {
  return { ...state, vectors: state.vectors.map(vector => vector.id === id ? { ...vector, ...patch } : vector) };
}

export function setReferenceRole(state: ReferenceEditorState, id: number, role: ReferenceRole): ReferenceEditorState {
  return {
    ...state, boxes: state.boxes.map(box => box.id === id
      ? { ...box, role, visible: box.visibilityChosen ? box.visible : defaultVisibility(role) }
      : box),
  };
}

export function setReferenceVisibility(state: ReferenceEditorState, id: number, visible: boolean): ReferenceEditorState {
  return updateReferenceBox(state, id, { visible, visibilityChosen: true });
}

export function setReferenceFlip(state: ReferenceEditorState, id: number, axis: 'flipX' | 'flipY', enabled: boolean): ReferenceEditorState {
  return updateReferenceBox(state, id, { [axis]: enabled || undefined });
}

function addReferenceBox(state: ReferenceEditorState, kind: BoxKind, cropBbox: BBoxXYXY): ReferenceEditorState {
  const existing = state.editing ? state.boxes[0] : undefined;
  const box: EditorBox = existing ? { ...existing, kind, cropBbox }
    : { id: state.nextId, kind, cropBbox, role: 'none', label: '', caption: '', visible: true, visibilityChosen: false };
  return {
    ...state, boxes: existing ? [box] : [...state.boxes, box],
    selected: { type: 'box', id: box.id }, nextId: existing ? state.nextId : state.nextId + 1,
  };
}

export function selectWholeImage(state: ReferenceEditorState, asset: ReferenceAsset): ReferenceEditorState {
  const { tool } = state;
  const kind = state.editing ? state.boxes[0].kind : tool === 'select' || isVectorTool(tool) ? defaultTool[state.targetMode] : tool;
  return addReferenceBox(state, kind, wholeImage(asset));
}

export function canDeleteReferenceSelection({ selected, editing }: ReferenceEditorState) {
  return selected !== null && (selected.type === 'vector' || !editing);
}

export function deleteReferenceSelection(state: ReferenceEditorState): ReferenceEditorState {
  const { selected } = state;
  if (!selected || !canDeleteReferenceSelection(state)) return state;
  if (selected.type === 'box') return {
    ...state, selected: null, boxes: state.boxes.filter(box => box.id !== selected.id),
  };
  const vectors = state.vectors.filter(vector => vector.id !== selected.id);
  return { ...state, selected: null, vectors, addCanvasVectors: vectors.length > 0 && state.addCanvasVectors };
}

export function applyReferenceGesture(
  state: ReferenceEditorState, gesture: ReferenceGesture, point: Point, width: number, height: number,
): ReferenceEditorState {
  const [x, y] = point;
  const [startX, startY] = gesture.start;
  const [dx, dy] = [x - startX, y - startY];
  if (gesture.type === 'draw-box') {
    const box = fitEditedBBox([...gesture.start, ...point], width, height);
    return box ? addReferenceBox(state, gesture.kind, box) : state;
  }
  if (gesture.type === 'edit-box') {
    const { box, handle } = gesture;
    const shifted = handle === undefined ? moveBBox(box.cropBbox, dx, dy, width, height)
      : resizeBox(box.cropBbox, handle, dx, dy, width, height, value => value);
    const cropBbox = fitEditedBBox(shifted, width, height);
    return cropBbox ? updateReferenceBox(state, box.id, { cropBbox }) : state;
  }
  if (gesture.type === 'draw-vector') {
    const from = clampPoint(gesture.start, width, height);
    const to = clampPoint(point, width, height);
    if (from[0] === to[0] && from[1] === to[1]) return state;
    const vector: EditorVector = { id: state.nextId, kind: gesture.kind, from, to };
    return {
      ...state, vectors: [...state.vectors, vector],
      selected: { type: 'vector', id: vector.id }, nextId: state.nextId + 1,
    };
  }
  const { vector, endpoint } = gesture;
  const ends = endpoint === undefined ? moveVector(vector, dx, dy, width, height) : {
    from: vector.from, to: vector.to,
    [endpoint]: clampPoint([vector[endpoint][0] + dx, vector[endpoint][1] + dy], width, height),
  };
  const { from, to } = ends;
  if (from[0] === to[0] && from[1] === to[1]) return state;
  return updateReferenceVector(state, vector.id, ends);
}

export function referenceEditorSelection(state: ReferenceEditorState): ReferenceSelection {
  return {
    targetMode: state.targetMode,
    boxes: state.boxes.map(({ kind, role, cropBbox, label, caption, visible, flipX, flipY }) => ({
      kind, role, cropBbox, visible, flipX, flipY, label: label.trim(), caption: caption.trim(),
    })),
    sourceVectors: state.vectors.map(({ kind, from, to, depthHint }) => ({ kind, from, to, depthHint })),
    addCanvasVectors: state.vectors.length > 0 && state.addCanvasVectors,
  };
}
