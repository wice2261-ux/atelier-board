import { localizedCopy as copy } from './localized-copy';
import {
  clampPoint, createId, resolveBoardLocale, scaleCritiqueItems, scaleCritiqueSuggestions,
  type AtelierBoardDocument, type BBoxXYXY, type BoardLocale, type BoardPalette, type BoardSketchStroke,
  type BoardVector, type CameraSpec, type DraftElementKind, type PaletteKey, type PaletteSaturation,
} from './schema';
import { computeVectorAnchor, reconcileVectorsForCanvas } from './vector-anchors';

type Copy = Record<BoardLocale, string>;
type Point = BoardVector['from'];

export interface CompositionTemplateMeta {
  id: string;
  category: 'portrait' | 'scene' | 'action' | 'design';
  title: Copy;
  description: Copy;
  aspectLabel: string;
  recommendedCanvas: { width: number; height: number };
  previewBoxes: Array<{ bbox: BBoxXYXY; kind: DraftElementKind }>;
  previewHorizonY?: number;
  previewVpX?: number;
}

interface TemplateBox {
  kind: DraftElementKind;
  bbox: BBoxXYXY;
  label: Copy;
  caption: Copy;
  text?: Copy;
  facingYaw?: number;
}

interface TemplateVector extends Omit<BoardVector, 'id' | 'label' | 'comment' | 'fromAnchor' | 'toAnchor'> {
  label: Copy;
  comment: Copy;
  anchorIndices?: [number, number];
}

interface Template extends Omit<CompositionTemplateMeta, 'previewBoxes' | 'previewHorizonY' | 'previewVpX'> {
  boxes: TemplateBox[];
  camera: Omit<CameraSpec, 'focusElementId'>;
  vectors: TemplateVector[];
  stroke: { label: Copy; points: Point[]; kind?: BoardSketchStroke['kind'] };
  palette: [PaletteKey, PaletteSaturation, string, string, string];
}

const widescreen = { aspectLabel: '16:9', recommendedCanvas: { width: 1280, height: 720 } };

const templates: Template[] = [
  {
    id: 'thirds-portrait', category: 'portrait', ...widescreen,
    title: copy('template.thirds-portrait.title'),
    description: copy('template.thirds-portrait.description'),
    boxes: [
      { kind: 'subject', bbox: [.16, .13, .51, .91], label: copy('template.thirds-portrait.label'), caption: copy('template.thirds-portrait.caption'), facingYaw: 35 },
      { kind: 'region', bbox: [.52, .2, .94, .77], label: copy('template.thirds-portrait.label2'), caption: copy('template.thirds-portrait.caption2') },
    ],
    camera: { shotSize: 'medium', angle: 'eye-level', lens: 'telephoto', dof: 'shallow' },
    vectors: [
      { kind: 'light', from: [.66, .14], to: [.34, .32], label: copy('template.thirds-portrait.label3'), comment: copy('template.thirds-portrait.comment'), lightTemp: 'warm', lightQuality: 'soft' },
    ],
    stroke: { label: copy('template.thirds-portrait.label4'), points: [[.34, .33], [.54, .36], [.76, .38]] },
    palette: ['mid-key', 'natural', '#263E4A', '#B28E72', '#F4C28D'],
  },
  {
    id: 'one-point-corridor', category: 'scene', ...widescreen,
    title: copy('template.one-point-corridor.title'),
    description: copy('template.one-point-corridor.description'),
    boxes: [
      { kind: 'region', bbox: [.02, .07, .34, .94], label: copy('template.one-point-corridor.label'), caption: copy('template.one-point-corridor.caption') },
      { kind: 'region', bbox: [.66, .07, .98, .94], label: copy('template.one-point-corridor.label2'), caption: copy('template.one-point-corridor.caption2') },
      { kind: 'subject', bbox: [.44, .37, .56, .66], label: copy('template.one-point-corridor.label3'), caption: copy('template.one-point-corridor.caption3') },
    ],
    camera: { shotSize: 'wide', angle: 'eye-level', lens: 'wide', dof: 'deep', horizon: { enabled: true, y: .5, vanishingPointX: .5 } },
    vectors: [
      { kind: 'direction', from: [.18, .86], to: [.5, .5], label: copy('template.one-point-corridor.label4'), comment: copy('template.one-point-corridor.comment'), depthHint: 'away-from-camera' },
    ],
    stroke: { label: copy('template.one-point-corridor.label5'), points: [[.82, .86], [.65, .67], [.5, .5]] },
    palette: ['low-key', 'muted', '#293033', '#727B7D', '#E7D9B8'],
  },
  {
    id: 'diagonal-action', category: 'action', ...widescreen,
    title: copy('template.diagonal-action.title'),
    description: copy('template.diagonal-action.description'),
    boxes: [
      { kind: 'subject', bbox: [.34, .17, .78, .79], label: copy('template.diagonal-action.label'), caption: copy('template.diagonal-action.caption'), facingYaw: 55 },
      { kind: 'foreground', bbox: [.08, .67, .43, .91], label: copy('template.diagonal-action.label2'), caption: copy('template.diagonal-action.caption2') },
    ],
    camera: { shotSize: 'full', angle: 'low-angle', lens: 'wide', horizon: { enabled: true, y: .54, rollDeg: -8 } },
    vectors: [
      { kind: 'direction', from: [.23, .79], to: [.78, .17], label: copy('template.diagonal-action.label3'), comment: copy('template.diagonal-action.comment') },
    ],
    stroke: { label: copy('template.diagonal-action.label4'), points: [[.18, .84], [.35, .6], [.53, .4], [.72, .24], [.83, .21]] },
    palette: ['mid-key', 'vibrant', '#283F58', '#586D79', '#EA6740'],
  },
  {
    id: 'ots-dialogue', category: 'portrait', ...widescreen,
    title: copy('template.ots-dialogue.title'),
    description: copy('template.ots-dialogue.description'),
    boxes: [
      { kind: 'subject', bbox: [.52, .15, .82, .85], label: copy('template.ots-dialogue.label'), caption: copy('template.ots-dialogue.caption'), facingYaw: -38 },
      { kind: 'foreground', bbox: [.06, .33, .43, .98], label: copy('template.ots-dialogue.label2'), caption: copy('template.ots-dialogue.caption2'), facingYaw: 140 },
    ],
    camera: { shotSize: 'medium', angle: 'eye-level', lens: 'telephoto', dof: 'shallow' },
    vectors: [
      { kind: 'gaze', from: [.66, .34], to: [.31, .45], anchorIndices: [0, 1], label: copy('template.ots-dialogue.label3'), comment: copy('template.ots-dialogue.comment') },
      { kind: 'gaze', from: [.31, .45], to: [.66, .34], anchorIndices: [1, 0], label: copy('template.ots-dialogue.label4'), comment: copy('template.ots-dialogue.comment2') },
    ],
    stroke: { kind: 'contour', label: copy('template.ots-dialogue.label5'), points: [[.08, .83], [.16, .62], [.24, .54], [.34, .59], [.41, .74]] },
    palette: ['low-key', 'natural', '#242B36', '#805F51', '#D8A679'],
  },
  {
    id: 'poster-editorial', category: 'design', aspectLabel: '3:4', recommendedCanvas: { width: 768, height: 1024 },
    title: copy('template.poster-editorial.title'),
    description: copy('template.poster-editorial.description'),
    boxes: [
      { kind: 'subject', bbox: [.18, .23, .82, .77], label: copy('template.poster-editorial.label'), caption: copy('template.poster-editorial.caption') },
      { kind: 'text', bbox: [.1, .075, .9, .2], label: copy('template.poster-editorial.label2'), caption: copy('template.poster-editorial.caption2'), text: copy('template.poster-editorial.text') },
      { kind: 'text', bbox: [.16, .83, .84, .92], label: copy('template.poster-editorial.label3'), caption: copy('template.poster-editorial.caption3'), text: copy('template.poster-editorial.text2') },
    ],
    camera: { shotSize: 'full', angle: 'eye-level', lens: 'standard', dof: 'deep' },
    vectors: [
      { kind: 'direction', from: [.5, .18], to: [.5, .81], label: copy('template.poster-editorial.label4'), comment: copy('template.poster-editorial.comment') },
    ],
    stroke: { kind: 'contour', label: copy('template.poster-editorial.label5'), points: [[.32, .67], [.32, .37], [.5, .29], [.68, .37], [.68, .67]] },
    palette: ['high-key', 'muted', '#F5F0E6', '#293A43', '#C34B3E'],
  },
  {
    id: 'golden-landscape', category: 'scene', ...widescreen,
    title: copy('template.golden-landscape.title'),
    description: copy('template.golden-landscape.description'),
    boxes: [
      { kind: 'region', bbox: [.04, .04, .96, .67], label: copy('template.golden-landscape.label'), caption: copy('template.golden-landscape.caption') },
      { kind: 'subject', bbox: [.58, .51, .87, .71], label: copy('template.golden-landscape.label2'), caption: copy('template.golden-landscape.caption2') },
      { kind: 'foreground', bbox: [.12, .71, .62, .97], label: copy('template.golden-landscape.label3'), caption: copy('template.golden-landscape.caption3') },
    ],
    camera: { shotSize: 'wide', angle: 'eye-level', lens: 'wide', dof: 'deep', horizon: { enabled: true, y: .68 } },
    vectors: [
      { kind: 'light', from: [.89, .39], to: [.71, .58], label: copy('template.golden-landscape.label4'), comment: copy('template.golden-landscape.comment'), lightTemp: 'warm' },
      { kind: 'light', from: [.2, .32], to: [.37, .83], label: copy('template.golden-landscape.label5'), comment: copy('template.golden-landscape.comment2'), lightTemp: 'cool', lightQuality: 'soft' },
    ],
    stroke: { label: copy('template.golden-landscape.label6'), points: [[.21, .97], [.47, .91], [.55, .84], [.47, .77], [.5, .71], [.69, .66]] },
    palette: ['mid-key', 'natural', '#465A6C', '#686A54', '#F0B76D'],
  },
  {
    id: 'product-studio', category: 'design', aspectLabel: '1:1', recommendedCanvas: { width: 1024, height: 1024 },
    title: copy('template.product-studio.title'),
    description: copy('template.product-studio.description'),
    boxes: [
      { kind: 'subject', bbox: [.27, .31, .73, .82], label: copy('template.product-studio.label'), caption: copy('template.product-studio.caption'), facingYaw: 0 },
      { kind: 'text', bbox: [.15, .12, .85, .24], label: copy('template.product-studio.label2'), caption: copy('template.product-studio.caption2'), text: copy('template.product-studio.text') },
    ],
    camera: { shotSize: 'closeup', angle: 'eye-level', lens: 'standard', dof: 'deep' },
    vectors: [
      { kind: 'light', from: [.14, .31], to: [.5, .51], label: copy('template.product-studio.label3'), comment: copy('template.product-studio.comment'), lightTemp: 'neutral', lightQuality: 'soft' },
      { kind: 'light', from: [.85, .38], to: [.71, .56], label: copy('template.product-studio.label4'), comment: copy('template.product-studio.comment2'), lightTemp: 'cool', lightQuality: 'rim' },
    ],
    stroke: { kind: 'contour', label: copy('template.product-studio.label5'), points: [[.27, .83], [.42, .86], [.59, .86], [.73, .83]] },
    palette: ['high-key', 'natural', '#F1EDE5', '#B9ACA0', '#536A6B'],
  },
  {
    id: 'split-diptych', category: 'design', ...widescreen,
    title: copy('template.split-diptych.title'),
    description: copy('template.split-diptych.description'),
    boxes: [
      { kind: 'subject', bbox: [.04, .13, .47, .87], label: copy('template.split-diptych.label'), caption: copy('template.split-diptych.caption') },
      { kind: 'subject', bbox: [.53, .13, .96, .87], label: copy('template.split-diptych.label2'), caption: copy('template.split-diptych.caption2') },
    ],
    camera: { shotSize: 'full', angle: 'eye-level', lens: 'standard', dof: 'deep' },
    vectors: [
      { kind: 'direction', from: [.32, .91], to: [.68, .91], label: copy('template.split-diptych.label3'), comment: copy('template.split-diptych.comment') },
    ],
    stroke: { kind: 'contour', label: copy('template.split-diptych.label4'), points: [[.5, .11], [.5, .89]] },
    palette: ['mid-key', 'muted', '#E0DAD0', '#536A76', '#AB7865'],
  },
];

export const COMPOSITION_TEMPLATES: CompositionTemplateMeta[] = templates.map(template => {
  const { id, category, title, description, aspectLabel, recommendedCanvas, boxes, camera } = template;
  return {
    id, category, title, description, aspectLabel, recommendedCanvas,
    previewBoxes: boxes.map(({ bbox, kind }) => ({ bbox: [...bbox], kind })),
    ...(camera.horizon && { previewHorizonY: camera.horizon.y }),
    ...(camera.horizon?.vanishingPointX !== undefined && { previewVpX: camera.horizon.vanishingPointX }),
  };
});

export function applyCompositionTemplate(templateId: string, current: AtelierBoardDocument,
  options?: { keepCanvasSize?: boolean; locale?: BoardLocale }): AtelierBoardDocument {
  const template = templates.find(({ id }) => id === templateId);
  if (!template) return current;

  const locale = resolveBoardLocale(options?.locale ?? current.locale);
  const canvas = options?.keepCanvasSize ? current.canvas : { ...current.canvas, ...template.recommendedCanvas };
  const { width: sourceWidth, height: sourceHeight } = template.recommendedCanvas;
  const scale = Math.min(canvas.width / sourceWidth, canvas.height / sourceHeight);
  const fitWidth = sourceWidth * scale;
  const fitHeight = sourceHeight * scale;
  const offsetX = (canvas.width - fitWidth) / 2;
  const offsetY = (canvas.height - fitHeight) / 2;
  const fitPoint = ([x, y]: Point): Point => clampPoint([x * fitWidth + offsetX, y * fitHeight + offsetY], canvas.width, canvas.height);

  const occupiedIds = new Set([
    ...current.draftElements, ...current.critique.items, ...(current.critique.suggestions ?? []),
    ...(current.critique.history ?? []), ...(current.vectors ?? []), ...(current.sketches ?? []), ...(current.references ?? []),
  ].map(({ id }) => id));
  const nextId = (prefix: string) => {
    let id = createId(prefix);
    while (occupiedIds.has(id)) id = createId(prefix);
    occupiedIds.add(id);
    return id;
  };
  const draftElements = template.boxes.map(({ kind, bbox: [x1, y1, x2, y2], label, caption, text, facingYaw }, zIndex) => ({
    id: nextId('el'), kind, label: label[locale], caption: caption[locale], zIndex, locked: false,
    bbox: [...fitPoint([x1, y1]), ...fitPoint([x2, y2])] as BBoxXYXY,
    ...(text && { text: text[locale] }), ...(facingYaw !== undefined && { facingYaw }),
  }));
  const focus = draftElements.find(({ kind }) => kind === 'subject');
  const camera: CameraSpec = { ...template.camera, ...(focus && { focusElementId: focus.id }) };
  const horizon = template.camera.horizon;
  if (horizon) camera.horizon = {
    ...horizon,
    y: fitPoint([0, horizon.y])[1] / canvas.height,
    ...(horizon.vanishingPointX !== undefined && { vanishingPointX: fitPoint([horizon.vanishingPointX, 0])[0] / canvas.width }),
  };
  const vectors: BoardVector[] = template.vectors.map(({ from, to, anchorIndices, label, comment, ...spec }) => {
    const vector: BoardVector = { ...spec, id: nextId('vec'), from: fitPoint(from), to: fitPoint(to), label: label[locale], comment: comment[locale] };
    if (anchorIndices) {
      const [source, target] = anchorIndices.map(index => draftElements[index]);
      vector.fromAnchor = computeVectorAnchor(vector.from, source.bbox, undefined, source.id);
      vector.toAnchor = computeVectorAnchor(vector.to, target.bbox, undefined, target.id);
    }
    return vector;
  });
  const { points, label, kind = 'flow' } = template.stroke;
  const sketches: BoardSketchStroke[] = [{ id: nextId('sketch'), points: points.map(fitPoint), label: label[locale], kind, comment: '' }];
  const [key, saturation, dominant, secondary, accent] = template.palette;
  const palette: BoardPalette = { key, saturation, swatches: [
    { hex: dominant, role: 'dominant', weight: 60 },
    { hex: secondary, role: 'secondary', weight: 30 },
    { hex: accent, role: 'accent', weight: 10 },
  ] };

  const items = scaleCritiqueItems(current.critique.items, current.canvas, canvas);
  const suggestions = scaleCritiqueSuggestions(current.critique.suggestions, current.canvas, canvas);
  if (items !== current.critique.items) {
    const ids = new Set(items.map(item => item.id));
    const anchored = current.vectors?.filter(vector => ids.has(vector.fromAnchor?.elementId ?? '')
      || ids.has(vector.toAnchor?.elementId ?? ''));
    vectors.push(...(reconcileVectorsForCanvas(anchored, draftElements, items, current.canvas, canvas) ?? []));
  }
  return {
    ...current, mode: 'draft', canvas, camera, draftElements, vectors, sketches, palette,
    critique: items === current.critique.items ? current.critique : { ...current.critique, items, suggestions },
    summary: { caption: template.description[locale], visualFocus: focus?.label ?? '', feeling: '', meta: [] },
  };
}
