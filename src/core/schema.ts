/**
 * Atelier Board 结构层核心 Schema（零 DOM、零框架依赖）
 * 统一描述「前期构图草案 (Draft)」与「出图差异评审 (Critique)」两种画板状态。
 */

/** 左上角为原点的绝对像素边界框：[x1, y1, x2, y2] */
export type BBoxXYXY = [number, number, number, number];

/** MOSS 模型最终稿使用的居中坐标边界框：[y1, x1, y2, x2] */
export type BBoxYXYX = [number, number, number, number];

/** 画板当前工作阶段 */
export type BoardMode = 'draft' | 'critique';

export type BoardLocale = 'zh' | 'en';

export const PALETTE_KEY_KEYS = ['auto', 'high-key', 'mid-key', 'low-key', 'chiaroscuro'] as const;
export const PALETTE_SATURATION_KEYS = ['auto', 'muted', 'natural', 'vibrant'] as const;
export const PALETTE_ROLE_KEYS = ['dominant', 'secondary', 'accent'] as const;
export const MAX_PALETTE_SWATCHES = 5;
export type PaletteKey = typeof PALETTE_KEY_KEYS[number];
export type PaletteSaturation = typeof PALETTE_SATURATION_KEYS[number];
export type PaletteRole = typeof PALETTE_ROLE_KEYS[number];

export interface PaletteSwatch {
  hex: string;
  role: PaletteRole;
  weight?: number;
  name?: string;
}

export interface BoardPalette {
  key?: PaletteKey;
  saturation?: PaletteSaturation;
  swatches: PaletteSwatch[];
}

export function paletteKeyLabel(key: PaletteKey, locale: BoardLocale): string {
  return {
    zh: { auto: '自动', 'high-key': '高调', 'mid-key': '中间调', 'low-key': '低调', chiaroscuro: '明暗对照' },
    en: { auto: 'Auto', 'high-key': 'High key', 'mid-key': 'Mid key', 'low-key': 'Low key', chiaroscuro: 'Chiaroscuro' },
  }[locale][key];
}

export function paletteSaturationLabel(sat: PaletteSaturation, locale: BoardLocale): string {
  return {
    zh: { auto: '自动', muted: '低饱和', natural: '自然饱和', vibrant: '高饱和' },
    en: { auto: 'Auto', muted: 'Muted', natural: 'Natural', vibrant: 'Vibrant' },
  }[locale][sat];
}

export function paletteRoleLabel(role: PaletteRole, locale: BoardLocale): string {
  return {
    zh: { dominant: '主色', secondary: '辅色', accent: '点缀色' },
    en: { dominant: 'Dominant', secondary: 'Secondary', accent: 'Accent' },
  }[locale][role];
}

export function isValidSwatchWeight(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 100;
}

export function hasActivePalette(palette?: BoardPalette): boolean {
  return !!palette && (palette.swatches.length > 0
    || (palette.key !== undefined && palette.key !== 'auto')
    || (palette.saturation !== undefined && palette.saturation !== 'auto'));
}

export const SHOT_SIZE_KEYS = ['auto', 'ecu', 'closeup', 'medium', 'full', 'wide'] as const;
export const CAMERA_ANGLE_KEYS = ['auto', 'worms-eye', 'low-angle', 'eye-level', 'high-angle', 'birds-eye'] as const;
export const LENS_FEEL_KEYS = ['auto', 'wide', 'standard', 'telephoto'] as const;
export const DOF_MODE_KEYS = ['auto', 'deep', 'shallow'] as const;
export const MAX_HORIZON_ROLL = 45;

export type ShotSize = typeof SHOT_SIZE_KEYS[number];
export type CameraAngle = typeof CAMERA_ANGLE_KEYS[number];
export type LensFeel = typeof LENS_FEEL_KEYS[number];
export type DepthOfFieldMode = typeof DOF_MODE_KEYS[number];

export interface HorizonSpec {
  enabled: boolean;
  /** 从画布顶部量起的相对高度。 */
  y: number;
  rollDeg?: number;
  /** 从画布左侧量起的单点灭点横坐标。 */
  vanishingPointX?: number;
}

export interface CameraSpec {
  shotSize?: ShotSize;
  angle?: CameraAngle;
  lens?: LensFeel;
  dof?: DepthOfFieldMode;
  focusElementId?: string;
  horizon?: HorizonSpec;
}

const SHOT_SIZE_LABELS = {
  auto: { zh: '自动', en: 'Auto' },
  ecu: { zh: '大特写', en: 'Extreme Close-up' },
  closeup: { zh: '特写', en: 'Close-up' },
  medium: { zh: '中景', en: 'Medium Shot' },
  full: { zh: '全身景', en: 'Full Shot' },
  wide: { zh: '远景', en: 'Wide Shot' },
};

const CAMERA_ANGLE_LABELS = {
  auto: { zh: '自动', en: 'Auto' },
  'worms-eye': { zh: '贴地仰视', en: "Worm’s-eye View" },
  'low-angle': { zh: '低机位仰拍', en: 'Low Angle' },
  'eye-level': { zh: '平视', en: 'Eye Level' },
  'high-angle': { zh: '高机位俯拍', en: 'High Angle' },
  'birds-eye': { zh: '鸟瞰', en: "Bird’s-eye View" },
};

const LENS_FEEL_LABELS = {
  auto: { zh: '自动', en: 'Auto' },
  wide: { zh: '广角', en: 'Wide Angle' },
  standard: { zh: '标准', en: 'Standard' },
  telephoto: { zh: '长焦', en: 'Telephoto' },
};

const DOF_MODE_LABELS = {
  auto: { zh: '自动', en: 'Auto' },
  deep: { zh: '深景深', en: 'Deep Depth of Field' },
  shallow: { zh: '浅景深', en: 'Shallow Depth of Field' },
};

export function shotSizeLabel(size: ShotSize, locale: BoardLocale): string {
  return SHOT_SIZE_LABELS[size][locale];
}

export function cameraAngleLabel(angle: CameraAngle, locale: BoardLocale): string {
  return CAMERA_ANGLE_LABELS[angle][locale];
}

export function lensFeelLabel(lens: LensFeel, locale: BoardLocale): string {
  return LENS_FEEL_LABELS[lens][locale];
}

export function dofModeLabel(dof: DepthOfFieldMode, locale: BoardLocale): string {
  return DOF_MODE_LABELS[dof][locale];
}

export function isValidUnitRatio(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

export function isValidHorizonRoll(value: unknown): value is number {
  return typeof value === 'number' && value >= -MAX_HORIZON_ROLL && value <= MAX_HORIZON_ROLL;
}

export function isValidFacingYaw(value: unknown): value is number {
  return typeof value === 'number' && value >= -180 && value <= 180;
}

/** 将水平朝向归一化为 (-180, 180]，保留一位小数。 */
export function normalizeFacingYaw(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const turn = normalizeRotation(value);
  const rounded = Math.sign(turn) * Math.round(Math.abs(turn) * 10) / 10;
  return normalizeRotation(rounded);
}

export function describeFacingYaw(yaw: number, locale: BoardLocale): string {
  const angle = Math.abs(yaw);
  const side = yaw < 0 ? 'left' : 'right';
  const sideZh = yaw < 0 ? '左' : '右';
  const approx = `(~${angle}°)`;
  const approxZh = `（约 ${angle}°）`;
  if (angle < 12) return locale === 'en' ? 'front view, facing camera directly (0°)' : '正对镜头';
  if (angle < 33) return locale === 'en'
    ? `slightly angled ${side} ${approx}, mostly front-facing` : `微微侧身朝${sideZh}${approxZh}`;
  if (angle < 66) return locale === 'en'
    ? `three-quarter view facing ${side} ${approx}` : `经典 3/4 侧面朝${sideZh}${approxZh}`;
  if (angle < 113) return locale === 'en'
    ? `side profile facing ${side} ${approx}` : `正侧面朝${sideZh}${approxZh}`;
  if (angle < 156) return locale === 'en'
    ? `three-quarter back view angled ${side} ${approx}` : `斜背影朝${sideZh}${approxZh}`;
  return locale === 'en' ? 'full back view, facing away from camera (180°)' : '纯背影（180°）';
}

export function facingYawShortLabel(yaw: number, locale: BoardLocale): string {
  const angle = Math.abs(yaw);
  if (angle < 12) return locale === 'en' ? 'Front' : '正面';
  if (angle >= 156) return locale === 'en' ? 'Back' : '背影';
  if (locale === 'en') return `${angle}° ${yaw < 0 ? 'L' : 'R'}`;
  const side = yaw < 0 ? '左' : '右';
  const view = angle >= 113 ? '背' : angle >= 66 ? '侧' : '';
  return `${side}${view}${angle}°`;
}

export const SKETCH_KIND_KEYS = ['flow', 'contour'] as const;
export const MAX_SKETCH_STROKES = 30;
export const MAX_SKETCH_POINTS = 64;
export type SketchKind = typeof SKETCH_KIND_KEYS[number];

export interface BoardSketchStroke {
  id: string;
  kind: SketchKind;
  label: string;
  comment: string;
  color?: string;
  points: [number, number][];
}

export function sketchKindLabel(kind: SketchKind, locale: BoardLocale): string {
  if (kind === 'flow') return locale === 'en' ? 'Flow Curve' : '引导动线';
  return locale === 'en' ? 'Freehand Contour' : '自由轮廓';
}

export function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function resolveBoardLocale(locale?: unknown): BoardLocale {
  return locale === 'en' ? 'en' : 'zh';
}

/** 前期草案的输出意图：空间讨论、MOSS 精确版式或通用区域布局。 */
export type DraftOutputIntent = 'spatial-discussion' | 'moss-layout-json' | 'regional-area';

/** 前期草案元素的语义角色 */
export type DraftElementKind = 'subject' | 'text' | 'region' | 'foreground';

/** 出图差异评审原语类型 */
export const CRITIQUE_OP_KEYS = ['fix', 'move', 'lock', 'add', 'remove'] as const;
export type CritiqueOp = typeof CRITIQUE_OP_KEYS[number];

export function critiqueOpBadge(op: CritiqueOp): string {
  if (op === 'lock') return 'KEEP';
  return op === 'remove' ? 'DEL' : op.toUpperCase();
}

export const TARGET_MODEL_KEYS = ['auto', 'flux', 'qwen-image', 'sdxl-illustrious', 'novelai', 'midjourney', 'custom'] as const;
export const PROMPT_LANGUAGE_KEYS = ['auto', 'en', 'zh'] as const;
export type TargetModelPreset = typeof TARGET_MODEL_KEYS[number];
export type PromptLanguagePreference = typeof PROMPT_LANGUAGE_KEYS[number];

export interface PromptProfile {
  targetModel: TargetModelPreset;
  customModel?: string;
  promptLanguage: PromptLanguagePreference;
}

const TARGET_MODEL_LABELS: Record<TargetModelPreset, Record<BoardLocale, string>> = {
  auto: { zh: '自动', en: 'Auto' },
  flux: { zh: 'FLUX', en: 'FLUX' },
  'qwen-image': { zh: 'Qwen-Image', en: 'Qwen-Image' },
  'sdxl-illustrious': { zh: 'SDXL / Illustrious', en: 'SDXL / Illustrious' },
  novelai: { zh: 'NovelAI', en: 'NovelAI' },
  midjourney: { zh: 'Midjourney', en: 'Midjourney' },
  custom: { zh: '自定义', en: 'Custom' },
};

const TARGET_MODEL_HINTS: Record<TargetModelPreset, Record<BoardLocale, string>> = {
  auto: { zh: '沿用基底提示词的格式，或按任务选择。', en: 'Follow the base prompt format or choose one for the task.' },
  flux: { zh: '使用自然语言描述主体、空间关系、光线和材质。', en: 'Use natural language to describe subjects, spatial relationships, lighting, and materials.' },
  'qwen-image': { zh: '使用清晰的自然语言，可用中文或英文，需渲染的文字保留原文。', en: 'Use clear natural language in Chinese or English and preserve literal text to render.' },
  'sdxl-illustrious': { zh: '按检查点选择自然语言或逗号分隔标签，Illustrious 可优先使用 Danbooru 标签。', en: 'Match the checkpoint with prose or comma-separated tags. Prefer Danbooru tags for Illustrious.' },
  novelai: { zh: '优先使用逗号分隔标签，按模型版本设置强调与不需要的内容。', en: 'Prefer comma-separated tags and use emphasis and Undesired Content syntax supported by the model version.' },
  midjourney: { zh: '使用简洁的画面描述，将适用的参数放在末尾。', en: 'Use a concise visual description and place applicable parameters at the end.' },
  custom: { zh: '遵循自定义模型支持的提示词格式。', en: 'Follow the custom model’s supported prompt format.' },
};

const PROMPT_LANGUAGE_LABELS: Record<PromptLanguagePreference, Record<BoardLocale, string>> = {
  auto: { zh: '自动', en: 'Auto' },
  en: { zh: '英文', en: 'English' },
  zh: { zh: '中文', en: 'Chinese' },
};

export function targetModelLabel(preset: TargetModelPreset, locale: BoardLocale, customModel?: string): string {
  return (preset === 'custom' && customModel?.trim()) || TARGET_MODEL_LABELS[preset][locale];
}

export function targetModelSyntaxHint(preset: TargetModelPreset, locale: BoardLocale): string {
  return TARGET_MODEL_HINTS[preset][locale];
}

export function promptLanguageLabel(language: PromptLanguagePreference, locale: BoardLocale): string {
  return PROMPT_LANGUAGE_LABELS[language][locale];
}

export type CompositionGuide = 'none' | 'thirds' | 'diagonal' | 'golden';

export type VectorKind = 'light' | 'gaze' | 'direction';

export type VectorDepthHint = 'neutral' | 'toward-camera' | 'away-from-camera';

export interface VectorAnchor {
  elementId: string;
  relX: number;
  relY: number;
}

export const LIGHT_TEMP_KEYS = ['auto', 'warm', 'neutral', 'cool', 'neon'] as const;
export const LIGHT_QUALITY_KEYS = ['auto', 'soft', 'hard', 'rim'] as const;
export type LightTemp = typeof LIGHT_TEMP_KEYS[number];
export type LightQuality = typeof LIGHT_QUALITY_KEYS[number];

export const LIGHT_TEMP_COLORS: Record<Exclude<LightTemp, 'auto'>, string> = {
  warm: '#FFC66D',
  neutral: '#FFFFFF',
  cool: '#75DCEB',
  neon: '#F075E4',
};

const LIGHT_TEMP_LABELS = {
  auto: { zh: '自动', en: 'Auto' },
  warm: { zh: '暖金', en: 'Warm Gold' },
  neutral: { zh: '中性白', en: 'Neutral White' },
  cool: { zh: '冷青', en: 'Cool Cyan' },
  neon: { zh: '霓虹紫粉', en: 'Neon Magenta' },
};

const LIGHT_QUALITY_LABELS = {
  auto: { zh: '自动', en: 'Auto' },
  soft: { zh: '柔光', en: 'Soft Light' },
  hard: { zh: '硬光', en: 'Hard Light' },
  rim: { zh: '轮廓光', en: 'Rim Light' },
};

export function lightTempLabel(temp: LightTemp, locale: BoardLocale): string {
  return LIGHT_TEMP_LABELS[temp][locale];
}

export function lightQualityLabel(quality: LightQuality, locale: BoardLocale): string {
  return LIGHT_QUALITY_LABELS[quality][locale];
}

export const VECTOR_KIND_LABELS: Record<VectorKind, string> = {
  light: '主光来向',
  gaze: '视线 / 朝向',
  direction: '物体指向',
};

export const VECTOR_DEPTH_LABELS: Record<VectorDepthHint, string> = {
  neutral: '平面展开',
  'toward-camera': '冲向镜头（近大远小）',
  'away-from-camera': '远离镜头（向深处延伸）',
};

export interface BoardVector {
  id: string;
  kind: VectorKind;
  label: string;
  comment: string;
  /** 起点画布绝对坐标 [x, y] */
  from: [number, number];
  /** 终点（箭头指向）画布绝对坐标 [x, y] */
  to: [number, number];
  /** 纵深透视倾向：平面 / 冲向镜头 / 远离镜头 */
  depthHint?: VectorDepthHint;
  fromAnchor?: VectorAnchor;
  toAnchor?: VectorAnchor;
  lightTemp?: LightTemp;
  lightQuality?: LightQuality;
  lightColor?: string;
}

export type ReferenceRole = 'none' | 'background' | 'character' | 'outfit' | 'lighting' | 'style' | 'pose';

export const REFERENCE_ROLE_LABELS: Record<ReferenceRole, string> = {
  none: '无（自定义）',
  background: '背景 / 场景',
  character: '角色 / 主体',
  outfit: '服装 / 道具',
  lighting: '打光 / 光影',
  style: '风格 / 色调',
  pose: '构图 / 姿势',
};

export const REFERENCE_ROLE_SHORT_LABELS: Record<ReferenceRole, string> = {
  none: '无',
  background: '背景',
  character: '角色',
  outfit: '服装',
  lighting: '打光',
  style: '风格',
  pose: '姿势',
};

export const MAX_REFERENCE_ASSETS = 6;

export interface ReferenceAsset {
  id: string;
  code: string;
  name: string;
  imageDataUrl: string;
  naturalWidth: number;
  naturalHeight: number;
}

export interface ReferenceSourceVector {
  kind: VectorKind;
  /** 起止点均使用源图绝对像素坐标。 */
  from: [number, number];
  to: [number, number];
  depthHint?: VectorDepthHint;
}

export interface ReferenceClipBinding {
  assetId: string;
  role: ReferenceRole;
  /** 取用范围使用源图绝对像素坐标。 */
  cropBbox: BBoxXYXY;
  opacity: number;
  visible: boolean;
  sourceVector?: ReferenceSourceVector;
  sourceVectors?: ReferenceSourceVector[];
  flipX?: boolean;
  flipY?: boolean;
}

export function referenceSourceVectors(binding: Pick<ReferenceClipBinding, 'sourceVector' | 'sourceVectors'>): ReferenceSourceVector[] {
  if (binding.sourceVectors?.length) return binding.sourceVectors;
  return binding.sourceVector ? [binding.sourceVector] : [];
}

export function nextReferenceCode(existing: ReferenceAsset[]): string {
  const used = new Set(existing.map(asset => asset.code));
  const code = [...'ABCDEF'].find(candidate => !used.has(candidate));
  if (!code) throw new Error('参考素材已满');
  return code;
}

/** 评审条目解决状态 */
export type CritiqueStatus = 'open' | 'resolved';

export const CRITIQUE_STRATEGY_LABELS = {
  incremental: '增量改稿',
  'reference-remix': '参考改创',
  'iterative-restore': '迭代复原',
} as const;

export type CritiqueStrategy = keyof typeof CRITIQUE_STRATEGY_LABELS;

/** 画布尺寸规格（默认对齐 MOSS 16 倍数接口限制） */
export interface CanvasSpec {
  width: number;
  height: number;
  gridMultiple: number;
}

export const MIN_REGION_STRENGTH = 0.1;
export const MAX_REGION_STRENGTH = 2;

export function isValidRegionStrength(value: unknown): value is number {
  return typeof value === 'number' && value >= MIN_REGION_STRENGTH && value <= MAX_REGION_STRENGTH;
}

/** 构图草案中的单个元素块 */
export interface DraftElement {
  id: string;
  kind: DraftElementKind;
  /** 中文简短标签，便于在画板和语义摘要中指代 */
  label: string;
  /** 视觉外观描述（对应 MOSS items[].caption 或段落参考） */
  caption: string;
  /** 画面中需要实际渲染的文字（仅 text 角色或需要渲染文字时填写，原样保留） */
  text?: string;
  /** 左上原点绝对像素坐标 */
  bbox: BBoxXYXY;
  /** 绕框体中心顺时针旋转的角度（-180 到 180）。 */
  rotation?: number;
  /** 区域条件权重，缺省为 1。 */
  strength?: number;
  /** 主体的水平朝向，负角朝左，正角朝右。 */
  facingYaw?: number;
  /** 层级顺序（越大越靠前） */
  zIndex: number;
  /** 是否为 prompt-atelier LOCK 锁定项 */
  locked: boolean;
  reference?: ReferenceClipBinding;
}

/** 画面整体摘要与 art-spec 核心提示 */
export interface BoardSummary {
  /** 风格/类型元标签（如 poster, 3:2, vintage） */
  meta: string[];
  /** 整张画面的概括描述（对应 MOSS summary.caption） */
  caption: string;
  /** 视觉重点：第一眼看什么、哪些必须看清 */
  visualFocus: string;
  /** 体验目标：画面给人的感受 */
  feeling: string;
}

/** 单条出图差异标注 */
export interface CritiqueItem {
  id: string;
  op: CritiqueOp;
  /** 简短对象名（如「人物右手」「主标题」「背景窗户」） */
  label: string;
  /** 修改意图或保留理由 */
  comment: string;
  /** 当前产出图上的实际框位置 */
  actualBbox: BBoxXYXY;
  actualRotation?: number;
  /** 仅当 op === 'move' 时使用：用户期望移动/缩放后的目标位置 */
  targetBbox?: BBoxXYXY;
  targetRotation?: number;
  targetFacingYaw?: number;
  status: CritiqueStatus;
  referenceAssetId?: string;
  reference?: ReferenceClipBinding;
}

export const SUGGESTION_SEVERITY_KEYS = ['high', 'medium', 'low'] as const;
export const MAX_CRITIQUE_SUGGESTIONS = 20;
export type SuggestionSeverity = typeof SUGGESTION_SEVERITY_KEYS[number];

export interface CritiqueSuggestion {
  id: string;
  op: CritiqueOp;
  label: string;
  comment: string;
  actualBbox: BBoxXYXY;
  actualRotation?: number;
  targetBbox?: BBoxXYXY;
  targetRotation?: number;
  targetFacingYaw?: number;
  severity?: SuggestionSeverity;
  rationale?: string;
}

export function suggestionSeverityLabel(severity: SuggestionSeverity, locale: BoardLocale): string {
  return {
    zh: { high: '高', medium: '中', low: '低' },
    en: { high: 'High', medium: 'Medium', low: 'Low' },
  }[locale][severity];
}

export interface CritiqueSourceLora {
  name: string;
  strengthModel?: number;
  strengthClip?: number;
}

export const CRITIQUE_SOURCE_ORIGINS = ['comfyui-png', 'a1111-png', 'novelai-png', 'image-exif', 'manual', 'atelier-ai'] as const;
export type CritiqueSourceOrigin = typeof CRITIQUE_SOURCE_ORIGINS[number];

export const MAX_PREVIEW_BOXES = 64;
export const MAX_PREVIEW_VECTORS = 32;

export interface LayoutPreviewBox {
  id: string;
  label: string;
  /** 草案元素类型或评审操作类型。 */
  role: DraftElementKind | CritiqueOp;
  bbox: BBoxXYXY;
  rotation?: number;
  targetBbox?: BBoxXYXY;
}

export interface LayoutPreviewVector {
  kind: VectorKind;
  from: [number, number];
  to: [number, number];
}

export interface LayoutSnapshotPreview {
  mode: BoardMode;
  layoutRevision?: number;
  canvas: { width: number; height: number };
  boxes: LayoutPreviewBox[];
  vectors?: LayoutPreviewVector[];
  horizonY?: number;
}

export interface CritiqueSuggestionsMeta {
  basedOnOlderLayout?: boolean;
  basedOnLayoutRevision?: number;
  basedOnLayout?: LayoutSnapshotPreview;
}

export interface CritiqueSourceContext {
  source: CritiqueSourceOrigin;
  positivePrompt: string;
  negativePrompt?: string;
  model?: string;
  loras?: CritiqueSourceLora[];
  sampler?: string;
  scheduler?: string;
  steps?: number;
  cfg?: number;
  guidance?: number;
  seed?: number;
  shift?: number;
  width?: number;
  height?: number;
  /** 正向提示词是否为可解析的 MOSS JSON 布局 */
  hasMossLayout?: boolean;
  /** 标记该提示词是基于较早一版画布布局生成（AI 生成期间用户已调整布局）。 */
  basedOnOlderLayout?: boolean;
  basedOnLayoutRevision?: number;
  basedOnLayout?: LayoutSnapshotPreview;
}

export const MAX_PROMPT_HISTORY = 30;
export const MAX_PROMPT_LENGTH = 256_000;
export const MAX_PROMPT_LORAS = 64;
export const MAX_PROMPT_HISTORY_CHARS = 2_000_000;

export function countPromptCharacters({ positivePrompt, negativePrompt }:
  Pick<CritiqueSourceContext, 'positivePrompt' | 'negativePrompt'>): number {
  return positivePrompt.length + (negativePrompt?.length ?? 0);
}

export interface PromptHistoryEntry extends Omit<CritiqueSourceContext, 'hasMossLayout' | keyof CritiqueSuggestionsMeta> {
  id: string;
  round: number;
  createdAt: string;
  imageName?: string;
  note?: string;
}

/** 差异评审会话数据 */
export interface CritiqueSession {
  round: number;
  strategy?: CritiqueStrategy;
  targetImageName?: string;
  targetImageDataUrl?: string;
  imageName?: string;
  /** 底图 DataURL（内存或存档中使用；导出纯文本语义透镜时自动过滤） */
  imageDataUrl?: string;
  imageNaturalWidth?: number;
  imageNaturalHeight?: number;
  sourceContext?: CritiqueSourceContext;
  /** 仅保留提示词和生成参数，按旧到新排序。 */
  history?: PromptHistoryEntry[];
  /** 整图级别的总体反馈 */
  globalNote: string;
  items: CritiqueItem[];
  suggestions?: CritiqueSuggestion[];
  suggestionsMeta?: CritiqueSuggestionsMeta;
}

export type CritiqueState = CritiqueSession;

export function dismissCritiqueSuggestion(critique: CritiqueState, suggestionId: string): CritiqueState {
  if (!critique.suggestions?.length && critique.suggestionsMeta) return { ...critique, suggestionsMeta: undefined };
  if (!critique.suggestions?.some(suggestion => suggestion.id === suggestionId)) return critique;
  const { suggestions, ...remaining } = critique;
  const pending = suggestions.filter(suggestion => suggestion.id !== suggestionId);
  return pending.length ? { ...remaining, suggestions: pending } : { ...remaining, suggestionsMeta: undefined };
}

function acceptSuggestion(suggestion: CritiqueSuggestion, reserved: Set<string>): CritiqueItem {
  const { id: _id, severity: _severity, rationale, ...fields } = suggestion;
  let id = createId('crit');
  while (reserved.has(id)) id = createId('crit');
  reserved.add(id);
  return { ...fields, id, comment: fields.comment.trim() ? fields.comment : rationale || fields.comment, status: 'open' };
}

function critiqueIds(critique: CritiqueState): Set<string> {
  return new Set([...critique.items, ...critique.suggestions ?? []].map(item => item.id));
}

export function acceptCritiqueSuggestion(critique: CritiqueState, suggestionId: string):
  { critique: CritiqueState; acceptedItem?: CritiqueItem } {
  const suggestion = critique.suggestions?.find(item => item.id === suggestionId);
  if (!suggestion) return { critique: dismissCritiqueSuggestion(critique, suggestionId) };
  const acceptedItem = acceptSuggestion(suggestion, critiqueIds(critique));
  return { critique: { ...dismissCritiqueSuggestion(critique, suggestionId), items: [...critique.items, acceptedItem] }, acceptedItem };
}

export function acceptAllCritiqueSuggestions(critique: CritiqueState):
  { critique: CritiqueState; acceptedItems: CritiqueItem[] } {
  const { suggestions, ...remaining } = critique;
  if (!suggestions?.length) return {
    critique: critique.suggestionsMeta ? { ...critique, suggestionsMeta: undefined } : critique, acceptedItems: [],
  };
  const reserved = critiqueIds(critique);
  const acceptedItems = suggestions.map(suggestion => acceptSuggestion(suggestion, reserved));
  return { critique: { ...remaining, items: [...critique.items, ...acceptedItems], suggestionsMeta: undefined }, acceptedItems };
}

export function effectiveCritiqueStrategy(critique: CritiqueSession): CritiqueStrategy {
  if (critique.strategy === 'iterative-restore') return critique.strategy;
  if (!critique.sourceContext?.positivePrompt.trim()) return 'reference-remix';
  return critique.strategy ?? 'incremental';
}

export function hasRestoreComparison(critique: CritiqueSession): boolean {
  if (effectiveCritiqueStrategy(critique) !== 'iterative-restore' || !critique.targetImageName || !critique.imageName) return false;
  if (critique.targetImageDataUrl && critique.imageDataUrl) return critique.targetImageDataUrl !== critique.imageDataUrl;
  return critique.targetImageName !== critique.imageName;
}

export interface RegionalExportOptions {
  areaMode?: 'pixel' | 'percentage';
  includeVectors?: boolean;
}

/** Atelier Board 统一中间表示（Single Source of Truth） */
export interface AtelierBoardDocument {
  schemaVersion: '0.1';
  locale?: BoardLocale;
  promptProfile?: PromptProfile;
  mode: BoardMode;
  outputIntent: DraftOutputIntent;
  regionalOptions?: RegionalExportOptions;
  canvas: CanvasSpec;
  summary: BoardSummary;
  draftElements: DraftElement[];
  vectors?: BoardVector[];
  camera?: CameraSpec;
  sketches?: BoardSketchStroke[];
  references?: ReferenceAsset[];
  palette?: BoardPalette;
  critique: CritiqueSession;
}

export function buildLayoutSnapshotPreview(doc: AtelierBoardDocument, layoutRevision?: number): LayoutSnapshotPreview {
  const { width, height } = doc.canvas;
  const horizon = doc.camera?.horizon;
  // 兼容旧文档中的超长 ID 和标签，保证生成的预览仍能通过导入校验。
  const boxes: LayoutPreviewBox[] = doc.mode === 'draft'
    ? draftOrder(doc).filter(el => el.reference?.visible !== false && el.id.length <= 128).slice(0, MAX_PREVIEW_BOXES)
      .map(({ id, label, kind, bbox, rotation }) => ({
        id, label: label.slice(0, 500), role: kind, bbox: [...bbox], ...(rotation && { rotation }),
      }))
    : openItems(doc).filter(item => item.id.length <= 128).slice(0, MAX_PREVIEW_BOXES)
      .map(({ id, label, op, actualBbox, actualRotation, targetBbox }) => ({
        id, label: label.slice(0, 500), role: op, bbox: [...actualBbox], ...(actualRotation && { rotation: actualRotation }),
        ...(targetBbox && { targetBbox: [...targetBbox] }),
      }));
  const vectors = doc.vectors?.slice(0, MAX_PREVIEW_VECTORS).map(({ kind, from, to }): LayoutPreviewVector => ({
    kind, from: [...from], to: [...to],
  }));
  return {
    mode: doc.mode, ...(layoutRevision !== undefined && { layoutRevision }), canvas: { width, height }, boxes,
    ...(vectors?.length && { vectors }), ...(horizon?.enabled && { horizonY: horizon.y }),
  };
}

export function summarizeLayoutDiff(older: LayoutSnapshotPreview, current: LayoutSnapshotPreview, locale: BoardLocale): string {
  const english = locale === 'en';
  const parts: string[] = [];
  if (older.mode !== current.mode) {
    const modes = english ? { draft: 'Draft', critique: 'Critique' } : { draft: '草案', critique: '评审' };
    parts.push(`${english ? 'Mode' : '模式'} ${modes[older.mode]} → ${modes[current.mode]}`);
  }
  const size = ({ width, height }: LayoutSnapshotPreview['canvas']) => `${width}×${height}`;
  if (size(older.canvas) !== size(current.canvas)) {
    parts.push(`${english ? 'Canvas' : '画布'} ${size(older.canvas)} → ${size(current.canvas)}`);
  }
  const previous = new Map(older.boxes.map(box => [box.id, box]));
  let added = 0;
  let resized = 0;
  let adjusted = 0;
  let moved: { label: string; dx: number; dy: number; distance: number } | undefined;
  for (const box of current.boxes) {
    const before = previous.get(box.id);
    if (!before) { added++; continue; }
    previous.delete(box.id);
    const [x1, y1, x2, y2] = box.bbox;
    const [a1, b1, a2, b2] = before.bbox;
    const dx = (x1 + x2) / 2 - (a1 + a2) / 2;
    const dy = (y1 + y2) / 2 - (b1 + b2) / 2;
    const distance = Math.hypot(dx, dy);
    if (distance > (moved?.distance ?? 0)) moved = { label: box.label, dx, dy, distance };
    if (x2 - x1 !== a2 - a1 || y2 - y1 !== b2 - b1) resized++;
    if (box.role !== before.role || (box.rotation ?? 0) !== (before.rotation ?? 0)
      || !equalLayoutValues(box.targetBbox, before.targetBbox)) adjusted++;
  }
  if (moved) {
    const label = moved.label.replace(/\s+/g, ' ').trim().slice(0, 48) || (english ? 'Box' : '框体');
    const direction = (delta: number, positive: string, negative: string) => {
      const pixels = Number(delta.toFixed(2)) || delta;
      const signed = `${pixels > 0 ? '+' : ''}${pixels}px`;
      const side = delta > 0 ? positive : negative;
      return english ? `${signed} ${side}` : `向${side}移动 ${signed}`;
    };
    const movement = [
      moved.dx && direction(moved.dx, english ? 'right' : '右', english ? 'left' : '左'),
      moved.dy && direction(moved.dy, english ? 'down' : '下', english ? 'up' : '上'),
    ].filter(Boolean).join(english ? ', ' : '、');
    parts.push(english ? `Moved "${label}" ${movement}` : `“${label}” ${movement}`);
  }
  const counts = [
    [added, 'Added', '新增'], [previous.size, 'Removed', '移除'],
    [resized, 'Resized', '缩放'], [adjusted, 'Adjusted', '调整'],
  ] as const;
  for (const [count, en, zh] of counts) {
    if (count) parts.push(english ? `${en} ${count} ${count === 1 ? 'box' : 'boxes'}` : `${zh} ${count} 个框`);
  }
  if (!equalLayoutValues(older.vectors ?? [], current.vectors ?? [])) parts.push(english ? 'Arrows changed' : '箭头有变动');
  if (older.horizonY !== current.horizonY) parts.push(english ? 'Horizon changed' : '视平线有变动');
  return parts.join(english ? ' · ' : '；') || (english ? 'Layout unchanged' : '构图无变化');
}

export function extractLayoutSnapshot(doc: AtelierBoardDocument) {
  const { width, height, gridMultiple } = doc.canvas;
  const { imageDataUrl, targetImageDataUrl, strategy, items } = doc.critique;
  return {
    mode: doc.mode,
    canvas: { width, height, gridMultiple },
    draftElements: doc.draftElements,
    vectors: doc.vectors ?? [],
    sketches: doc.sketches ?? [],
    camera: doc.camera,
    palette: doc.palette,
    references: doc.references ?? [],
    summary: doc.summary,
    outputIntent: doc.outputIntent,
    critique: { imageDataUrl, targetImageDataUrl, strategy, items },
  };
}

function equalLayoutValues(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => equalLayoutValues(value, right[index]));
  }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const leftFields = left as Record<string, unknown>;
  const rightFields = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftFields).filter(key => leftFields[key] !== undefined);
  const rightKeys = Object.keys(rightFields).filter(key => rightFields[key] !== undefined);
  return leftKeys.length === rightKeys.length
    && leftKeys.every(key => Object.hasOwn(rightFields, key) && equalLayoutValues(leftFields[key], rightFields[key]));
}

export function matchesLayoutSnapshotPreview(doc: AtelierBoardDocument, preview: LayoutSnapshotPreview): boolean {
  return equalLayoutValues(buildLayoutSnapshotPreview(doc, preview.layoutRevision), preview);
}

export function hasLayoutChanged(previous: AtelierBoardDocument, next: AtelierBoardDocument): boolean {
  return !equalLayoutValues(extractLayoutSnapshot(previous), extractLayoutSnapshot(next));
}

export function mergeRemotePromptIntoLocalLayout(
  localDoc: AtelierBoardDocument, remoteDoc: AtelierBoardDocument, baseDoc?: AtelierBoardDocument, baseLayoutRevision?: number,
): AtelierBoardDocument {
  const local = localDoc.critique;
  const base = (baseDoc ?? localDoc).critique;
  const { sourceContext, history, round, suggestions, suggestionsMeta } = remoteDoc.critique;
  const sourceChanged = !equalLayoutValues(base.sourceContext, sourceContext);
  const suggestionsChanged = !equalLayoutValues(base.suggestions, suggestions) || !equalLayoutValues(base.suggestionsMeta, suggestionsMeta);
  const needsPreview = (sourceChanged && sourceContext && !sourceContext.basedOnLayout)
    || (suggestionsChanged && suggestions?.length && !suggestionsMeta?.basedOnLayout);
  const preview = needsPreview && baseDoc ? buildLayoutSnapshotPreview(baseDoc, baseLayoutRevision) : undefined;
  const mergedSuggestions = baseDoc && suggestionsChanged
    ? scaleCritiqueSuggestions(suggestions, remoteDoc.canvas, localDoc.canvas) : suggestions;
  return {
    ...localDoc,
    critique: {
      ...local,
      ...(sourceChanged && { sourceContext: sourceContext && {
        ...sourceContext, basedOnOlderLayout: true,
        basedOnLayoutRevision: sourceContext.basedOnLayoutRevision ?? baseLayoutRevision,
        basedOnLayout: sourceContext.basedOnLayout ?? preview,
      } }),
      ...(!equalLayoutValues(base.history, history) && { history }),
      ...(base.round !== round && { round }),
      ...(suggestionsChanged && { suggestions: mergedSuggestions, suggestionsMeta: mergedSuggestions?.length ? {
        ...suggestionsMeta, basedOnOlderLayout: true,
        basedOnLayoutRevision: suggestionsMeta?.basedOnLayoutRevision ?? baseLayoutRevision,
        basedOnLayout: suggestionsMeta?.basedOnLayout ?? preview,
      } : undefined }),
    },
  };
}

/** 对齐 prompt-atelier art-spec.md 的 MOSS 16 倍数画幅预设 */
export interface CanvasPreset {
  id: string;
  name: string;
  ratio: string;
  width: number;
  height: number;
  hint: string;
}

export const CANVAS_PRESETS: CanvasPreset[] = [
  { id: 'portrait-2-3', name: '竖幅 2:3', ratio: '2:3', width: 1024, height: 1536, hint: '站立全身/半身/人物特写' },
  { id: 'landscape-3-2', name: '横幅 3:2', ratio: '3:2', width: 1536, height: 1024, hint: '双人/环境/海报横版' },
  { id: 'square-1-1', name: '方幅 1:1', ratio: '1:1', width: 1024, height: 1024, hint: '均衡构图/封面' },
  { id: 'slim-9-16', name: '竖幅 9:16', ratio: '9:16', width: 864, height: 1536, hint: '纵向主体/上下留白海报' },
  { id: 'wide-21-9', name: '超宽 21:9', ratio: '21:9', width: 1536, height: 656, hint: '电影感宽银幕/环境展开' },
];

const VECTOR_KIND_EN: Record<VectorKind, string> = { light: 'Key Light', gaze: 'Gaze', direction: 'Direction' };
const VECTOR_KIND_ZH: Record<VectorKind, string> = { light: '主光', gaze: '视线', direction: '物体指向' };
const VECTOR_DEPTH_EN: Record<VectorDepthHint, string> = {
  neutral: 'Flat / Planar', 'toward-camera': 'Toward Camera', 'away-from-camera': 'Away from Camera',
};
const VECTOR_DEPTH_ZH: Record<VectorDepthHint, string> = {
  neutral: '平面', 'toward-camera': '冲向镜头', 'away-from-camera': '远离镜头',
};
const REFERENCE_ROLE_EN: Record<ReferenceRole, string> = {
  none: 'None (Custom)', background: 'Background / Scene', character: 'Character / Subject',
  outfit: 'Outfit / Props', lighting: 'Lighting / Shadows', style: 'Style / Palette', pose: 'Pose / Framing',
};
const REFERENCE_ROLE_SHORT_EN: Record<ReferenceRole, string> = {
  none: 'None', background: 'Background', character: 'Character', outfit: 'Outfit', lighting: 'Lighting', style: 'Style', pose: 'Pose',
};
const CRITIQUE_STRATEGY_EN: Record<CritiqueStrategy, string> = {
  incremental: 'Incremental Edit', 'reference-remix': 'Reference Remix', 'iterative-restore': 'Iterative Restore',
};
const DRAFT_KIND_EN: Record<DraftElementKind, string> = { subject: 'Subject', region: 'Region', text: 'Text', foreground: 'Accent' };
const DRAFT_KIND_ZH: Record<DraftElementKind, string> = { subject: '主体', region: '区域', text: '文字', foreground: '装饰' };
const CRITIQUE_OP_EN: Record<CritiqueOp, string> = { fix: 'Fix', add: 'Add', move: 'Move', lock: 'Keep', remove: 'Remove' };
const CRITIQUE_OP_ZH: Record<CritiqueOp, string> = { fix: '修正', add: '新增', move: '移动', lock: '保留', remove: '移除' };
const CANVAS_PRESET_EN: Record<string, [name: string, hint: string]> = {
  'portrait-2-3': ['Portrait 2:3', 'Full-body portraits, half-body shots, and close-ups'],
  'landscape-3-2': ['Landscape 3:2', 'Pairs, environments, and landscape posters'],
  'square-1-1': ['Square 1:1', 'Balanced compositions and covers'],
  'slim-9-16': ['Portrait 9:16', 'Tall subjects and posters with space above and below'],
  'wide-21-9': ['Ultrawide 21:9', 'Cinematic framing and wide environments'],
};

export function vectorKindLabel(kind: VectorKind, locale: BoardLocale): string {
  return (locale === 'en' ? VECTOR_KIND_EN : VECTOR_KIND_ZH)[kind];
}

export function vectorDepthLabel(depth: VectorDepthHint, locale: BoardLocale): string {
  return (locale === 'en' ? VECTOR_DEPTH_EN : VECTOR_DEPTH_ZH)[depth];
}

export function referenceRoleLabel(role: ReferenceRole, locale: BoardLocale): string {
  return (locale === 'en' ? REFERENCE_ROLE_EN : REFERENCE_ROLE_LABELS)[role];
}

export function referenceRoleShortLabel(role: ReferenceRole, locale: BoardLocale): string {
  return (locale === 'en' ? REFERENCE_ROLE_SHORT_EN : REFERENCE_ROLE_SHORT_LABELS)[role];
}

export function critiqueStrategyLabel(strategy: CritiqueStrategy, locale: BoardLocale): string {
  return (locale === 'en' ? CRITIQUE_STRATEGY_EN : CRITIQUE_STRATEGY_LABELS)[strategy];
}

export function draftKindLabel(kind: DraftElementKind, locale: BoardLocale): string {
  return (locale === 'en' ? DRAFT_KIND_EN : DRAFT_KIND_ZH)[kind];
}

export function critiqueOpLabel(op: CritiqueOp, locale: BoardLocale): string {
  return (locale === 'en' ? CRITIQUE_OP_EN : CRITIQUE_OP_ZH)[op];
}

export function canvasPresetName(preset: CanvasPreset, locale: BoardLocale): string {
  return locale === 'en' ? CANVAS_PRESET_EN[preset.id]?.[0] ?? preset.name : preset.name;
}

export function canvasPresetHint(preset: CanvasPreset, locale: BoardLocale): string {
  return locale === 'en' ? CANVAS_PRESET_EN[preset.id]?.[1] ?? preset.hint : preset.hint;
}

/** 创建空白初始文档 */
export function createInitialDocument(preset: CanvasPreset = CANVAS_PRESETS[1], locale?: BoardLocale): AtelierBoardDocument {
  return {
    schemaVersion: '0.1',
    ...(locale ? { locale } : {}),
    mode: 'draft',
    outputIntent: 'spatial-discussion',
    canvas: {
      width: preset.width,
      height: preset.height,
      gridMultiple: 16,
    },
    summary: {
      meta: [preset.ratio],
      caption: '',
      visualFocus: '',
      feeling: '',
    },
    draftElements: [],
    vectors: [],
    references: [],
    critique: {
      round: 1,
      globalNote: '',
      items: [],
    },
  };
}

/** 生成轻量唯一 ID */
export function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 草案编号按从后到前的图层顺序，同层级保留原始顺序。 */
export function draftOrder(doc: AtelierBoardDocument): DraftElement[] {
  return [...doc.draftElements].sort((a, b) => a.zIndex - b.zIndex);
}

/** 评审编号仅分配给未解决条目，保留原始顺序。 */
export function openItems(doc: AtelierBoardDocument): CritiqueItem[] {
  return doc.critique.items.filter(item => item.status === 'open');
}

export function resolveOpenItems(items: CritiqueItem[]): CritiqueItem[] {
  return items.map(item => item.status === 'open' ? { ...item, status: 'resolved' } : item);
}

/** 按网格步长吸附数值 */
export function snapValue(value: number, step: number): number {
  if (step <= 1) return Math.round(value);
  return Math.round(value / step) * step;
}

/** 规范化边界框，确保 x1 <= x2 且 y1 <= y2 */
export function normalizeBBox(bbox: BBoxXYXY): BBoxXYXY {
  const [x1, y1, x2, y2] = bbox;
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

export function normalizeRotation(angle = 0): number {
  if (!Number.isFinite(angle)) return 0;
  const turn = angle % 360;
  const normalized = turn <= -180 ? turn + 360 : turn > 180 ? turn - 360 : turn;
  return Math.abs(normalized) < 1e-6 ? 0 : normalized;
}

export function isValidRotation(angle: unknown): boolean {
  return typeof angle === 'number' && Number.isFinite(angle) && angle >= -180 && angle <= 180;
}

/** 旋转后四个角点的轴对齐外接矩形。 */
export function rotatedBBoxBounds(bbox: BBoxXYXY, rotation?: number): BBoxXYXY {
  const bounds = normalizeBBox(bbox);
  const angle = Math.abs(normalizeRotation(rotation));
  if (angle === 0 || angle === 180) return bounds;
  const [x1, y1, x2, y2] = bounds;
  const halfWidth = (x2 - x1) / 2;
  const halfHeight = (y2 - y1) / 2;
  const cx = x1 + halfWidth;
  const cy = y1 + halfHeight;
  const rad = angle * Math.PI / 180;
  const cos = angle === 90 ? 0 : Math.abs(Math.cos(rad));
  const sin = Math.sin(rad);
  const dx = cos * halfWidth + sin * halfHeight;
  const dy = sin * halfWidth + cos * halfHeight;
  return [cx - dx, cy - dy, cx + dx, cy + dy];
}

/** 将边界框限制在画布范围内 */
export function clampBBox(bbox: BBoxXYXY, width: number, height: number): BBoxXYXY {
  const [x1, y1, x2, y2] = normalizeBBox(bbox);
  return [
    Math.max(0, Math.min(width, x1)),
    Math.max(0, Math.min(height, y1)),
    Math.max(0, Math.min(width, x2)),
    Math.max(0, Math.min(height, y2)),
  ];
}

export function scaleBBox(bbox: BBoxXYXY, fromCanvas: Pick<CanvasSpec, 'width' | 'height'>, toCanvas: Pick<CanvasSpec, 'width' | 'height'>): BBoxXYXY {
  const { width, height } = toCanvas;
  const scaleX = width / fromCanvas.width;
  const scaleY = height / fromCanvas.height;
  const [left, top, right, bottom] = clampBBox([
    bbox[0] * scaleX, bbox[1] * scaleY, bbox[2] * scaleX, bbox[3] * scaleY,
  ], width, height);
  const x = Math.min(left, width - 1);
  const y = Math.min(top, height - 1);
  return [x, y, Math.max(x + 1, right), Math.max(y + 1, bottom)];
}

export function isBBoxWithinCanvas(box: BBoxXYXY, { width, height }: Pick<CanvasSpec, 'width' | 'height'>): boolean {
  const [x1, y1, x2, y2] = box;
  return x1 >= 0 && y1 >= 0 && x2 <= width && y2 <= height && x2 > x1 && y2 > y1;
}

export function scaleCritiqueItems(
  items: CritiqueItem[],
  fromCanvas: Pick<CanvasSpec, 'width' | 'height'>,
  toCanvas: Pick<CanvasSpec, 'width' | 'height'>,
): CritiqueItem[] {
  if (fromCanvas.width === toCanvas.width && fromCanvas.height === toCanvas.height) return items;
  return items.map(item => ({
    ...item,
    actualBbox: ensureCritiqueBoxSpan(scaleCritiqueBox(item.actualBbox, fromCanvas, toCanvas), toCanvas),
    ...(item.targetBbox && { targetBbox: ensureCritiqueBoxSpan(scaleCritiqueBox(item.targetBbox, fromCanvas, toCanvas), toCanvas) }),
  }));
}

function scaleCritiqueBox(
  [x1, y1, x2, y2]: BBoxXYXY,
  fromCanvas: Pick<CanvasSpec, 'width' | 'height'>,
  toCanvas: Pick<CanvasSpec, 'width' | 'height'>,
): BBoxXYXY {
  return [...scalePoint([x1, y1], fromCanvas, toCanvas), ...scalePoint([x2, y2], fromCanvas, toCanvas)];
}

function ensureCritiqueBoxSpan(
  [left, top, right, bottom]: BBoxXYXY, toCanvas: Pick<CanvasSpec, 'width' | 'height'>,
): BBoxXYXY {
  // 保留有效的亚像素框，仅在裁剪或舍入导致重合时补足跨度。
  const minWidth = Math.min(1, toCanvas.width);
  const minHeight = Math.min(1, toCanvas.height);
  const x = right > left ? left : Math.min(left, toCanvas.width - minWidth);
  const y = bottom > top ? top : Math.min(top, toCanvas.height - minHeight);
  return [x, y, right > left ? right : x + minWidth, bottom > top ? bottom : y + minHeight];
}

export function scaleCritiqueSuggestions(
  suggestions: CritiqueSuggestion[] | undefined,
  fromCanvas: Pick<CanvasSpec, 'width' | 'height'>, toCanvas: Pick<CanvasSpec, 'width' | 'height'>,
): CritiqueSuggestion[] | undefined {
  if (!suggestions || (fromCanvas.width === toCanvas.width && fromCanvas.height === toCanvas.height)) return suggestions;
  const scale = (box: BBoxXYXY) => {
    const scaled = scaleCritiqueBox(box, fromCanvas, toCanvas);
    return isBBoxWithinCanvas(box, fromCanvas) ? ensureCritiqueBoxSpan(scaled, toCanvas) : scaled;
  };
  const result = suggestions.flatMap(suggestion => {
    const actualBbox = scale(suggestion.actualBbox);
    const targetBbox = suggestion.targetBbox && scale(suggestion.targetBbox);
    if (!isBBoxWithinCanvas(actualBbox, toCanvas)
      || (suggestion.op === 'move' && (!targetBbox || !isBBoxWithinCanvas(targetBbox, toCanvas)))) return [];
    return [{ ...suggestion, actualBbox, ...(targetBbox && { targetBbox }) }];
  });
  return result.length ? result : undefined;
}

/** 将两维坐标限制在画布范围内。 */
export function clampPoint(point: BoardVector['from'], width: number, height: number): BoardVector['from'] {
  return [Math.max(0, Math.min(width, point[0])), Math.max(0, Math.min(height, point[1]))];
}

export function scalePoint(
  point: BoardVector['from'],
  fromCanvas: Pick<CanvasSpec, 'width' | 'height'>,
  toCanvas: Pick<CanvasSpec, 'width' | 'height'>,
): BoardVector['from'] {
  const { width, height } = toCanvas;
  return clampPoint([point[0] * (width / fromCanvas.width), point[1] * (height / fromCanvas.height)], width, height);
}

export function scaleVector(
  vector: BoardVector,
  fromCanvas: Pick<CanvasSpec, 'width' | 'height'>,
  toCanvas: Pick<CanvasSpec, 'width' | 'height'>,
): BoardVector {
  return {
    ...vector,
    from: scalePoint(vector.from, fromCanvas, toCanvas),
    to: scalePoint(vector.to, fromCanvas, toCanvas),
  };
}

/** 计算边界框的面积占比（0~1） */
export function getAreaRatio(bbox: BBoxXYXY, width: number, height: number): number {
  const [x1, y1, x2, y2] = normalizeBBox(bbox);
  const total = width * height;
  if (total <= 0) return 0;
  return Math.max(0, (x2 - x1) * (y2 - y1)) / total;
}

function describePointPosition(point: BoardVector['from'], width: number, height: number, locale: BoardLocale): string {
  const x = point[0] / Math.max(1, width);
  const y = point[1] / Math.max(1, height);
  if (locale === 'en') {
    const horizontal = x < 0.36 ? 'left' : x > 0.64 ? 'right' : '';
    const vertical = y < 0.36 ? 'top' : y > 0.64 ? 'bottom' : '';
    return [vertical, horizontal].filter(Boolean).join('-') || 'center';
  }
  const horizontal = x < 0.36 ? '左' : x > 0.64 ? '右' : '';
  const vertical = y < 0.36 ? '上' : y > 0.64 ? '下' : '';
  if (!horizontal && !vertical) return '中央';
  if (!horizontal) return `偏${vertical}居中`;
  return `偏${horizontal}${vertical || '中部'}`;
}

/** 将绝对坐标框转为直观的中文方位描述，供纯画面讨论语义透镜使用 */
export function describeSpatialPosition(bbox: BBoxXYXY, width: number, height: number, locale: BoardLocale = 'zh'): string {
  const [x1, y1, x2, y2] = normalizeBBox(bbox);
  const pos = describePointPosition([(x1 + x2) / 2, (y1 + y2) / 2], width, height, locale);

  const areaPct = Math.round(getAreaRatio(bbox, width, height) * 100);
  const wPct = Math.round(((x2 - x1) / Math.max(1, width)) * 100);
  const hPct = Math.round(((y2 - y1) / Math.max(1, height)) * 100);

  return locale === 'en' ? `${pos} (~${wPct}% width × ~${hPct}% height, ~${areaPct}% area)`
    : `画面${pos}（宽约 ${wPct}% × 高约 ${hPct}%，面积占 ${areaPct}%）`;
}

const VECTOR_DIRECTIONS = ['向右', '斜向右下', '向下', '斜向左下', '向左', '斜向左上', '向上', '斜向右上'];
const VECTOR_DIRECTIONS_EN = ['right', 'down-right', 'down', 'down-left', 'left', 'up-left', 'up', 'up-right'];

/** 描述箭头两端在画面中的位置、平面方向、跨度与纵深。 */
export function describeVectorDirection(
  vector: Pick<BoardVector, 'from' | 'to' | 'depthHint'>, width: number, height: number, locale: BoardLocale = 'zh',
): string {
  const { from, to, depthHint } = vector;
  const start = describePointPosition(from, width, height, locale);
  const end = describePointPosition(to, width, height, locale);
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  const octant = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  const direction = length ? VECTOR_DIRECTIONS[(octant + 8) % 8] : '起止点重合';
  const span = Math.round(length / Math.max(1, Math.hypot(width, height)) * 100);
  if (locale === 'en') {
    const direction = length ? VECTOR_DIRECTIONS_EN[(octant + 8) % 8] : 'coincident endpoints';
    const depth = depthHint && depthHint !== 'neutral' ? ` · ${vectorDepthLabel(depthHint, locale).toLowerCase()}` : '';
    return `from ${start} to ${end} (${direction}, ~${span}% span)${depth}`;
  }
  const depth = depthHint && depthHint !== 'neutral' ? `，纵深倾向：${VECTOR_DEPTH_LABELS[depthHint]}` : '';
  return `从画面${start}指向${end}（${direction}，跨度约 ${span}%）${depth}`;
}

export const MAX_CANVAS_EDGE = 8192;
export const MAX_CANVAS_PIXELS = 64 * 1024 * 1024;

export function isValidCanvasSize(width: number, height: number): boolean {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height)
    && width > 0 && height > 0 && width <= MAX_CANVAS_EDGE && height <= MAX_CANVAS_EDGE
    && width * height <= MAX_CANVAS_PIXELS;
}

export const CANVAS_SIZE_ERROR = '画幅宽高必须为正整数，边长不得超过 8192 像素，总像素不得超过 64 Mi 像素';

export function canvasSizeError(locale: BoardLocale): string {
  return locale === 'en'
    ? 'Canvas width and height must be positive integers, each at most 8192 pixels, with at most 64 Mi pixels total.'
    : CANVAS_SIZE_ERROR;
}
