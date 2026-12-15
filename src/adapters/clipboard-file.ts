import { normalizeLocaleTag } from '../i18n/schema';
import { translator } from '../i18n';
import { draftKinds } from '../canvas/geometry';
import { normalizeHexColor } from '../core/palette';
import { fitsPromptHistoryEntry } from '../core/prompt-history';
import {
  CRITIQUE_OP_KEYS, CRITIQUE_SOURCE_ORIGINS, TARGET_MODEL_KEYS, PROMPT_LANGUAGE_KEYS, isValidRegionStrength,
  canvasSizeError, isValidCanvasSize, isValidRotation, rotatedBBoxBounds, CRITIQUE_STRATEGY_LABELS, MAX_REFERENCE_ASSETS, REFERENCE_ROLE_LABELS, VECTOR_DEPTH_LABELS, VECTOR_KIND_LABELS,
  countPromptCharacters, MAX_PROMPT_HISTORY_CHARS, MAX_PROMPT_LORAS,
  SHOT_SIZE_KEYS, CAMERA_ANGLE_KEYS, LENS_FEEL_KEYS, DOF_MODE_KEYS, SKETCH_KIND_KEYS, LIGHT_TEMP_KEYS, LIGHT_QUALITY_KEYS,
  MAX_SKETCH_STROKES, MAX_SKETCH_POINTS, isValidUnitRatio, isValidHorizonRoll, isValidFacingYaw, normalizeFacingYaw, isValidHexColor,
  type CameraSpec, type HorizonSpec, type VectorAnchor, type BoardSketchStroke,
  resolveBoardLocale, type BoardLocale, type AtelierBoardDocument, type BBoxXYXY, type ReferenceAsset, type ReferenceClipBinding,
  type CritiqueSourceContext, type PromptHistoryEntry,
  PALETTE_KEY_KEYS, PALETTE_SATURATION_KEYS, PALETTE_ROLE_KEYS, MAX_PALETTE_SWATCHES, isValidSwatchWeight, isBBoxWithinCanvas,
  SUGGESTION_SEVERITY_KEYS, MAX_CRITIQUE_SUGGESTIONS, MAX_PREVIEW_BOXES, MAX_PREVIEW_VECTORS,
  type CritiqueSuggestionsMeta, type LayoutPreviewBox, type LayoutPreviewVector, type LayoutSnapshotPreview,
} from '../core/schema';
import type { HarnessPayload, HarnessPort, HostDownload } from './port';

export function downloadFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function record(value: unknown, t = translator('zh')): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(t('invalidProject'));
  return value as Record<string, unknown>;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function positiveInteger(value: unknown) {
  return finite(value) && Number.isSafeInteger(value) && value > 0;
}

type PromptFields = Omit<CritiqueSourceContext, 'hasMossLayout' | keyof CritiqueSuggestionsMeta>;

const promptKeys = [
  'source', 'positivePrompt', 'negativePrompt', 'model', 'sampler', 'scheduler',
  'steps', 'cfg', 'guidance', 'seed', 'shift', 'width', 'height',
] as const;
const loraKeys = ['name', 'strengthModel', 'strengthClip'] as const;
const historyKeys = ['id', 'createdAt', 'round', 'imageName', 'note'] as const;

function pickFields<T extends object, K extends keyof T>(input: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]])) as Pick<T, K>;
}

function cleanPromptFields(context: PromptFields): PromptFields {
  return {
    ...pickFields(context, promptKeys),
    ...(context.loras && { loras: context.loras.map(lora => pickFields(lora, loraKeys)) }),
  };
}

function validPromptFields(context: Record<string, unknown>): context is Record<string, unknown> & PromptFields {
  return CRITIQUE_SOURCE_ORIGINS.some(source => source === context.source)
    && typeof context.positivePrompt === 'string'
    && ['negativePrompt', 'model', 'sampler', 'scheduler'].every(key => context[key] === undefined || typeof context[key] === 'string')
    && ['steps', 'cfg', 'guidance', 'seed', 'shift'].every(key => context[key] === undefined || finite(context[key]))
    && ['width', 'height'].every(key => context[key] === undefined || positiveInteger(context[key]))
    && (context.loras === undefined || (Array.isArray(context.loras) && context.loras.every(value => {
      const lora = record(value);
      return typeof lora.name === 'string'
        && ['strengthModel', 'strengthClip'].every(key => lora[key] === undefined || finite(lora[key]));
    })));
}

function parseSourceContext(value: unknown, t: ReturnType<typeof translator>): CritiqueSourceContext {
  const context = record(value, t);
  if (!validPromptFields(context) || (context.hasMossLayout !== undefined && typeof context.hasMossLayout !== 'boolean')) {
    throw new Error(t('invalidSource'));
  }
  return {
    ...cleanPromptFields(context),
    ...(context.hasMossLayout !== undefined && { hasMossLayout: context.hasMossLayout }),
    ...parseLayoutProvenance(context, t, 'invalidSource'),
  };
}

function validHistoryEntry(entry: Record<string, unknown>): entry is Record<string, unknown> & PromptHistoryEntry {
  return (!Array.isArray(entry.loras) || entry.loras.length <= MAX_PROMPT_LORAS)
    && validPromptFields(entry) && fitsPromptHistoryEntry(entry)
    && typeof entry.id === 'string' && entry.id.trim().length > 0
    && typeof entry.createdAt === 'string' && entry.createdAt.trim().length > 0
    && positiveInteger(entry.round) && !Object.hasOwn(entry, 'imageDataUrl')
    && ['imageName', 'note'].every(key => entry[key] === undefined || typeof entry[key] === 'string');
}

function parseHistory(value: unknown, t: ReturnType<typeof translator>): PromptHistoryEntry[] {
  if (!Array.isArray(value) || value.length > 50) throw new Error(t('invalidProjectFields'));
  const ids = new Set<string>();
  let characters = 0;
  return value.map(raw => {
    const entry = record(raw, t);
    if (!validHistoryEntry(entry) || ids.has(entry.id)) throw new Error(t('invalidProjectFields'));
    ids.add(entry.id);
    characters += countPromptCharacters(entry);
    if (characters > MAX_PROMPT_HISTORY_CHARS) throw new Error(t('invalidProjectFields'));
    return { ...cleanPromptFields(entry), ...pickFields<PromptHistoryEntry, typeof historyKeys[number]>(entry, historyKeys) };
  });
}

function validPromptProfile(profile: Record<string, unknown>) {
  return TARGET_MODEL_KEYS.some(model => model === profile.targetModel)
    && PROMPT_LANGUAGE_KEYS.some(language => language === profile.promptLanguage)
    && (profile.customPromptLanguage === undefined || (typeof profile.customPromptLanguage === 'string' && profile.customPromptLanguage.length <= 80))
    && (profile.customModel === undefined || (typeof profile.customModel === 'string' && profile.customModel.length <= 120));
}

function strings(value: Record<string, unknown>, keys: string[]) {
  return keys.every(key => typeof value[key] === 'string');
}

function bbox(value: unknown): value is BBoxXYXY {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(finite)) return false;
  const [x1, y1, x2, y2] = value;
  return x2 > x1 && y2 > y1 && Number.isFinite(x2 - x1) && Number.isFinite(y2 - y1)
    && Number.isFinite((x1 + x2) / 2) && Number.isFinite((y1 + y2) / 2);
}

function invalidBoxRotation(box: unknown, angle: unknown): boolean {
  return angle !== undefined && (!isValidRotation(angle)
    || (bbox(box) && !rotatedBBoxBounds(box, angle as number).every(finite)));
}

function point(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(finite);
}

function uniqueIds(items: Record<string, unknown>[]) {
  return new Set(items.map(item => item.id)).size === items.length;
}

function validImage(value: unknown, pngOnly = false) {
  if (typeof value !== 'string') return false;
  const comma = value.indexOf(',');
  if (comma < 0) return false;
  const header = value.slice(0, comma);
  const payload = value.slice(comma + 1);
  try {
    if (!pngOnly && /^data:image\/svg\+xml(?:;charset=utf-8)?$/i.test(header)) {
      return decodeURIComponent(payload).trim().length > 0;
    }
    if (pngOnly ? header !== 'data:image/png;base64'
      : !/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml|bmp|avif);base64$/i.test(header)) return false;
    const encoded = payload.replace(/[ \t\r\n\f]/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1
      || (encoded.endsWith('=') && encoded.length % 4 !== 0)) return false;
    const head = atob(encoded.slice(0, 12));
    return head.length > 0 && (!/^data:image\/png;/i.test(header) || head.startsWith('\x89PNG\r\n\x1a\n'));
  } catch {
    return false;
  }
}

function parseReferences(value: unknown, t: ReturnType<typeof translator>): ReferenceAsset[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_REFERENCE_ASSETS) {
    throw new Error(t('invalidReferenceArray', MAX_REFERENCE_ASSETS));
  }
  const assets = value.map(entry => record(entry, t));
  if (!uniqueIds(assets) || new Set(assets.map(asset => asset.code)).size !== assets.length
    || assets.some(({ id, code, name, imageDataUrl, naturalWidth, naturalHeight }) =>
      typeof id !== 'string' || typeof name !== 'string'
      || typeof code !== 'string' || code.length !== 1 || !/^[A-F]$/.test(code)
      || !validImage(imageDataUrl)
      || !positiveInteger(naturalWidth) || !positiveInteger(naturalHeight))) {
    throw new Error(t('invalidReferences'));
  }
  return assets.map(asset =>
    pickFields(asset, ['id', 'code', 'name', 'imageDataUrl', 'naturalWidth', 'naturalHeight'])) as unknown as ReferenceAsset[];
}

function validSourceVector(value: unknown, { naturalWidth, naturalHeight }: ReferenceAsset) {
  const { kind, from, to, depthHint } = record(value);
  return typeof kind === 'string' && Object.hasOwn(VECTOR_KIND_LABELS, kind)
    && (depthHint === undefined || (typeof depthHint === 'string' && Object.hasOwn(VECTOR_DEPTH_LABELS, depthHint)))
    && point(from) && point(to) && (from[0] !== to[0] || from[1] !== to[1])
    && [from, to].every(([x, y]) => x >= 0 && x <= naturalWidth && y >= 0 && y <= naturalHeight);
}

function validReferenceBinding(value: unknown, assets: Map<string, ReferenceAsset>): value is ReferenceClipBinding {
  const { assetId, role, cropBbox, opacity, visible, sourceVector, sourceVectors, flipX, flipY } = record(value);
  const asset = typeof assetId === 'string' ? assets.get(assetId) : undefined;
  if (!asset || typeof role !== 'string' || !Object.hasOwn(REFERENCE_ROLE_LABELS, role) || !bbox(cropBbox)
    || !finite(opacity) || opacity < 0 || opacity > 1 || typeof visible !== 'boolean') {
    return false;
  }
  const [x1, y1, x2, y2] = cropBbox;
  return x1 >= 0 && y1 >= 0 && x2 > x1 && y2 > y1 && x2 <= asset.naturalWidth && y2 <= asset.naturalHeight
    && (flipX === undefined || typeof flipX === 'boolean')
    && (flipY === undefined || typeof flipY === 'boolean')
    && (sourceVector === undefined || validSourceVector(sourceVector, asset))
    && (sourceVectors === undefined || (Array.isArray(sourceVectors) && sourceVectors.every(vector => validSourceVector(vector, asset))));
}

function cleanReferenceBinding(reference: ReferenceClipBinding): ReferenceClipBinding {
  const sourceKeys = ['kind', 'from', 'to', 'depthHint'] as const;
  return {
    ...pickFields(reference, ['assetId', 'role', 'cropBbox', 'opacity', 'visible', 'flipX', 'flipY']),
    ...(reference.sourceVector && { sourceVector: pickFields(reference.sourceVector, sourceKeys) }),
    ...(reference.sourceVectors && { sourceVectors: reference.sourceVectors.map(vector => pickFields(vector, sourceKeys)) }),
  };
}

function enumValue<T extends string>(keys: readonly T[], value: unknown): value is T {
  return keys.some(key => key === value);
}

function nonemptyId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validLayoutRevision(value: unknown): value is number {
  return finite(value) && Number.isSafeInteger(value) && value >= 0;
}

const previewBoxRoles = [...Object.keys(draftKinds) as (keyof typeof draftKinds)[], ...CRITIQUE_OP_KEYS];
const previewVectorKinds = Object.keys(VECTOR_KIND_LABELS) as (keyof typeof VECTOR_KIND_LABELS)[];

function parseLayoutSnapshotPreview(value: unknown, t: ReturnType<typeof translator>): LayoutSnapshotPreview {
  const { mode, layoutRevision, canvas, boxes, vectors, horizonY } = record(value, t);
  const { width, height } = record(canvas, t);
  if ((mode !== 'draft' && mode !== 'critique') || (layoutRevision !== undefined && !validLayoutRevision(layoutRevision))
    || !finite(width) || !finite(height) || !isValidCanvasSize(width, height)
    || !Array.isArray(boxes) || boxes.length > MAX_PREVIEW_BOXES
    || (vectors !== undefined && (!Array.isArray(vectors) || vectors.length > MAX_PREVIEW_VECTORS))
    || (horizonY !== undefined && !isValidUnitRatio(horizonY))) {
    throw new Error(t('invalidProjectFields'));
  }
  const cleanBoxes = boxes.map((entry): LayoutPreviewBox => {
    const { id, label, role, bbox: bounds, rotation, targetBbox } = record(entry, t);
    if (!nonemptyId(id) || id.length > 128 || typeof label !== 'string' || label.length > 500
      || !enumValue(previewBoxRoles, role) || !bbox(bounds) || (targetBbox !== undefined && !bbox(targetBbox))) {
      throw new Error(t('invalidBoxes'));
    }
    if (invalidBoxRotation(bounds, rotation)) throw new Error(t('invalidRotation'));
    return {
      id, label, role, bbox: bounds, ...(typeof rotation === 'number' && { rotation }),
      ...(targetBbox !== undefined && { targetBbox }),
    };
  });
  const cleanVectors = vectors?.map((entry): LayoutPreviewVector => {
    const { kind, from, to } = record(entry, t);
    if (!enumValue(previewVectorKinds, kind) || !point(from) || !point(to)) throw new Error(t('invalidVectors'));
    return { kind, from, to };
  });
  return {
    mode, canvas: { width, height }, boxes: cleanBoxes, ...(layoutRevision !== undefined && { layoutRevision }),
    ...(cleanVectors !== undefined && { vectors: cleanVectors }), ...(horizonY !== undefined && { horizonY }),
  };
}

function parseLayoutProvenance(
  { basedOnOlderLayout, basedOnLayoutRevision, basedOnLayout }: Record<string, unknown>, t: ReturnType<typeof translator>,
  error: 'invalidSource' | 'invalidProjectFields',
): CritiqueSuggestionsMeta {
  if ((basedOnOlderLayout !== undefined && typeof basedOnOlderLayout !== 'boolean')
    || (basedOnLayoutRevision !== undefined && !validLayoutRevision(basedOnLayoutRevision))) {
    throw new Error(t(error));
  }
  return {
    ...(basedOnOlderLayout !== undefined && { basedOnOlderLayout }),
    ...(basedOnLayoutRevision !== undefined && { basedOnLayoutRevision }),
    ...(basedOnLayout !== undefined && { basedOnLayout: parseLayoutSnapshotPreview(basedOnLayout, t) }),
  };
}

function parseHorizon(value: unknown, t: ReturnType<typeof translator>): HorizonSpec {
  const { enabled, y, rollDeg, vanishingPointX } = record(value, t);
  if (typeof enabled !== 'boolean' || !isValidUnitRatio(y)
    || (rollDeg !== undefined && !isValidHorizonRoll(rollDeg))
    || (vanishingPointX !== undefined && !isValidUnitRatio(vanishingPointX))) {
    throw new Error(t('invalidProjectFields'));
  }
  return { enabled, y, ...(rollDeg !== undefined && { rollDeg }), ...(vanishingPointX !== undefined && { vanishingPointX }) };
}

function parseCamera(value: unknown, layerIds: ReadonlySet<unknown>, t: ReturnType<typeof translator>): CameraSpec {
  const { shotSize, angle, lens, dof, focusElementId, horizon } = record(value, t);
  if ((shotSize !== undefined && !enumValue(SHOT_SIZE_KEYS, shotSize))
    || (angle !== undefined && !enumValue(CAMERA_ANGLE_KEYS, angle))
    || (lens !== undefined && !enumValue(LENS_FEEL_KEYS, lens))
    || (dof !== undefined && !enumValue(DOF_MODE_KEYS, dof))
    || (focusElementId !== undefined && (!nonemptyId(focusElementId) || !layerIds.has(focusElementId)))) {
    throw new Error(t('invalidProjectFields'));
  }
  return {
    ...(shotSize !== undefined && { shotSize }),
    ...(angle !== undefined && { angle }),
    ...(lens !== undefined && { lens }),
    ...(dof !== undefined && { dof }),
    ...(focusElementId !== undefined && { focusElementId }),
    ...(horizon !== undefined && { horizon: parseHorizon(horizon, t) }),
  };
}

function parseAnchor(value: unknown, boxIds: ReadonlySet<unknown>, t: ReturnType<typeof translator>): VectorAnchor {
  const { elementId, relX, relY } = record(value, t);
  if (!nonemptyId(elementId) || !boxIds.has(elementId) || !isValidUnitRatio(relX) || !isValidUnitRatio(relY)) {
    throw new Error(t('invalidVectors'));
  }
  return { elementId, relX, relY };
}

function parseSketches(value: unknown, width: number, height: number, reservedIds: Set<unknown>,
  t: ReturnType<typeof translator>): BoardSketchStroke[] {
  if (!Array.isArray(value) || value.length > MAX_SKETCH_STROKES) throw new Error(t('invalidProjectFields'));
  return value.map(entry => {
    const { id, kind, label, comment, color, points } = record(entry, t);
    if (!nonemptyId(id) || reservedIds.has(id) || !enumValue(SKETCH_KIND_KEYS, kind)
      || typeof label !== 'string' || label.length > 500 || typeof comment !== 'string' || comment.length > 2000
      || (color !== undefined && !isValidHexColor(color))
      || !Array.isArray(points) || points.length < 2 || points.length > MAX_SKETCH_POINTS
      || !points.every((p: unknown): p is [number, number] =>
        point(p) && p[0] >= 0 && p[0] <= width && p[1] >= 0 && p[1] <= height)
      || !points.some(([x, y]) => x !== points[0][0] || y !== points[0][1])) {
      throw new Error(t('invalidProjectFields'));
    }
    reservedIds.add(id);
    return { id, kind, label, comment, ...(color !== undefined && { color }), points };
  });
}

function parsePalette(input: unknown, t: ReturnType<typeof translator>) {
  const palette = record(input, t);
  if ((palette.key !== undefined && !enumValue(PALETTE_KEY_KEYS, palette.key))
    || (palette.saturation !== undefined && !enumValue(PALETTE_SATURATION_KEYS, palette.saturation))
    || !Array.isArray(palette.swatches) || palette.swatches.length > MAX_PALETTE_SWATCHES) {
    throw new Error(t('invalidProjectFields'));
  }
  const swatches = palette.swatches.map(entry => {
    const swatch = record(entry, t);
    const hex = typeof swatch.hex === 'string' ? normalizeHexColor(swatch.hex) : undefined;
    if (!hex || !enumValue(PALETTE_ROLE_KEYS, swatch.role)
      || (swatch.weight !== undefined && !isValidSwatchWeight(swatch.weight))
      || (swatch.name !== undefined && (typeof swatch.name !== 'string' || swatch.name.length > 80))) {
      throw new Error(t('invalidProjectFields'));
    }
    return { ...pickFields(swatch, ['role', 'weight', 'name']), hex };
  });
  return { ...pickFields(palette, ['key', 'saturation']), swatches };
}

function parseSuggestions(input: unknown, canvas: { width: number; height: number }, t: ReturnType<typeof translator>) {
  if (!Array.isArray(input) || input.length > MAX_CRITIQUE_SUGGESTIONS) throw new Error(t('invalidBoxes'));
  return input.map(entry => {
    const item = record(entry, t);
    if (!nonemptyId(item.id) || item.id.length > 128 || !enumValue(CRITIQUE_OP_KEYS, item.op)
      || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 500
      || typeof item.comment !== 'string' || item.comment.length > 2000
      || (item.rationale !== undefined && (typeof item.rationale !== 'string' || item.rationale.length > 2000))
      || !bbox(item.actualBbox) || !isBBoxWithinCanvas(item.actualBbox, canvas)
      || (item.op === 'move' && (!bbox(item.targetBbox) || !isBBoxWithinCanvas(item.targetBbox, canvas)))
      || (item.targetFacingYaw !== undefined && !isValidFacingYaw(item.targetFacingYaw))
      || (item.severity !== undefined && !enumValue(SUGGESTION_SEVERITY_KEYS, item.severity))) {
      throw new Error(t('invalidBoxes'));
    }
    if (invalidBoxRotation(item.actualBbox, item.actualRotation)
      || (item.op === 'move' && invalidBoxRotation(item.targetBbox, item.targetRotation))) {
      throw new Error(t('invalidRotation'));
    }
    return {
      ...pickFields(item, ['op', 'label', 'comment', 'actualBbox', 'actualRotation', 'severity', 'rationale']),
      ...(item.op === 'move' && pickFields(item, ['targetBbox', 'targetRotation'])),
      id: item.id,
      ...(isValidFacingYaw(item.targetFacingYaw) && { targetFacingYaw: normalizeFacingYaw(item.targetFacingYaw) }),
    };
  });
}

export function parseDocument(raw: string, locale: BoardLocale = 'zh'): AtelierBoardDocument {
  const t = translator(locale);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch (error) { throw new Error(t('invalidJson'), { cause: error }); }
  const readRecord = (entry: unknown) => record(entry, t);
  const value = readRecord(parsed);
  if (value.locale !== undefined && !normalizeLocaleTag(value.locale)) throw new Error(t('invalidLocale'));
  const canvas = readRecord(value.canvas);
  const summary = readRecord(value.summary);
  const critique = readRecord(value.critique);
  const promptProfile = value.promptProfile === undefined ? undefined : readRecord(value.promptProfile);
  const regionalOptions = value.regionalOptions === undefined ? undefined : readRecord(value.regionalOptions);
  if (value.schemaVersion !== '0.1') throw new Error(t('unsupportedProject'));
  if (!finite(canvas.width) || !finite(canvas.height) || !isValidCanvasSize(canvas.width, canvas.height)) {
    throw new Error(canvasSizeError(locale));
  }
  if ((value.mode !== 'draft' && value.mode !== 'critique')
    || (value.outputIntent !== 'spatial-discussion' && value.outputIntent !== 'moss-layout-json' && value.outputIntent !== 'regional-area')
    || (regionalOptions?.areaMode !== undefined && regionalOptions.areaMode !== 'pixel' && regionalOptions.areaMode !== 'percentage')
    || (regionalOptions?.includeVectors !== undefined && typeof regionalOptions.includeVectors !== 'boolean')
    || !positiveInteger(canvas.gridMultiple)
    || !strings(summary, ['caption', 'visualFocus', 'feeling'])
    || !Array.isArray(summary.meta) || !summary.meta.every(tag => typeof tag === 'string')
    || !positiveInteger(critique.round) || typeof critique.globalNote !== 'string'
    || (critique.strategy !== undefined && (typeof critique.strategy !== 'string' || !Object.hasOwn(CRITIQUE_STRATEGY_LABELS, critique.strategy)))
    || (critique.targetImageName !== undefined && (typeof critique.targetImageName !== 'string' || !critique.targetImageName.trim()))
    || (critique.targetImageDataUrl !== undefined && !validImage(critique.targetImageDataUrl, true))
    || (critique.imageName !== undefined && typeof critique.imageName !== 'string')
    || (critique.imageDataUrl !== undefined && !validImage(critique.imageDataUrl))
    || (critique.imageNaturalWidth !== undefined && !positiveInteger(critique.imageNaturalWidth))
    || (critique.imageNaturalHeight !== undefined && !positiveInteger(critique.imageNaturalHeight))
    || (promptProfile !== undefined && !validPromptProfile(promptProfile))
    || !Array.isArray(value.draftElements) || !Array.isArray(critique.items)) {
    throw new Error(t('invalidProjectFields'));
  }
  const sourceContext = critique.sourceContext === undefined ? undefined : parseSourceContext(critique.sourceContext, t);
  const history = critique.history === undefined ? undefined : parseHistory(critique.history, t);
  const references = parseReferences(value.references, t);
  const assets = new Map(references.map(asset => [asset.id, asset]));
  const layers = value.draftElements.map(readRecord);
  const items = critique.items.map(readRecord);
  const suggestions = critique.suggestions === undefined ? undefined : parseSuggestions(critique.suggestions, { width: canvas.width, height: canvas.height }, t);
  const suggestionsMeta = critique.suggestionsMeta === undefined ? undefined
    : parseLayoutProvenance(readRecord(critique.suggestionsMeta), t, 'invalidProjectFields');
  const palette = value.palette === undefined ? undefined : parsePalette(value.palette, t);
  if (!uniqueIds([...layers, ...items, ...(suggestions ?? [])])
    || layers.some(layer => !strings(layer, ['id', 'label', 'caption', 'kind'])
      || !nonemptyId(layer.id) || !Object.hasOwn(draftKinds, String(layer.kind)) || !bbox(layer.bbox) || !finite(layer.zIndex)
      || (layer.strength !== undefined && !isValidRegionStrength(layer.strength))
      || (layer.facingYaw !== undefined && !isValidFacingYaw(layer.facingYaw))
      || typeof layer.locked !== 'boolean' || (layer.text !== undefined && typeof layer.text !== 'string'))
    || items.some(item => !strings(item, ['id', 'label', 'comment', 'op'])
      || !nonemptyId(item.id) || !CRITIQUE_OP_KEYS.some(op => op === item.op) || !bbox(item.actualBbox)
      || (item.targetBbox !== undefined && !bbox(item.targetBbox))
      || (item.targetFacingYaw !== undefined && !isValidFacingYaw(item.targetFacingYaw))
      || (item.status !== 'open' && item.status !== 'resolved'))) {
    throw new Error(t('invalidBoxes'));
  }
  if (layers.some(layer => invalidBoxRotation(layer.bbox, layer.rotation))
    || items.some(item => invalidBoxRotation(item.actualBbox, item.actualRotation)
      || invalidBoxRotation(item.targetBbox, item.targetRotation))) {
    throw new Error(t('invalidRotation'));
  }
  if (layers.some(layer => layer.reference !== undefined && !validReferenceBinding(layer.reference, assets))
    || items.some(({ reference, referenceAssetId }) =>
      (referenceAssetId !== undefined && (typeof referenceAssetId !== 'string' || !assets.has(referenceAssetId)))
      || (reference !== undefined && (!validReferenceBinding(reference, assets)
        || (referenceAssetId !== undefined && reference.assetId !== referenceAssetId))))) {
    throw new Error(t('invalidReferenceLink'));
  }
  const vectorValues = value.vectors === undefined ? [] : value.vectors;
  if (!Array.isArray(vectorValues)) throw new Error(t('invalidVectorArray'));
  const vectors = vectorValues.map(readRecord);
  const boxIds = new Set([...layers, ...items].map(box => box.id));
  const reservedIds = new Set([...boxIds, ...(suggestions ?? []).map(item => item.id)]);
  if (!uniqueIds(vectors) || vectors.some(vector =>
    reservedIds.has(vector.id) || !nonemptyId(vector.id) || !strings(vector, ['id', 'kind', 'label', 'comment'])
    || !Object.hasOwn(VECTOR_KIND_LABELS, String(vector.kind))
    || !point(vector.from) || !point(vector.to)
    || (vector.from[0] === vector.to[0] && vector.from[1] === vector.to[1])
    || (vector.lightTemp !== undefined && !enumValue(LIGHT_TEMP_KEYS, vector.lightTemp))
    || (vector.lightQuality !== undefined && !enumValue(LIGHT_QUALITY_KEYS, vector.lightQuality))
    || (vector.lightColor !== undefined && !isValidHexColor(vector.lightColor))
    || (vector.depthHint !== undefined
      && (typeof vector.depthHint !== 'string' || !Object.hasOwn(VECTOR_DEPTH_LABELS, vector.depthHint))))) {
    throw new Error(t('invalidVectors'));
  }
  const camera = value.camera === undefined ? undefined : parseCamera(value.camera, new Set(layers.map(layer => layer.id)), t);
  const sketches = value.sketches === undefined ? undefined : parseSketches(value.sketches, canvas.width, canvas.height,
    new Set([...reservedIds, ...vectors.map(vector => vector.id)]), t);
  const cleanVectors = vectors.map(vector => ({
    ...pickFields(vector, ['id', 'kind', 'label', 'comment', 'from', 'to', 'depthHint', 'lightTemp', 'lightQuality', 'lightColor']),
    ...(vector.fromAnchor !== undefined && { fromAnchor: parseAnchor(vector.fromAnchor, boxIds, t) }),
    ...(vector.toAnchor !== undefined && { toAnchor: parseAnchor(vector.toAnchor, boxIds, t) }),
  }));
  const cleanLayers = layers.map(layer => ({
    ...pickFields(layer, ['id', 'kind', 'label', 'caption', 'text', 'bbox', 'rotation', 'strength', 'zIndex', 'locked']),
    ...(isValidFacingYaw(layer.facingYaw) && { facingYaw: normalizeFacingYaw(layer.facingYaw) }),
    ...(layer.reference !== undefined && { reference: cleanReferenceBinding(layer.reference as ReferenceClipBinding) }),
  }));
  const cleanItems = items.map(item => ({
    ...pickFields(item, ['id', 'op', 'label', 'comment', 'actualBbox', 'actualRotation', 'targetBbox', 'targetRotation', 'status', 'referenceAssetId']),
    ...(isValidFacingYaw(item.targetFacingYaw) && { targetFacingYaw: normalizeFacingYaw(item.targetFacingYaw) }),
    ...(item.reference !== undefined && { reference: cleanReferenceBinding(item.reference as ReferenceClipBinding) }),
  }));
  return {
    ...(value.locale !== undefined && { locale: normalizeLocaleTag(value.locale) }),
    ...pickFields(value, ['schemaVersion', 'mode', 'outputIntent']),
    ...(regionalOptions && { regionalOptions: pickFields(regionalOptions, ['areaMode', 'includeVectors']) }),
    canvas: pickFields(canvas, ['width', 'height', 'gridMultiple']),
    summary: pickFields(summary, ['meta', 'caption', 'visualFocus', 'feeling']),
    ...(promptProfile && { promptProfile: pickFields(promptProfile, ['targetModel', 'customModel', 'promptLanguage', 'customPromptLanguage']) }),
    vectors: cleanVectors, references, draftElements: cleanLayers,
    ...(palette !== undefined && { palette }),
    ...(camera !== undefined && { camera }), ...(sketches !== undefined && { sketches }),
    critique: {
      ...pickFields(critique, ['round', 'strategy', 'targetImageName', 'targetImageDataUrl', 'imageName',
        'imageDataUrl', 'imageNaturalWidth', 'imageNaturalHeight', 'globalNote']),
      items: cleanItems,
      ...(suggestions !== undefined && { suggestions }),
      ...(suggestionsMeta !== undefined && { suggestionsMeta }),
      ...(sourceContext !== undefined && { sourceContext }),
      ...(history !== undefined && { history }),
    },
  } as unknown as AtelierBoardDocument;
}

export class ClipboardFileAdapter implements HarnessPort {
  readonly id = 'clipboard-file';
  constructor(private readonly getLocale: () => BoardLocale = () => 'zh') {}

  get name() { return this.t('clipboardName'); }
  get description() { return this.t('clipboardDescription'); }
  private get t() { return translator(this.getLocale()); }

  async copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const focused = document.activeElement;
      const field = document.createElement('textarea');
      field.value = text;
      field.readOnly = true;
      field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(field);
      field.select();
      try {
        if (!document.execCommand('copy')) throw new Error(this.t('clipboardUnavailable'));
      } finally {
        field.remove();
        if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
      }
    }
  }

  copySemanticMarkdown(markdown: string) { return this.copyText(markdown); }
  copyMossJson(json: string) { return this.copyText(json); }

  async copyPng(blob: Promise<Blob>, filename: string, copiedMessage: string, fallbackMessage: string, hostDownload?: HostDownload) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return copiedMessage;
    } catch {
      await this.downloadPng(await blob, filename, hostDownload);
      return fallbackMessage;
    }
  }

  async downloadPng(blob: Blob, filename: string, hostDownload?: HostDownload) {
    await (hostDownload ?? downloadFile)(blob, filename);
  }

  async copySnapshot(blob: Promise<Blob>, hostDownload?: HostDownload) {
    return this.copyPng(blob, 'annotated.png', this.t('annotatedCopied'), this.t('imageClipboardUnavailable'), hostDownload);
  }

  async downloadSnapshot(blob: Blob, hostDownload?: HostDownload) {
    await this.downloadPng(blob, 'annotated.png', hostDownload);
  }

  async downloadReferenceSheet(blob: Blob, hostDownload?: HostDownload) {
    await this.downloadPng(blob, 'reference-sheet.png', hostDownload);
  }

  async syncToHarness(payload: HarnessPayload) {
    const t = translator(resolveBoardLocale(payload.document.locale ?? this.getLocale()));
    await this.copySemanticMarkdown(payload.markdown);
    if (payload.referenceSheetPng) {
      await this.downloadSnapshot(payload.annotatedPng);
      await this.downloadReferenceSheet(payload.referenceSheetPng);
      return t('contextImagesExported');
    }
    return t('semanticCopied');
  }

  async exportDocument(doc: AtelierBoardDocument, hostDownload?: HostDownload) {
    await (hostDownload ?? downloadFile)(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }), 'board.atelier.json');
  }

  async importDocument() {
    const file = await new Promise<File | null>(resolve => {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = '.atelier.json,.json,application/json';
      picker.addEventListener('change', () => resolve(picker.files?.[0] ?? null), { once: true });
      picker.addEventListener('cancel', () => resolve(null), { once: true });
      picker.click();
    });
    return file ? parseDocument(await file.text(), this.getLocale()) : null;
  }
}

