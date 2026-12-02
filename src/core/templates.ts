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

const copy = (zh: string, en: string): Copy => ({ zh, en });
const widescreen = { aspectLabel: '16:9', recommendedCanvas: { width: 1280, height: 720 } };

const templates: Template[] = [
  {
    id: 'thirds-portrait', category: 'portrait', ...widescreen,
    title: copy('三分法电影人像', 'Rule-of-Thirds Film Portrait'),
    description: copy('将人物放在左侧三分线上，右侧留出视线空间。', 'Place the sitter on the left third and leave look room to the right.'),
    boxes: [
      { kind: 'subject', bbox: [.16, .13, .51, .91], label: copy('人物', 'Sitter'), caption: copy('眼睛清晰的微侧脸', 'Three-quarter portrait with sharp eyes'), facingYaw: 35 },
      { kind: 'region', bbox: [.52, .2, .94, .77], label: copy('留白', 'Look Room'), caption: copy('低细节的虚化背景', 'Defocused background with minimal detail') },
    ],
    camera: { shotSize: 'medium', angle: 'eye-level', lens: 'telephoto', dof: 'shallow' },
    vectors: [
      { kind: 'light', from: [.66, .14], to: [.34, .32], label: copy('柔和主光', 'Soft Key'), comment: copy('从留白侧照亮面部。', 'Light the face from the open side.'), lightTemp: 'warm', lightQuality: 'soft' },
    ],
    stroke: { label: copy('视线引导', 'Look Direction'), points: [[.34, .33], [.54, .36], [.76, .38]] },
    palette: ['mid-key', 'natural', '#263E4A', '#B28E72', '#F4C28D'],
  },
  {
    id: 'one-point-corridor', category: 'scene', ...widescreen,
    title: copy('单点透视居中对称', 'Symmetrical One-Point Corridor'),
    description: copy('用走廊两侧的线条把视线引向中央灭点。', 'Lead the eye to the central vanishing point with the corridor edges.'),
    boxes: [
      { kind: 'region', bbox: [.02, .07, .34, .94], label: copy('左墙', 'Left Wall'), caption: copy('连续向画面中央收拢的墙面', 'Repeated wall panels converging toward the center') },
      { kind: 'region', bbox: [.66, .07, .98, .94], label: copy('右墙', 'Right Wall'), caption: copy('与左墙对称的墙面', 'Wall panels mirrored from the left') },
      { kind: 'subject', bbox: [.44, .37, .56, .66], label: copy('尽头门洞', 'Far Doorway'), caption: copy('走廊中央的明亮出口', 'Bright exit at the center of the corridor') },
    ],
    camera: { shotSize: 'wide', angle: 'eye-level', lens: 'wide', dof: 'deep', horizon: { enabled: true, y: .5, vanishingPointX: .5 } },
    vectors: [
      { kind: 'direction', from: [.18, .86], to: [.5, .5], label: copy('透视方向', 'Perspective'), comment: copy('沿地板缝隙指向中央灭点。', 'Follow the floor seams to the central vanishing point.'), depthHint: 'away-from-camera' },
    ],
    stroke: { label: copy('右侧地板透视线', 'Right Floor Edge'), points: [[.82, .86], [.65, .67], [.5, .5]] },
    palette: ['low-key', 'muted', '#293033', '#727B7D', '#E7D9B8'],
  },
  {
    id: 'diagonal-action', category: 'action', ...widescreen,
    title: copy('对角线动作张力', 'Diagonal Action'),
    description: copy('动作沿对角线展开，轻微倾斜的机位增强动势。', 'Run the action along a diagonal and roll the camera slightly to amplify motion.'),
    boxes: [
      { kind: 'subject', bbox: [.34, .17, .78, .79], label: copy('跃起的人物', 'Leaping Figure'), caption: copy('离地跳跃，四肢沿对角线展开', 'Midair leap with limbs extending along the diagonal'), facingYaw: 55 },
      { kind: 'foreground', bbox: [.08, .67, .43, .91], label: copy('扬起的尘土', 'Kicked-up Dust'), caption: copy('从起跳点拖出的尘土', 'Dust trailing from the point of takeoff') },
    ],
    camera: { shotSize: 'full', angle: 'low-angle', lens: 'wide', horizon: { enabled: true, y: .54, rollDeg: -8 } },
    vectors: [
      { kind: 'direction', from: [.23, .79], to: [.78, .17], label: copy('跃起方向', 'Leap Direction'), comment: copy('动作从左下向右上延伸。', 'Carry the motion from lower left to upper right.') },
    ],
    stroke: { label: copy('跳跃弧线', 'Leap Arc'), points: [[.18, .84], [.35, .6], [.53, .4], [.72, .24], [.83, .21]] },
    palette: ['mid-key', 'vibrant', '#283F58', '#586D79', '#EA6740'],
  },
  {
    id: 'ots-dialogue', category: 'portrait', ...widescreen,
    title: copy('双人过肩对话', 'Over-the-Shoulder Dialogue'),
    description: copy('用虚化的近处肩背框住对面说话者，焦点落在对面人物的眼睛。', 'Frame the speaker with a blurred foreground shoulder and focus on the speaker’s eyes.'),
    boxes: [
      { kind: 'subject', bbox: [.52, .15, .82, .85], label: copy('对面说话者', 'Speaker'), caption: copy('面对近处听众，双眼清晰', 'Face the near listener with eyes in sharp focus'), facingYaw: -38 },
      { kind: 'foreground', bbox: [.06, .33, .43, .98], label: copy('虚化肩背', 'Blurred Shoulder'), caption: copy('贴近镜头的听众侧后方与虚化的肩背', 'Soft silhouette of the listener’s shoulder and head close to camera'), facingYaw: 140 },
    ],
    camera: { shotSize: 'medium', angle: 'eye-level', lens: 'telephoto', dof: 'shallow' },
    vectors: [
      { kind: 'gaze', from: [.66, .34], to: [.31, .45], anchorIndices: [0, 1], label: copy('说话者视线', 'Speaker’s Gaze'), comment: copy('说话者看向近处听众。', 'The speaker looks at the near listener.') },
      { kind: 'gaze', from: [.31, .45], to: [.66, .34], anchorIndices: [1, 0], label: copy('听众视线', 'Listener’s Gaze'), comment: copy('听众回望对面说话者。', 'The listener looks back at the speaker.') },
    ],
    stroke: { kind: 'contour', label: copy('近处肩线', 'Near Shoulder Contour'), points: [[.08, .83], [.16, .62], [.24, .54], [.34, .59], [.41, .74]] },
    palette: ['low-key', 'natural', '#242B36', '#805F51', '#D8A679'],
  },
  {
    id: 'poster-editorial', category: 'design', aspectLabel: '3:4', recommendedCanvas: { width: 768, height: 1024 },
    title: copy('海报与封面排版', 'Editorial Poster'),
    description: copy('将标题、主视觉和副标分成清晰的三个层级。', 'Separate the headline, hero visual, and subtitle into three clear levels.'),
    boxes: [
      { kind: 'subject', bbox: [.18, .23, .82, .77], label: copy('主视觉', 'Hero Visual'), caption: copy('轮廓简洁、可从远处辨认的主体图形', 'Bold hero graphic with a silhouette that reads from a distance') },
      { kind: 'text', bbox: [.1, .075, .9, .2], label: copy('标题', 'Headline'), caption: copy('粗体居中标题', 'Bold centered headline'), text: copy('远方来信', 'Letters from Afar') },
      { kind: 'text', bbox: [.16, .83, .84, .92], label: copy('副标', 'Subtitle'), caption: copy('字重较轻的居中副标', 'Lighter centered subtitle'), text: copy('一段关于出发的故事', 'A story about setting out') },
    ],
    camera: { shotSize: 'full', angle: 'eye-level', lens: 'standard', dof: 'deep' },
    vectors: [
      { kind: 'direction', from: [.5, .18], to: [.5, .81], label: copy('阅读顺序', 'Reading Order'), comment: copy('从标题经主视觉读到副标。', 'Read from the headline through the hero visual to the subtitle.') },
    ],
    stroke: { kind: 'contour', label: copy('主视觉轮廓', 'Hero Silhouette'), points: [[.32, .67], [.32, .37], [.5, .29], [.68, .37], [.68, .67]] },
    palette: ['high-key', 'muted', '#F5F0E6', '#293A43', '#C34B3E'],
  },
  {
    id: 'golden-landscape', category: 'scene', ...widescreen,
    title: copy('黄金引导线风景', 'Golden Leading Lines'),
    description: copy('低地平线留出天空，用 S 形引导线连接近景与远山。', 'Keep the horizon low to open up the sky, and lead from foreground to mountains with an S curve.'),
    boxes: [
      { kind: 'region', bbox: [.04, .04, .96, .67], label: copy('晚霞天空', 'Evening Sky'), caption: copy('暖光逐渐过渡到清冷蓝色', 'Warm glow fading into cool blue') },
      { kind: 'subject', bbox: [.58, .51, .87, .71], label: copy('远山', 'Distant Peak'), caption: copy('被夕阳照亮的远处山脊', 'Distant ridge catching the evening sun') },
      { kind: 'foreground', bbox: [.12, .71, .62, .97], label: copy('前景河湾', 'Foreground River Bend'), caption: copy('倒映冷色天空的蜿蜒水面', 'Winding water reflecting the cool sky') },
    ],
    camera: { shotSize: 'wide', angle: 'eye-level', lens: 'wide', dof: 'deep', horizon: { enabled: true, y: .68 } },
    vectors: [
      { kind: 'light', from: [.89, .39], to: [.71, .58], label: copy('暖色夕照', 'Warm Sunlight'), comment: copy('暖色侧光照亮山脊。', 'Warm side light strikes the ridge.'), lightTemp: 'warm' },
      { kind: 'light', from: [.2, .32], to: [.37, .83], label: copy('冷色天光', 'Cool Skylight'), comment: copy('柔和的冷色天光照亮河湾。', 'Soft cool skylight fills the river bend.'), lightTemp: 'cool', lightQuality: 'soft' },
    ],
    stroke: { label: copy('S 形河道', 'S-Curve River'), points: [[.21, .97], [.47, .91], [.55, .84], [.47, .77], [.5, .71], [.69, .66]] },
    palette: ['mid-key', 'natural', '#465A6C', '#686A54', '#F0B76D'],
  },
  {
    id: 'product-studio', category: 'design', aspectLabel: '1:1', recommendedCanvas: { width: 1024, height: 1024 },
    title: copy('静物居中布光', 'Centered Product Studio'),
    description: copy('产品居中，上方留出文案空间，用主光和轮廓光表现材质。', 'Center the product, reserve space above for copy, and shape the material with a key and rim light.'),
    boxes: [
      { kind: 'subject', bbox: [.27, .31, .73, .82], label: copy('产品主体', 'Product'), caption: copy('正对镜头的产品，材质和边缘清晰', 'Front-facing product with clear surface detail and edges'), facingYaw: 0 },
      { kind: 'text', bbox: [.15, .12, .85, .24], label: copy('文案留白', 'Copy Space'), caption: copy('干净背景上简洁的产品文案', 'Short product copy over a clean background'), text: copy('日常之选', 'Everyday Essentials') },
    ],
    camera: { shotSize: 'closeup', angle: 'eye-level', lens: 'standard', dof: 'deep' },
    vectors: [
      { kind: 'light', from: [.14, .31], to: [.5, .51], label: copy('左侧主光', 'Left Key Light'), comment: copy('柔光呈现正面的材质。', 'Soft light reveals the front surface.'), lightTemp: 'neutral', lightQuality: 'soft' },
      { kind: 'light', from: [.85, .38], to: [.71, .56], label: copy('右后轮廓光', 'Back-Right Rim Light'), comment: copy('从背景中分离产品右缘。', 'Separate the product’s right edge from the background.'), lightTemp: 'cool', lightQuality: 'rim' },
    ],
    stroke: { kind: 'contour', label: copy('接触阴影', 'Contact Shadow'), points: [[.27, .83], [.42, .86], [.59, .86], [.73, .83]] },
    palette: ['high-key', 'natural', '#F1EDE5', '#B9ACA0', '#536A6B'],
  },
  {
    id: 'split-diptych', category: 'design', ...widescreen,
    title: copy('双栏分镜', 'Split Diptych'),
    description: copy('两个等宽栏位采用一致的机位和主体比例，便于比较前后变化。', 'Use equal-width panels with a matched viewpoint and subject scale for a before-and-after comparison.'),
    boxes: [
      { kind: 'subject', bbox: [.04, .13, .47, .87], label: copy('变化前', 'Before'), caption: copy('左栏展示起始状态', 'Left panel shows the initial state') },
      { kind: 'subject', bbox: [.53, .13, .96, .87], label: copy('变化后', 'After'), caption: copy('右栏在同一机位下展示变化', 'Right panel shows the change from the same viewpoint') },
    ],
    camera: { shotSize: 'full', angle: 'eye-level', lens: 'standard', dof: 'deep' },
    vectors: [
      { kind: 'direction', from: [.32, .91], to: [.68, .91], label: copy('对比顺序', 'Comparison Order'), comment: copy('从左向右对照两个状态。', 'Compare the two states from left to right.') },
    ],
    stroke: { kind: 'contour', label: copy('中缝', 'Panel Divider'), points: [[.5, .11], [.5, .89]] },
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
