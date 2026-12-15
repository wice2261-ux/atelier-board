import { MAX_CUSTOM_LOCALE_PACKS, MAX_LOCALE_PACK_BYTES, normalizeLocaleTag } from '../src/i18n/schema';
import { registerLocalePack, translateCore } from '../src/i18n/registry';
import { randomUUID } from 'node:crypto';
import { readdirSync, closeSync, fstatSync, openSync, readSync, constants, copyFileSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inflateSync } from 'node:zlib';
import { z } from 'zod';
import { parseDocument } from '../src/adapters/clipboard-file';
import { UNCHANGED_IMAGE_REF, type SyncOptions } from '../src/adapters/port';
import { pngChunkCrc } from '../src/core/png';
import { parseSourceMossDraft } from '../src/core/comfy-metadata';
import { compileMossLayout, parseMossJsonToDraft } from '../src/core/moss-compiler';
import { appendPromptHistory, createPromptHistoryEntry, fitsPromptHistoryEntry } from '../src/core/prompt-history';
import { referenceSheetInputs } from '../src/core/reference-sheet';
import { compileRegionalLayout } from '../src/core/regional-compiler';
import { compileComfyUiRegionalWorkflow } from '../src/core/comfyui-workflow';
import { hasCleanMaskContent, hasCleanSketchContent, maskControlRenderSignature, sketchControlRenderSignature } from '../src/core/control-maps';
import { scaleSketchStroke, simplifySketchPoints } from '../src/core/sketch';
import { computeVectorAnchor, reconcileVectorsForCanvas, resolveAnchoredPoint } from '../src/core/vector-anchors';
import { CANVAS_SIZE_ERROR, canvasSizeError, isValidCanvasSize, isValidRegionStrength, MAX_CANVAS_EDGE, MAX_REGION_STRENGTH,
  MAX_PROMPT_LENGTH, MAX_PROMPT_LORAS, MIN_REGION_STRENGTH, PROMPT_LANGUAGE_KEYS, TARGET_MODEL_KEYS, createId, createInitialDocument, resolveBoardLocale, resolveOpenItems,
  CAMERA_ANGLE_KEYS, DOF_MODE_KEYS, LENS_FEEL_KEYS, LIGHT_QUALITY_KEYS, LIGHT_TEMP_KEYS, MAX_HORIZON_ROLL,
  MAX_SKETCH_POINTS, MAX_SKETCH_STROKES, SHOT_SIZE_KEYS, SKETCH_KIND_KEYS, clampPoint, normalizeFacingYaw,
  CRITIQUE_OP_KEYS, MAX_CRITIQUE_SUGGESTIONS, SUGGESTION_SEVERITY_KEYS, MAX_PALETTE_SWATCHES, isBBoxWithinCanvas, scaleCritiqueSuggestions,
  PALETTE_KEY_KEYS, PALETTE_ROLE_KEYS, PALETTE_SATURATION_KEYS, buildLayoutSnapshotPreview, hasActivePalette, hasLayoutChanged,
  type AtelierBoardDocument, type BBoxXYXY, type BoardLocale, type BoardVector, type LayoutSnapshotPreview,
  scaleCritiqueItems, type CritiqueItem, type CritiqueSourceContext, type CritiqueSuggestion, type DraftElement } from '../src/core/schema';
import { buildSemanticContext } from '../src/core/semantic-lens';
import { translator } from '../src/i18n';

export interface BoardState {
  document: AtelierBoardDocument;
  revision: number;
  layoutRevision?: number;
  lastUpdatedAt: string;
  lastSubmittedAt?: string;
  annotatedPngPath?: string;
  annotatedPngStale?: boolean;
  referenceSheetPngPath?: string;
  referenceSheetStale?: boolean;
  sketchControlPngPath?: string;
  sketchControlPngStale?: boolean;
  sketchControlOptions?: SyncOptions['sketchControlOptions'];
  maskControlPngPath?: string;
  maskControlPngStale?: boolean;
  maskControlOptions?: SyncOptions['maskControlOptions'];
  targetImagePath?: string;
  agentPromptNote?: string;
}

function currentLayoutRevision(state: Pick<BoardState, 'layoutRevision'>): number {
  return state.layoutRevision ?? 0;
}

export interface StateEvent {
  revision: number;
  source: string;
}

const sketchControlOptions = z.object({ includeFlow: z.boolean().optional() }).optional();
const maskControlOptions = z.object({
  scope: z.enum(['all', 'selected']).optional(),
  selectedId: z.string().optional(),
  includeClosedContours: z.boolean().optional(),
}).optional();
const legacyMaskOptions = { includeClosedContours: true };

export const syncInput = z.object({
  // 工程字段由 parseDocument 统一校验，保留完整的原图基底上下文。
  document: z.looseObject({}).meta({ additionalProperties: true })
    .describe('Serialized Atelier Board document JSON object from the UI client.'),
  annotatedPngBase64: z.string().optional().describe('Optional base64-encoded PNG data (or data URL) of the annotated main canvas.'),
  referenceSheetPngBase64: z.string().optional().describe('Optional base64-encoded PNG data (or data URL) of the compiled reference collage sheet.'),
  sketchControlPngBase64: z.string().optional().describe('Base64 PNG or data URL for the clean sketch control map. An empty string clears the map.'),
  sketchControlOptions,
  maskControlPngBase64: z.string().optional().describe('Base64 PNG or data URL for the clean mask. An empty string clears the map.'),
  maskControlOptions,
  submitted: z.boolean().optional().describe('Set true when the user explicitly submits the board to the agent.'),
  baseRevision: z.number().int().nonnegative().optional().describe('Expected board revision for optimistic concurrency control.'),
  source: z.string().max(128).optional().describe('Originating client identifier (e.g., mcp-app or browser tab).'),
});

export const openBoardDescription = 'Open or focus the interactive Atelier Board UI, optionally switching between draft and critique mode, and return a truncated composition summary (up to 12,000 chars), document counts, and the Local Bridge URL. '
  + 'State behavior: mutates persisted board mode only when mode is provided and differs from the active mode; read-only otherwise. '
  + 'Use this first when starting a visual session or switching modes. Do NOT use this to read full semantic briefs, saved disk paths, or PNG images (call get_board_state instead), and do NOT use it to place layout elements or update prompts (use push_draft_to_board or sync_prompt_to_board).';

export const getBoardStateDescription = 'Read the complete board semantic brief, saved disk file paths (state JSON, semantic context, MOSS/regional JSON, native ComfyUI workflow, and PNGs), and optional inline PNG images (annotated main canvas, multi-reference collage, and restoration target). '
  + 'Clean sketch and inpaint mask PNGs are listed by disk path when synced. '
  + 'Strictly read-only. Call this after user canvas edits or when inspecting rendered PNGs; pass includeImage: false for fast text-only checks. '
  + 'Distinct from open_atelier_board (which launches the UI and truncates summaries) and app_get_state (internal frontend polling only).';

export const pushDraftDescription = 'Push structured draft layout elements, MOSS JSON, camera framing, color palette, target model profile, or Critique diagnostic suggestions onto the board. '
  + 'Omitted fields keep their current values; palette or profile updates alone keep the active mode, while suggestions alone open Critique unless keepMode is true. '
  + 'Use this for layout drafting or defect proposals; use sync_prompt_to_board to save finalized generation prompts.';

export const syncPromptDescription = 'Persist a finalized positive/negative image-generation prompt and optional diffusion parameters (model, LoRAs, sampler, scheduler, steps, CFG, guidance, seed, shift) as the board baseline, appending a prompt-history snapshot. '
  + 'Can optionally advance the Critique round counter (advanceRound), resolve open Critique items (markItemsResolved), clear inherited source settings (clearSourceParams), or refresh the MOSS Ghost Blueprint when positivePrompt contains single-line MOSS JSON (syncGhostBlueprint). '
  + 'Use this after synthesizing or revising generation prompts; use push_draft_to_board to create/move spatial layout boxes, vectors, palettes, or Critique diagnostic suggestions, and use get_board_state to read current canvas edits or images first.';

export const draftInput = z.object({
  basedOnLayoutRevision: z.number().int().nonnegative().optional()
    .describe('Optional layout revision these draft edits or critique suggestions were generated from. If omitted, the server compares against the last layout revision read by the agent.'),
  keepMode: z.boolean().optional().describe('Keep the current mode when true. Palette or prompt-profile updates alone also keep the current mode; suggestions alone open Critique; draft layout content opens Draft Layout.'),
  mossJson: z.string().optional().describe('Single-line MOSS abs_centralized JSON layout string. Ignored if elements is also provided.'),
  outputIntent: z.enum(['spatial-discussion', 'moss-layout-json', 'regional-area']).optional().describe('Preferred prompt compiler output dialect.'),
  promptProfile: z.object({
    targetModel: z.enum(TARGET_MODEL_KEYS).describe('Target image generation model syntax preset.'),
    customModel: z.string().max(120).optional().describe('Custom target model name when targetModel is set to custom.'),
    promptLanguage: z.enum(PROMPT_LANGUAGE_KEYS).optional().describe('Preferred output language for generated image prompts (defaults to "en"; use "custom" with customPromptLanguage for any other language).'),
    customPromptLanguage: z.string().max(80).optional().describe('Custom prompt output language when promptLanguage is set to custom (e.g., "Korean", "Japanese", "French").'),
  }).optional().describe('Optional target image model preset and prompt language preference.'),
  canvas: z.object({
    width: z.number().int().positive().max(MAX_CANVAS_EDGE, CANVAS_SIZE_ERROR).describe('Canvas width in pixels (must be a valid preset or multiple of 16).'),
    height: z.number().int().positive().max(MAX_CANVAS_EDGE, CANVAS_SIZE_ERROR).describe('Canvas height in pixels (must be a valid preset or multiple of 16).'),
  })
    .refine(({ width, height }) => isValidCanvasSize(width, height), CANVAS_SIZE_ERROR).optional().describe('Optional canvas dimensions in pixels.'),
  camera: z.object({
    shotSize: z.enum(SHOT_SIZE_KEYS).optional().describe('Camera shot framing distance (e.g., close-up, medium, wide).'),
    angle: z.enum(CAMERA_ANGLE_KEYS).optional().describe('Camera vertical pitch angle (e.g., eye-level, low-angle, high-angle).'),
    lens: z.enum(LENS_FEEL_KEYS).optional().describe('Focal length / lens perspective feel (e.g., wide-angle, standard, telephoto).'),
    dof: z.enum(DOF_MODE_KEYS).optional().describe('Depth of field style (e.g., shallow, balanced, deep).'),
    focusElementIndex: z.number().int().min(1).optional().describe('Optional 1-based element index to focus on.'),
    horizon: z.object({
      enabled: z.boolean().describe('Show or hide the canvas horizon guide.'),
      y: z.number().min(0).max(1).describe('Normalized vertical position of the horizon line (0 top to 1 bottom).'),
      rollDeg: z.number().min(-MAX_HORIZON_ROLL).max(MAX_HORIZON_ROLL).optional().describe('Optional Dutch-angle roll in degrees.'),
      vanishingPointX: z.number().min(0).max(1).optional().describe('Optional normalized horizontal position of the 1-point vanishing point (0 left to 1 right).'),
    }).optional().describe('Optional horizon line and 1-point vanishing point configuration.'),
  }).optional().describe('Optional camera framing, depth of field, focus element index, horizon line, and 1-point vanishing point.'),
  summary: z.object({
    caption: z.string().optional().describe('Overall scene description summary.'),
    visualFocus: z.string().optional().describe('Primary visual focal point of the composition.'),
    feeling: z.string().optional().describe('Intended mood, atmosphere, or emotional tone.'),
    meta: z.array(z.string()).optional().describe('Short metadata tags (e.g., aspect ratio or style keywords).'),
  }).optional().describe('Optional overall scene summary metadata.'),
  palette: z.object({
    key: z.enum(PALETTE_KEY_KEYS).optional().describe('Value key lighting tone (e.g., high-key, mid-key, low-key, chiaroscuro).'),
    saturation: z.enum(PALETTE_SATURATION_KEYS).optional().describe('Overall color saturation preference.'),
    swatches: z.array(z.object({
      hex: z.string().regex(/^#[0-9a-fA-F]{6}$/).describe('Color value in #RRGGBB hex format.'),
      role: z.enum(PALETTE_ROLE_KEYS).describe('Palette role of this swatch (dominant, secondary, or accent).'),
      weight: z.number().min(1).max(100).optional().describe('Optional relative coverage weight (1 to 100).'),
      name: z.string().max(80).optional().describe('Optional human-readable color label.'),
    })).max(MAX_PALETTE_SWATCHES).optional().describe('Up to 5 weighted color swatches.'),
  }).optional().describe('Optional color palette swatches (up to 5) and value/saturation tone.'),
  critiqueSuggestions: z.array(z.object({
    op: z.enum(CRITIQUE_OP_KEYS).describe('Critique operation primitive (fix, add, move, keep, or del).'),
    label: z.string().min(1).max(500).refine(label => label.trim().length > 0).describe('Short label describing the target region or defect.'),
    comment: z.string().max(2000).optional().describe('Detailed edit instruction or critique note.'),
    bbox: z.array(z.number()).length(4).describe('Bounding box [x1, y1, x2, y2] in absolute pixels with a top-left origin. Requires x1 < x2 and y1 < y2.'),
    targetBbox: z.array(z.number()).length(4).optional().describe('Destination [x1, y1, x2, y2] in absolute pixels. Required when op is move.'),
    rotation: z.number().min(-180).max(180).optional().describe('Optional current box rotation in degrees (-180 to 180).'),
    targetRotation: z.number().min(-180).max(180).optional().describe('Optional suggested target rotation in degrees (-180 to 180).'),
    targetFacingYaw: z.number().min(-180).max(180).optional().describe('Optional suggested subject facing yaw in degrees (-180 to 180).'),
    severity: z.enum(SUGGESTION_SEVERITY_KEYS).optional().describe('Optional defect severity level.'),
    rationale: z.string().max(2000).optional().describe('Optional explanation of why this edit improves the image.'),
  })).max(MAX_CRITIQUE_SUGGESTIONS).optional().describe('Optional AI diagnostic suggestions for Critique mode. Shown separately until the user accepts or dismisses them.'),
  elements: z.array(z.object({
    kind: z.enum(['subject', 'text', 'region', 'foreground']).optional().describe('Spatial element category (defaults to subject).'),
    label: z.string().describe('Concise element name shown on canvas and in semantic output.'),
    caption: z.string().optional().describe('Detailed visual description for this element.'),
    text: z.string().optional().describe('Literal text content when kind is text.'),
    bbox: z.array(z.number()).length(4).describe('Bounding box [x1, y1, x2, y2] in absolute pixels with a top-left origin. Requires x1 < x2 and y1 < y2. Use absolute coordinates here instead of centered MOSS yxyx coordinates.'),
    rotation: z.number().min(-180).max(180).optional().describe('Optional clockwise rotation in degrees around the box center (-180 to 180).'),
    facingYaw: z.number().min(-180).max(180).optional()
      .describe('Optional horizontal facing yaw in degrees (-180 to 180; 0 faces camera, negative turns left, positive turns right, 180 faces away).'),
    strength: z.number().min(MIN_REGION_STRENGTH).max(MAX_REGION_STRENGTH).optional()
      .describe('Optional regional strength (0.1 to 2.0, defaults to 1.0) for Regional Area output.'),
    locked: z.boolean().optional().describe('Lock the box position and dimensions when true.'),
  })).optional().describe('Supply either mossJson or elements. If both are supplied, elements overrides the imported element list.'),
  vectors: z.array(z.object({
    kind: z.enum(['light', 'gaze', 'direction']).optional().describe('Vector arrow type: key light, character gaze, or object direction.'),
    label: z.string().describe('Short vector label describing what the arrow indicates.'),
    comment: z.string().optional().describe('Optional additional note on lighting, gaze, or motion.'),
    from: z.array(z.number()).length(2).describe('Arrow start [x, y] in absolute pixels with a top-left origin.'),
    to: z.array(z.number()).length(2).describe('Arrow end [x, y] in absolute pixels with a top-left origin.'),
    depthHint: z.enum(['neutral', 'toward-camera', 'away-from-camera']).optional().describe('Optional 3D depth foreshortening hint for direction vectors.'),
    lightTemp: z.enum(LIGHT_TEMP_KEYS).optional().describe('Optional color temperature preset when kind is light.'),
    lightQuality: z.enum(LIGHT_QUALITY_KEYS).optional().describe('Optional light hardness/quality preset when kind is light.'),
    lightColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('Optional #RRGGBB hex light tint when kind is light.'),
    fromElementIndex: z.number().int().min(1).optional().describe('Optional 1-based element index to anchor the arrow start.'),
    toElementIndex: z.number().int().min(1).optional().describe('Optional 1-based element index to anchor the arrow end.'),
  })).optional().describe('Optional composition arrows for key light, gaze, or direction. Both endpoints are [x, y] in pixels with a top-left origin.'),
  sketches: z.array(z.object({
    kind: z.enum(SKETCH_KIND_KEYS).optional().describe('Sketch stroke type (flow curve or freehand contour).'),
    label: z.string().max(500).optional().describe('Short semantic label for the drawn stroke.'),
    comment: z.string().max(2000).optional().describe('Optional note describing the stroke intent.'),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('Optional #RRGGBB stroke display color.'),
    points: z.array(z.object({
      x: z.number().describe('Horizontal pixel coordinate.'),
      y: z.number().describe('Vertical pixel coordinate.'),
    })).min(2).max(200)
      .describe('Stroke polyline points in canvas pixels (simplified to at most 64 points).'),
  })).max(MAX_SKETCH_STROKES).optional().describe('Optional freehand flow curves or contour sketches.'),
});

function carryDraftAnnotations(current: AtelierBoardDocument, canvas: AtelierBoardDocument['canvas'], elements: DraftElement[], critiqueItems: CritiqueItem[]) {
  let { camera, sketches } = current;
  const resized = canvas.width !== current.canvas.width || canvas.height !== current.canvas.height;
  const vectors = resized || elements !== current.draftElements
    ? reconcileVectorsForCanvas(current.vectors, elements, critiqueItems, current.canvas, canvas) : current.vectors;
  if (elements !== current.draftElements) {
    const ids = new Set(elements.map(element => element.id));
    if (camera?.focusElementId && !ids.has(camera.focusElementId)) {
      camera = { ...camera };
      delete camera.focusElementId;
    }
  }
  if (resized) {
    sketches = sketches?.map(stroke => scaleSketchStroke(stroke, current.canvas, canvas));
  }
  return {
    ...(camera !== undefined && { camera }),
    ...(vectors !== undefined && { vectors }),
    ...(sketches !== undefined && { sketches }),
  };
}

function indexedDraftElement(elements: DraftElement[], index: number, field: string, locale: BoardLocale): DraftElement {
  const element = elements[index - 1];
  if (!element) throw new Error(translateCore(locale, 'bridge.badIndex', field, index, elements.length));
  return element;
}

export const agentPromptInput = z.object({
  positivePrompt: z.string().max(MAX_PROMPT_LENGTH).trim().min(1)
    .describe(`Required full positive image-generation prompt text (1 to ${MAX_PROMPT_LENGTH} chars) in English, Chinese, or mixed syntax. Also accepts a single-line MOSS abs_centralized JSON layout; replaces the current baseline prompt and archives a history snapshot.`),
  negativePrompt: z.string().max(MAX_PROMPT_LENGTH).optional()
    .describe(`Optional negative prompt text (up to ${MAX_PROMPT_LENGTH} chars) specifying undesired artifacts or concepts. Omit to preserve the existing negative prompt; pass an empty string "" to explicitly clear it.`),
  model: z.string().optional().describe('Optional checkpoint or diffusion base model name to record in the prompt baseline metadata (e.g., "flux1-dev.safetensors" or "qwen-image"). Omit to keep the current value unless clearSourceParams is true.'),
  loras: z.array(z.object({
    name: z.string().describe('LoRA filename or model identifier (e.g., "detail-tweaker.safetensors").'),
    strengthModel: z.number().optional().describe('Optional UNet/diffusion model strength multiplier (typically 0.0 to 1.5, e.g., 0.8).'),
    strengthClip: z.number().optional().describe('Optional CLIP/text-encoder strength multiplier (typically 0.0 to 1.5, e.g., 0.8).'),
  })).max(MAX_PROMPT_LORAS).optional().describe(`Optional list of LoRA weights associated with this prompt (max ${MAX_PROMPT_LORAS} entries). Supplying an array replaces the active LoRA list; omit to keep existing LoRAs unless clearSourceParams is true.`),
  sampler: z.string().optional().describe('Optional sampling algorithm identifier (e.g., "euler", "dpmpp_2m", "uni_pc"). Omit to retain the existing sampler.'),
  scheduler: z.string().optional().describe('Optional noise schedule name (e.g., "normal", "karras", "simple", "beta"). Omit to retain the existing scheduler.'),
  steps: z.number().int().positive().optional().describe('Optional positive integer denoising step count (e.g., 8, 20, or 28). Omit to retain the existing step count.'),
  cfg: z.number().optional().describe('Optional classifier-free guidance (CFG) scale controlling prompt adherence (e.g., 1.0 for distilled FLUX or 7.0 for SDXL). Omit to retain the existing value.'),
  guidance: z.number().optional().describe('Optional distilled guidance scale used by FLUX-family models (e.g., 3.5). Omit to retain the existing value.'),
  seed: z.number().int().nonnegative().optional().describe('Optional non-negative integer RNG seed for reproducible image generation (e.g., 552909185362788). Omit to retain the existing seed.'),
  shift: z.number().optional().describe('Optional flow-matching or timestep shift parameter used by SD3/FLUX/Qwen models (e.g., 1.15 or 3.0). Omit to retain the existing value.'),
  advanceRound: z.boolean().optional().describe('Optional boolean (defaults to false). Set true only to manually increment the Critique round counter without loading a new generated image; leave false for routine prompt edits since loading a new image already advances the round.'),
  markItemsResolved: z.boolean().optional().describe('Optional boolean (defaults to false). Set true to mark all currently open Critique diff items as resolved once addressed by this prompt; users can reopen them anytime in the sidebar.'),
  note: z.string().optional().describe('Optional concise revision summary saved alongside this prompt snapshot and shown in the board status (e.g., "Shifted subject left and added warm rim light").'),
  basedOnLayoutRevision: z.number().int().nonnegative().optional()
    .describe('Optional layout revision this prompt was generated from. If omitted, the server compares against the last layout revision read by the agent.'),
  syncGhostBlueprint: z.boolean().optional().describe('Optional boolean (defaults to true). When true and positivePrompt contains valid MOSS JSON, updates the canvas Ghost Blueprint overlay and summary; set false to save the prompt text without updating the blueprint.'),
  clearSourceParams: z.boolean().optional().describe('Optional boolean (defaults to false). Set true when switching to a different model or workflow to clear inherited source parameters (model, LoRAs, sampler, scheduler, steps, CFG, guidance, seed, shift, and source dimensions) before applying any new fields in this call.'),
});

export class RevisionConflict extends Error {
  constructor(readonly revision: number, locale: BoardLocale = 'zh') {
    super(translateCore(locale, 'bridge.revisionConflict', revision));
  }
}

const persistedFields = z.object({
  revision: z.number().int().nonnegative(),
  layoutRevision: z.number().int().nonnegative().optional(),
  lastUpdatedAt: z.string(),
  lastSubmittedAt: z.string().optional(),
  annotatedPngPath: z.string().optional(),
  annotatedPngStale: z.boolean().optional(),
  referenceSheetPngPath: z.string().optional(),
  referenceSheetStale: z.boolean().optional(),
  sketchControlPngPath: z.string().optional(),
  sketchControlPngStale: z.boolean().optional(),
  sketchControlOptions,
  maskControlPngPath: z.string().optional(),
  maskControlPngStale: z.boolean().optional(),
  maskControlOptions,
  targetImagePath: z.string().optional(),
  agentPromptNote: z.string().optional(),
  document: z.unknown(),
});

function isRegularFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function writableTargetExists(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) {
    throw new Error(`画板产物路径不是普通文件 / Board artifact path is not a regular file: ${path}`);
  }
  return stat !== undefined;
}

function writeAtomically(path: string, content: string | Buffer) {
  writableTargetExists(path);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content);
    const stat = statSync(temporary);
    renameSync(temporary, path);
    return stat;
  } finally {
    removeFile(temporary);
  }
}

function removeFile(path: string) {
  try { rmSync(path, { force: true }); }
  catch (error) { console.warn('无法清理画板文件', path, error); }
}

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

export function validatePngBuffer(buffer: Buffer): boolean {
  if (buffer.length < 45 || !buffer.subarray(0, 8).equals(pngSignature)
    || buffer.readUInt32BE(8) !== 13 || buffer.toString('ascii', 12, 16) !== 'IHDR') return false;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height || width > 16384 || height > 16384) return false;
  const idats: Buffer[] = [];
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const size = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const next = offset + 12 + size;
    if (size > 0x7fffffff || next > buffer.length || !/^[A-Za-z]{4}$/.test(type)) return false;
    if (pngChunkCrc(buffer.subarray(offset + 4, next - 4)) !== buffer.readUInt32BE(next - 4)) return false;
    if (type === 'IHDR' && offset !== 8) return false;
    if (type === 'IDAT' && size > 0) idats.push(buffer.subarray(offset + 8, next - 4));
    if (type === 'IEND') {
      if (size !== 0 || next !== buffer.length || !idats.length) return false;
      try {
        return inflateSync(Buffer.concat(idats), { maxOutputLength: 64 * 1024 * 1024 }).length > 0;
      } catch {
        return false;
      }
    }
    offset = next;
  }
  return false;
}

function decodePng(
  value: string, label = '标注图', locale: BoardLocale = 'zh', expectedSize?: { width: number; height: number },
): Buffer {
  const encoded = value.replace(/^data:image\/png;base64,/, '').replace(/[ \t\r\n\f]/g, '');
  const png = Buffer.from(encoded, 'base64');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1
    || (encoded.endsWith('=') && encoded.length % 4 !== 0) || !validatePngBuffer(png)) {
    throw new Error(translateCore(locale, 'bridge.invalidPng', label));
  }
  if (expectedSize && (png.readUInt32BE(16) !== expectedSize.width || png.readUInt32BE(20) !== expectedSize.height)) {
    const size = `${expectedSize.width} × ${expectedSize.height}`;
    throw new Error(translateCore(locale, 'bridge.pngDimensions', label, size));
  }
  return png;
}

function decodeControlPng(value: string | undefined, label: string, locale: BoardLocale, canvas: AtelierBoardDocument['canvas']) {
  if (value === undefined) return undefined;
  return value === '' ? null : decodePng(value, label, locale, canvas);
}

const LOCK_TIMEOUT_MS = 10_000;
const lockWait = new Int32Array(new SharedArrayBuffer(4));

export function resolveDefaultDataDir(explicit?: string, platform = process.platform, env = process.env, home = homedir()): string {
  if (explicit !== undefined) return explicit;
  if (env.ATELIER_BOARD_DATA_DIR) return env.ATELIER_BOARD_DATA_DIR;
  if (platform === 'win32') return env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'atelier-board') : join(home, '.atelier-board');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'atelier-board');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'atelier-board');
}

function expiredLock(path: string): Stats | undefined {
  const stat = statSync(path);
  if (Date.now() - stat.mtimeMs < LOCK_TIMEOUT_MS) return;
  const pid = Number(readFileSync(path, 'utf8'));
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return stat;
  try { process.kill(pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return stat;
  }
}

export function isMossLayout(doc: AtelierBoardDocument) {
  return doc.mode === 'draft' && doc.outputIntent === 'moss-layout-json';
}

export function isRegionalLayout(doc: AtelierBoardDocument) {
  return doc.mode === 'draft' && doc.outputIntent === 'regional-area';
}

export function loadExternalLocalePacks(dir = process.env.ATELIER_BOARD_LOCALE_DIR) {
  if (!dir) return;
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error('Expected a locale directory');
    let count = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      if (++count > MAX_CUSTOM_LOCALE_PACKS) break;
      const path = join(dir, entry.name);
      try {
        const info = lstatSync(path);
        if (!info.isFile() || info.size > MAX_LOCALE_PACK_BYTES) throw new Error('Invalid locale file or size');
        const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const stat = fstatSync(fd);
          if (!stat.isFile() || stat.size > MAX_LOCALE_PACK_BYTES) throw new Error('Locale file invalid or too large');
          const buffer = Buffer.allocUnsafe(MAX_LOCALE_PACK_BYTES + 1);
          let total = 0;
          while (total < buffer.length) {
            const bytesRead = readSync(fd, buffer, total, buffer.length - total, null);
            if (!bytesRead) break;
            total += bytesRead;
          }
          if (total > MAX_LOCALE_PACK_BYTES) throw new Error('Locale file too large');
          registerLocalePack(JSON.parse(buffer.subarray(0, total).toString('utf8')));
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        console.warn('Cannot load locale pack', path, error);
      }
    }
  } catch (error) {
    console.warn('Cannot read locale directory', dir, error);
  }
}

export class StateStore {
  readonly dataDir: string;
  readonly statePath: string;
  readonly contextPath: string;
  readonly mossPath: string;
  readonly regionalPath: string;
  readonly comfyWorkflowPath: string;
  readonly pngPath: string;
  readonly referenceSheetPath: string;
  readonly sketchControlPath: string;
  readonly maskControlPath: string;
  readonly targetPath: string;
  #state: BoardState;
  #lastAgentReadLayoutRevision?: number;
  #layoutHistory = new Map<number, LayoutSnapshotPreview>();
  #stateStat?: Pick<Stats, 'mtimeMs' | 'size' | 'ino'>;
  #listeners = new Set<(event: StateEvent) => void>();

  constructor(dataDir = resolveDefaultDataDir()) {
    loadExternalLocalePacks();
    this.dataDir = resolve(dataDir);
    this.statePath = join(this.dataDir, 'atelier-state.json');
    this.contextPath = join(this.dataDir, 'atelier-context.md');
    this.mossPath = join(this.dataDir, 'moss-layout.json');
    this.regionalPath = join(this.dataDir, 'regional-layout.json');
    this.comfyWorkflowPath = join(this.dataDir, 'atelier-comfyui-regional.workflow.json');
    this.pngPath = join(this.dataDir, 'annotated.png');
    this.referenceSheetPath = join(this.dataDir, 'reference-sheet.png');
    this.sketchControlPath = join(this.dataDir, 'sketch-control.png');
    this.maskControlPath = join(this.dataDir, 'inpaint-mask.png');
    this.targetPath = join(this.dataDir, 'target-reference.png');
    mkdirSync(this.dataDir, { recursive: true });

    this.#state = { document: createInitialDocument(), revision: 0, layoutRevision: 0, lastUpdatedAt: new Date().toISOString() };
    this.withWriteLock(() => this.initialize());
    this.#rememberLayout(this.#state);
  }

  private initialize() {
    let stat: Stats;
    try {
      stat = statSync(this.statePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // 悬空符号链接也是已有存档路径，避免将它当作首次启动。
      try { lstatSync(this.statePath); }
      catch (entryError) {
        if ((entryError as NodeJS.ErrnoException).code !== 'ENOENT') throw entryError;
        this.#stateStat = this.persist(this.#state);
        return;
      }
      throw error;
    }
    const raw = readFileSync(this.statePath);
    try {
      this.#state = this.parseStoredState(raw.toString('utf8'));
      this.#stateStat = stat;
    } catch {
      const timestamp = new Date().toISOString().replace(/:/g, '-');
      copyFileSync(this.statePath, join(this.dataDir, `atelier-state.corrupt.${timestamp}.json`), constants.COPYFILE_EXCL);
      this.#stateStat = this.persist(this.#state);
      console.error('画板存档校验失败，已备份并恢复为空白画板。');
      return;
    }
    const { document } = this.#state;
    if (isRegularFile(this.mossPath) && (!isMossLayout(document) || !compileMossLayout(document).valid)) {
      removeFile(this.mossPath);
    }
    if (isRegionalLayout(document)) {
      const regional = compileRegionalLayout(document);
      const workflow = compileComfyUiRegionalWorkflow(document);
      for (const [path, content] of [
        [this.contextPath, buildSemanticContext(document)],
        [this.regionalPath, regional.valid ? regional.formattedJson : undefined],
        [this.comfyWorkflowPath, workflow.valid ? workflow.formattedJson : undefined],
      ] as const) {
        if (content === undefined) {
          removeFile(path);
        } else if (!isRegularFile(path) || readFileSync(path, 'utf8') !== content) {
          writeAtomically(path, content);
        }
      }
    }
    const target = document.critique.targetImageDataUrl;
    if (target && !this.#state.targetImagePath) {
      try {
        writeAtomically(this.targetPath, decodePng(target, '复原目标图'));
        this.#state.targetImagePath = this.targetPath;
      } catch (error) {
        console.error('无法恢复复原目标图文件，已继续加载画板。', error);
        this.#state.targetImagePath = undefined;
      }
    }
  }

  private withWriteLock<T>(work: () => T): T {
    const path = join(this.dataDir, '.atelier-board.lock');
    const recovery = join(this.dataDir, '.atelier-board.lock-recovery');
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    let lock: number;
    for (;;) {
      try {
        lock = openSync(path, 'wx');
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      try {
        if (Date.now() - statSync(path).mtimeMs >= LOCK_TIMEOUT_MS) {
          // 串行回收过期锁，避免两个等待者误删彼此刚取得的锁。
          let guard: number;
          try {
            guard = openSync(recovery, 'wx');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            const stale = expiredLock(recovery);
            if (stale) {
              const latest = statSync(recovery);
              if (latest.ino === stale.ino && latest.mtimeMs === stale.mtimeMs) rmSync(recovery);
              continue;
            }
            throw error;
          }
          try {
            writeFileSync(guard, String(process.pid));
            if (expiredLock(path)) {
              rmSync(path);
              continue;
            }
          } finally {
            try { closeSync(guard); }
            finally { removeFile(recovery); }
          }
        }
      } catch (error) {
        if (!['ENOENT', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
      if (Date.now() >= deadline) throw new Error('画板正在被其他进程写入，请稍后重试');
      Atomics.wait(lockWait, 0, 0, 25);
    }
    try {
      writeFileSync(lock, String(process.pid));
      return work();
    } finally {
      try { closeSync(lock); }
      catch (error) { console.warn('无法关闭画板写入锁', error); }
      removeFile(path);
    }
  }

  private readStateFromDisk(): BoardState {
    return this.parseStoredState(readFileSync(this.statePath, 'utf8'));
  }

  private parseStoredState(raw: string): BoardState {
    const stored = persistedFields.parse(JSON.parse(raw));
    const document = parseDocument(JSON.stringify(stored.document));
    const hasReferences = Boolean(document.references?.length);
    const referenceSheetPngPath = hasReferences && stored.referenceSheetPngPath && isRegularFile(this.referenceSheetPath)
      ? this.referenceSheetPath : undefined;
    const sketchControlPngPath = stored.sketchControlPngPath && isRegularFile(this.sketchControlPath)
      && hasCleanSketchContent(document, stored.sketchControlOptions) ? this.sketchControlPath : undefined;
    const maskControlPngPath = stored.maskControlPngPath && isRegularFile(this.maskControlPath)
      && hasCleanMaskContent(document, stored.maskControlOptions ?? legacyMaskOptions) ? this.maskControlPath : undefined;
    return {
      ...stored,
      document,
      layoutRevision: currentLayoutRevision(stored),
      targetImagePath: document.critique.targetImageDataUrl && isRegularFile(this.targetPath) ? this.targetPath : undefined,
      annotatedPngPath: stored.annotatedPngPath && isRegularFile(this.pngPath) ? this.pngPath : undefined,
      referenceSheetPngPath,
      referenceSheetStale: hasReferences ? !referenceSheetPngPath || stored.referenceSheetStale === true : undefined,
      sketchControlPngPath,
      sketchControlOptions: sketchControlPngPath ? stored.sketchControlOptions : undefined,
      sketchControlPngStale: sketchControlPngPath ? stored.sketchControlPngStale === true : undefined,
      maskControlPngPath,
      maskControlOptions: maskControlPngPath ? stored.maskControlOptions : undefined,
      maskControlPngStale: maskControlPngPath ? stored.maskControlPngStale === true : undefined,
    };
  }

  reloadIfChangedOnDisk(): void {
    try {
      const stat = statSync(this.statePath);
      if (stat.mtimeMs === this.#stateStat?.mtimeMs && stat.size === this.#stateStat.size && stat.ino === this.#stateStat.ino) return;
      this.#state = this.readStateFromDisk();
      this.#stateStat = stat;
      this.#rememberLayout(this.#state);
    } catch {
      // 文件临时缺失或内容未通过校验时，继续使用上一次有效状态。
      return;
    }
    this.publish({ revision: this.#state.revision, source: 'disk' });
  }

  get state(): BoardState {
    this.reloadIfChangedOnDisk();
    return this.#state;
  }

  #rememberLayout(state: BoardState): void {
    const revision = currentLayoutRevision(state);
    if (this.#layoutHistory.has(revision)) return;
    this.#layoutHistory.set(revision, buildLayoutSnapshotPreview(state.document, revision));
    if (this.#layoutHistory.size > 16) this.#layoutHistory.delete(this.#layoutHistory.keys().next().value!);
  }

  markAgentReadLayout(layoutRevision?: number): number {
    const state = this.state;
    const current = currentLayoutRevision(state);
    const revision = layoutRevision ?? current;
    if (revision === current) this.#rememberLayout(state);
    this.#lastAgentReadLayoutRevision = revision;
    return revision;
  }

  subscribe(listener: (event: StateEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  sync(input: z.infer<typeof syncInput>, source: string): BoardState {
    const previous = this.state;
    const fallbackLocale = previous.document.locale;
    const locale = resolveBoardLocale(input.document.locale ?? fallbackLocale);
    if (input.baseRevision !== undefined && input.baseRevision !== previous.revision) {
      throw new RevisionConflict(previous.revision, locale);
    }
    let document = input.document.locale === undefined && fallbackLocale !== undefined
      ? { ...input.document, locale: fallbackLocale } : input.document;
    const critique = document.critique;
    if (critique && typeof critique === 'object' && !Array.isArray(critique)) {
      const restored = { ...critique } as Record<string, unknown>;
      for (const field of ['imageDataUrl', 'targetImageDataUrl'] as const) {
        if (restored[field] !== UNCHANGED_IMAGE_REF) continue;
        const image = previous.document.critique[field];
        if (!image) throw new RevisionConflict(previous.revision, locale);
        restored[field] = image;
      }
      document = { ...document, critique: restored };
    }
    if (Array.isArray(document.references)) {
      const previousImages = new Map(previous.document.references?.map(asset => [asset.id, asset.imageDataUrl]));
      const references = document.references.map((raw: unknown) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
        const asset = raw as Record<string, unknown>;
        if (asset.imageDataUrl !== UNCHANGED_IMAGE_REF) return raw;
        const imageDataUrl = typeof asset.id === 'string' ? previousImages.get(asset.id) : undefined;
        if (!imageDataUrl) throw new RevisionConflict(previous.revision, locale);
        return { ...asset, imageDataUrl };
      });
      document = { ...document, references };
    }
    const parsed = parseDocument(JSON.stringify(document), locale);
    return this.update(previous, parsed, input.source ?? source, {
      submitted: input.submitted,
      png: input.annotatedPngBase64 === undefined ? undefined : decodePng(input.annotatedPngBase64, translateCore(locale, 'bridge.annotated'), locale),
      referenceSheetPng: input.referenceSheetPngBase64 === undefined ? undefined
        : decodePng(input.referenceSheetPngBase64, translateCore(locale, 'bridge.referenceSheet'), locale),
      sketchControlPng: decodeControlPng(input.sketchControlPngBase64, translateCore(locale, 'bridge.sketch'), locale, parsed.canvas),
      maskControlPng: decodeControlPng(input.maskControlPngBase64, translateCore(locale, 'bridge.mask'), locale, parsed.canvas),
      sketchControlOptions: input.sketchControlOptions,
      maskControlOptions: input.maskControlOptions,
    });
  }

  pushDraft(input: z.infer<typeof draftInput>): BoardState {
    const previous = this.state;
    const current = previous.document;
    const { keepMode, basedOnLayoutRevision, ...draft } = input;
    const hasDraftContent = [draft.elements, draft.mossJson, draft.summary, draft.camera, draft.sketches, draft.outputIntent, draft.canvas, draft.vectors]
      .some(value => value !== undefined);
    const mode = keepMode === true ? current.mode
      : hasDraftContent ? 'draft' : draft.critiqueSuggestions !== undefined ? 'critique' : current.mode;
    if (!Object.values(draft).some(value => value !== undefined)) return previous;
    const currentLayoutRev = currentLayoutRevision(previous);
    const locale = resolveBoardLocale(current.locale);
    input.elements?.forEach(({ bbox: [x1, y1, x2, y2], strength }, index) => {
      if (x1 >= x2 || y1 >= y2) throw new Error(translateCore(locale, 'bridge.invalidBox', index + 1));
      if (strength !== undefined && !isValidRegionStrength(strength)) throw new Error(translateCore(locale, 'bridge.invalidStrength', index + 1, MIN_REGION_STRENGTH, MAX_REGION_STRENGTH));
    });
    const fallbackCanvas = { ...current.canvas, ...input.canvas };
    if (!isValidCanvasSize(fallbackCanvas.width, fallbackCanvas.height)) throw new Error(canvasSizeError(locale));
    const imported = input.mossJson === undefined ? undefined : parseMossJsonToDraft(input.mossJson, fallbackCanvas, locale);
    const canvas = imported?.canvas ?? fallbackCanvas;
    const draftElements = input.elements?.map(({ rotation, strength, facingYaw, ...element }, index) => {
      const roundedStrength = strength === undefined ? undefined : Math.round(strength * 100) / 100;
      return {
        ...element, ...(rotation !== undefined && rotation !== 0 ? { rotation } : {}),
        ...(roundedStrength !== undefined && roundedStrength !== 1 ? { strength: roundedStrength } : {}),
        ...(facingYaw !== undefined && { facingYaw: normalizeFacingYaw(facingYaw) }),
        bbox: element.bbox as DraftElement['bbox'], id: createId('el'), kind: element.kind ?? (element.text ? 'text' : 'subject'),
        caption: element.caption ?? '', locked: element.locked ?? false, zIndex: index + 1,
      } satisfies DraftElement;
    }) ?? imported?.elements ?? current.draftElements;
    const profile = input.promptProfile;
    const promptLanguage = profile?.promptLanguage ?? current.promptProfile?.promptLanguage ?? 'en';
    const customPromptLanguage = promptLanguage === 'custom'
      ? (profile?.customPromptLanguage ?? current.promptProfile?.customPromptLanguage)?.trim() : undefined;
    const customModel = profile?.targetModel === 'custom' ? profile.customModel?.trim() : undefined;
    const critiqueItems = scaleCritiqueItems(current.critique.items, current.canvas, canvas);
    const pendingSuggestions = draft.critiqueSuggestions === undefined
      ? scaleCritiqueSuggestions(current.critique.suggestions, current.canvas, canvas) : undefined;
    const document: AtelierBoardDocument = {
      ...current,
      mode,
      ...(profile && { promptProfile: {
        targetModel: profile.targetModel,
        promptLanguage,
        ...(customPromptLanguage && { customPromptLanguage }),
        ...(customModel && { customModel }),
      } }),
      outputIntent: input.outputIntent ?? (imported ? 'moss-layout-json' : current.outputIntent),
      canvas,
      summary: {
        ...current.summary,
        ...(imported && { meta: imported.summaryMeta, caption: imported.summaryCaption }),
        ...input.summary,
      },
      draftElements,
      ...carryDraftAnnotations(current, canvas, draftElements, critiqueItems),
      critique: {
        ...current.critique, items: critiqueItems, suggestions: pendingSuggestions,
        suggestionsMeta: pendingSuggestions?.length ? current.critique.suggestionsMeta : undefined,
      },
    };
    if (input.palette !== undefined) {
      const palette = {
        ...input.palette,
        swatches: (input.palette.swatches ?? []).map(swatch => ({ ...swatch, hex: swatch.hex.toUpperCase() })),
      };
      document.palette = hasActivePalette(palette) ? palette : undefined;
    }
    if (input.critiqueSuggestions !== undefined) {
      const effectiveBasedOn = basedOnLayoutRevision ?? this.#lastAgentReadLayoutRevision;
      const staleSuggestions = effectiveBasedOn !== undefined && effectiveBasedOn < currentLayoutRev;
      const basedOnLayout = staleSuggestions ? this.#layoutHistory.get(effectiveBasedOn) : undefined;
      // 仅在输入未指定画幅时，用生成建议的旧画幅解释坐标。
      const suggestionCanvas = (input.canvas === undefined && !imported ? basedOnLayout?.canvas : undefined) ?? canvas;
      const suggestions = input.critiqueSuggestions.map(({ bbox, targetBbox, rotation, targetRotation, comment = '', ...suggestion }, index) => {
        function checkedBox(box: number[] | undefined, field: string): BBoxXYXY {
          if (!box || box.length !== 4 || !isBBoxWithinCanvas(box as BBoxXYXY, suggestionCanvas)) {
            throw new Error(translateCore(locale, 'bridge.invalidSuggestion', index + 1, field, suggestionCanvas.width, suggestionCanvas.height));
          }
          return box as BBoxXYXY;
        }
        return {
          ...suggestion, id: createId('sug'), comment,
          actualBbox: checkedBox(bbox, 'bbox'), actualRotation: rotation,
          ...(suggestion.op === 'move' && { targetBbox: checkedBox(targetBbox, 'targetBbox'), targetRotation }),
        } satisfies CritiqueSuggestion;
      });
      document.critique.suggestions = suggestions.length ? scaleCritiqueSuggestions(suggestions, suggestionCanvas, canvas) : undefined;
      if (document.critique.suggestions?.length && staleSuggestions) {
        document.critique.suggestionsMeta = {
          basedOnOlderLayout: true, basedOnLayoutRevision: effectiveBasedOn, ...(basedOnLayout && { basedOnLayout }),
        };
      }
    }
    if (input.camera) {
      const { shotSize, angle, lens, dof, horizon, focusElementIndex } = input.camera;
      const focusElementId = focusElementIndex === undefined ? undefined
        : indexedDraftElement(draftElements, focusElementIndex, 'focusElementIndex', locale).id;
      document.camera = [shotSize, angle, lens, dof].some(value => value && value !== 'auto') || horizon?.enabled || focusElementId
        ? { shotSize, angle, lens, dof, horizon, focusElementId } : undefined;
    }
    if (input.vectors) {
      const endpoint = (point: BoardVector['from'], index: number | undefined, field: string) => {
        if (index === undefined) return { point, anchor: undefined };
        const { bbox, rotation, id } = indexedDraftElement(draftElements, index, field, locale);
        // 框外端点先投影到旋转框，再按画幅边界限制坐标。
        const anchor = computeVectorAnchor(point, bbox, rotation, id, Infinity)!;
        return { point: clampPoint(resolveAnchoredPoint(bbox, rotation, anchor), canvas.width, canvas.height), anchor };
      };
      document.vectors = input.vectors.map((vector, index) => {
        const { label, kind = 'direction', comment = '', depthHint, fromElementIndex, toElementIndex, lightTemp, lightQuality, lightColor } = vector;
        const { point: from, anchor: fromAnchor } = endpoint(vector.from as BoardVector['from'], fromElementIndex, 'fromElementIndex');
        const { point: to, anchor: toAnchor } = endpoint(vector.to as BoardVector['to'], toElementIndex, 'toElementIndex');
        if (from[0] === to[0] && from[1] === to[1]) {
          throw new Error(translateCore(locale, 'bridge.invalidArrow', index + 1));
        }
        return {
          id: createId('vector'), label, kind, comment, depthHint, from, to,
          fromAnchor, toAnchor,
          ...(kind === 'light' && {
            lightTemp: lightTemp === 'auto' ? undefined : lightTemp,
            lightQuality: lightQuality === 'auto' ? undefined : lightQuality,
            lightColor,
          }),
        };
      });
    }
    if (input.sketches) {
      document.sketches = input.sketches.map(({ points, kind = 'flow', label = '', comment = '', color }, index) => {
        const clamped = points.map(({ x, y }) => clampPoint([x, y], canvas.width, canvas.height));
        const simplified = simplifySketchPoints(clamped, 4, MAX_SKETCH_POINTS);
        const [first] = simplified;
        if (!simplified.some(([x, y]) => x !== first[0] || y !== first[1])) {
          throw new Error(translateCore(locale, 'bridge.invalidSketch', index + 1));
        }
        return { id: createId('sketch'), kind, label, comment, color, points: simplified };
      });
    }
    const next = this.update(previous, parseDocument(JSON.stringify(document), locale), 'mcp');
    // 建议回写及其自动切换模式不代表 AI 已读取用户的新布局。
    if (hasDraftContent || (input.palette !== undefined && !isDeepStrictEqual(current.palette, next.document.palette))) {
      this.markAgentReadLayout(currentLayoutRevision(next));
    }
    return next;
  }

  syncPromptFromAgent(raw: z.infer<typeof agentPromptInput>): BoardState {
    const {
      positivePrompt, negativePrompt, advanceRound, note, syncGhostBlueprint, markItemsResolved, clearSourceParams,
      basedOnLayoutRevision, ...sourceParams
    } = agentPromptInput.parse(raw);
    const previous = this.state;
    const currentLayoutRev = currentLayoutRevision(previous);
    const effectiveBasedOn = basedOnLayoutRevision ?? this.#lastAgentReadLayoutRevision;
    const staleBasedOnOldLayout = effectiveBasedOn !== undefined && effectiveBasedOn < currentLayoutRev;
    const current = previous.document;
    const { critique } = current;
    const context: CritiqueSourceContext = {
      ...(clearSourceParams ? undefined : critique.sourceContext), ...sourceParams, source: 'atelier-ai', positivePrompt,
      negativePrompt: negativePrompt === undefined ? critique.sourceContext?.negativePrompt
        : negativePrompt.trim() ? negativePrompt : undefined,
    };
    if (staleBasedOnOldLayout) {
      context.basedOnOlderLayout = true;
      context.basedOnLayoutRevision = effectiveBasedOn;
      context.basedOnLayout = this.#layoutHistory.get(effectiveBasedOn);
    } else {
      delete context.basedOnOlderLayout;
      delete context.basedOnLayoutRevision;
      delete context.basedOnLayout;
    }
    const { sourceContext, imageName } = critique;
    const previousContext = sourceContext && (sourceContext.positivePrompt.trim() || sourceContext.negativePrompt?.trim())
      ? sourceContext : undefined;
    if ((previousContext && !fitsPromptHistoryEntry(previousContext)) || !fitsPromptHistoryEntry(context)) {
      throw new Error(translator(resolveBoardLocale(current.locale))('promptSnapshotTooLarge'));
    }
    const imported = parseSourceMossDraft({ positivePrompt }, current.canvas);
    if (!clearSourceParams) context.hasMossLayout = Boolean(imported);
    const blueprint = !staleBasedOnOldLayout && syncGhostBlueprint !== false ? imported : undefined;
    const nextRound = critique.round + (advanceRound ? 1 : 0);
    const revisionNote = note?.trim() || undefined;
    let history = critique.history;
    if (previousContext) {
      history = appendPromptHistory(history, createPromptHistoryEntry(previousContext, { round: critique.round, imageName }));
    }
    history = appendPromptHistory(history, createPromptHistoryEntry(context, { round: nextRound, imageName, note: revisionNote }));
    const canvas = blueprint?.canvas ?? current.canvas;
    const critiqueItems = scaleCritiqueItems(critique.items, current.canvas, canvas);
    const suggestions = advanceRound || markItemsResolved ? undefined
      : scaleCritiqueSuggestions(critique.suggestions, current.canvas, canvas);
    const nextDoc: AtelierBoardDocument = {
      ...current,
      canvas,
      draftElements: blueprint?.elements ?? current.draftElements,
      ...(blueprint && {
        ...carryDraftAnnotations(current, canvas, blueprint.elements, critiqueItems),
        summary: { ...current.summary, meta: blueprint.summaryMeta, caption: blueprint.summaryCaption },
        outputIntent: 'moss-layout-json',
      }),
      critique: {
        ...critique,
        items: markItemsResolved && !staleBasedOnOldLayout ? resolveOpenItems(critiqueItems) : critiqueItems,
        suggestions,
        suggestionsMeta: suggestions?.length ? critique.suggestionsMeta : undefined,
        round: nextRound,
        strategy: staleBasedOnOldLayout || critique.sourceContext?.positivePrompt.trim() || critique.strategy === 'iterative-restore'
          ? critique.strategy : undefined,
        sourceContext: context,
        history,
      },
    };
    const validated = parseDocument(JSON.stringify(nextDoc), resolveBoardLocale(current.locale));
    const next = this.update(previous, validated, 'mcp', { agentPromptNote: revisionNote });
    if (blueprint && currentLayoutRevision(next) > currentLayoutRev) this.markAgentReadLayout(currentLayoutRevision(next));
    return next;
  }

  setMode(mode?: AtelierBoardDocument['mode']): BoardState {
    const previous = this.state;
    return !mode || mode === previous.document.mode ? previous : this.update(previous, { ...previous.document, mode }, 'mcp');
  }

  private update(base: BoardState, document: AtelierBoardDocument, source: string, options: {
    submitted?: boolean; png?: Buffer; referenceSheetPng?: Buffer; agentPromptNote?: string;
    sketchControlPng?: Buffer | null; maskControlPng?: Buffer | null;
    sketchControlOptions?: BoardState['sketchControlOptions']; maskControlOptions?: BoardState['maskControlOptions'];
  } = {}) {
    const locale = resolveBoardLocale(document.locale);
    if (!isValidCanvasSize(document.canvas.width, document.canvas.height)) throw new Error(canvasSizeError(locale));
    const timestamp = new Date().toISOString();
    const previous = base.document;
    const changedImage = document.critique.imageDataUrl !== previous.critique.imageDataUrl;
    const changedComparisonImage = document.mode === 'critique' && document.critique.targetImageDataUrl && changedImage;
    const changedReferences = !isDeepStrictEqual(document.references ?? [], previous.references ?? []);
    const changedLocale = locale !== resolveBoardLocale(previous.locale)
      || normalizeLocaleTag(document.locale) !== normalizeLocaleTag(previous.locale);
    const changedMode = document.mode !== previous.mode;
    const changedSketch = !isDeepStrictEqual(document.canvas, previous.canvas)
      || !isDeepStrictEqual(document.sketches ?? [], previous.sketches ?? []);
    const changedGeometryOrAnnotations = changedMode || changedSketch
      || !isDeepStrictEqual(document.draftElements, previous.draftElements)
      || !isDeepStrictEqual(document.critique.items, previous.critique.items);
    const changedVisual = changedLocale || changedGeometryOrAnnotations || changedImage || changedReferences
      || document.critique.targetImageDataUrl !== previous.critique.targetImageDataUrl
      || (document.mode === 'draft' && document.outputIntent !== previous.outputIntent)
      || !isDeepStrictEqual(document.camera, previous.camera)
      || !isDeepStrictEqual(document.vectors ?? [], previous.vectors ?? [])
      || !isDeepStrictEqual(document.palette, previous.palette);
    const hasReferences = Boolean(document.references?.length);
    const referenceSheetPng = hasReferences ? options.referenceSheetPng : undefined;
    const referenceSheetPngPath = hasReferences && (referenceSheetPng || base.referenceSheetPngPath && isRegularFile(this.referenceSheetPath))
      ? this.referenceSheetPath : undefined;
    const sketchOpts = options.sketchControlPng === undefined ? base.sketchControlOptions : options.sketchControlOptions;
    const storedMaskOpts = options.maskControlPng === undefined ? base.maskControlOptions : options.maskControlOptions;
    const maskOpts = storedMaskOpts ?? legacyMaskOptions;
    const hasSketchControl = options.sketchControlPng !== null && hasCleanSketchContent(document, sketchOpts);
    const hasMaskControl = options.maskControlPng !== null && hasCleanMaskContent(document, maskOpts);
    const sketchControlPng = hasSketchControl ? options.sketchControlPng ?? undefined : undefined;
    const maskControlPng = hasMaskControl ? options.maskControlPng ?? undefined : undefined;
    const sketchControlPngPath = hasSketchControl && (sketchControlPng || base.sketchControlPngPath && isRegularFile(this.sketchControlPath))
      ? this.sketchControlPath : undefined;
    const maskControlPngPath = hasMaskControl && (maskControlPng || base.maskControlPngPath && isRegularFile(this.maskControlPath))
      ? this.maskControlPath : undefined;
    const next: BoardState = {
      document,
      revision: base.revision + 1,
      layoutRevision: currentLayoutRevision(base) + (hasLayoutChanged(previous, document) ? 1 : 0),
      lastUpdatedAt: timestamp,
      lastSubmittedAt: options.submitted ? timestamp : base.lastSubmittedAt,
      annotatedPngPath: options.png || (!changedComparisonImage && base.annotatedPngPath && isRegularFile(this.pngPath))
        ? this.pngPath : undefined,
      annotatedPngStale: options.png ? false : changedVisual || base.annotatedPngStale,
      referenceSheetPngPath,
      referenceSheetStale: hasReferences ? !referenceSheetPng && (
        !referenceSheetPngPath || base.referenceSheetStale === true || changedLocale || changedReferences
        || !isDeepStrictEqual(referenceSheetInputs(document), referenceSheetInputs(previous))
      ) : undefined,
      sketchControlPngPath,
      sketchControlOptions: sketchControlPngPath ? sketchOpts : undefined,
      sketchControlPngStale: sketchControlPngPath ? !sketchControlPng && (
        base.sketchControlPngStale === true
        || !isDeepStrictEqual(sketchControlRenderSignature(previous, sketchOpts), sketchControlRenderSignature(document, sketchOpts))
      ) : undefined,
      maskControlPngPath,
      maskControlOptions: maskControlPngPath ? storedMaskOpts : undefined,
      maskControlPngStale: maskControlPngPath ? !maskControlPng && (
        base.maskControlPngStale === true
        || !isDeepStrictEqual(maskControlRenderSignature(previous, maskOpts), maskControlRenderSignature(document, maskOpts))
      ) : undefined,
    };
    const target = document.critique.targetImageDataUrl;
    next.targetImagePath = target ? this.targetPath : undefined;
    next.agentPromptNote = Object.hasOwn(options, 'agentPromptNote') ? options.agentPromptNote : base.agentPromptNote;
    const targetPng = target && (target !== previous.critique.targetImageDataUrl || !isRegularFile(this.targetPath))
      ? decodePng(target, translateCore(locale, 'bridge.target'), locale) : undefined;
    this.withWriteLock(() => {
      // 锁内直接读取磁盘版本，避免依赖毫秒时间戳判断并发写入。
      const raw = readFileSync(this.statePath, 'utf8');
      try {
        const latest = persistedFields.shape.revision.parse(JSON.parse(raw)?.revision);
        if (latest !== base.revision) throw new RevisionConflict(latest, locale);
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
        // 损坏的磁盘版本沿用当前已校验状态，仍在互斥区内恢复写入。
      }
      this.#stateStat = this.persist(next, { png: options.png, targetPng, referenceSheetPng, sketchControlPng, maskControlPng });
      this.#state = next;
      this.#rememberLayout(next);
    });
    this.publish({ revision: next.revision, source });
    return next;
  }

  private publish(event: StateEvent) {
    for (const listener of this.#listeners) {
      try { listener(event); }
      catch (error) { console.error('画板状态通知失败', error); }
    }
  }

  private persist(state: BoardState, {
    png, targetPng, referenceSheetPng, sketchControlPng, maskControlPng,
  }: { png?: Buffer; targetPng?: Buffer; referenceSheetPng?: Buffer; sketchControlPng?: Buffer; maskControlPng?: Buffer } = {}) {
    const { document } = state;
    const context = buildSemanticContext(document);
    const moss = isMossLayout(document) ? compileMossLayout(document) : undefined;
    const regional = isRegionalLayout(document) ? compileRegionalLayout(document) : undefined;
    const comfyWorkflow = isRegionalLayout(document) ? compileComfyUiRegionalWorkflow(document) : undefined;
    const artifacts: [string, string | Buffer | undefined][] = [
      [this.contextPath, context],
      [this.mossPath, moss?.valid ? moss.finalSingleLineJson : undefined],
      [this.regionalPath, regional?.valid ? regional.formattedJson : undefined],
      [this.comfyWorkflowPath, comfyWorkflow?.valid ? comfyWorkflow.formattedJson : undefined],
      [this.pngPath, png],
      [this.targetPath, targetPng],
      [this.referenceSheetPath, referenceSheetPng],
      [this.sketchControlPath, sketchControlPng],
      [this.maskControlPath, maskControlPng],
    ];
    const staged: [string, string][] = [];
    const backups = new Map<string, string>();
    const promoted: string[] = [];
    let stat: Stats;
    try {
      for (const [path, content] of artifacts) {
        if (content === undefined) continue;
        writableTargetExists(path);
        const temporary = `${path}.${randomUUID()}.tmp`;
        staged.push([temporary, path]);
        writeFileSync(temporary, content);
      }
      for (const [temporary, path] of staged) {
        if (writableTargetExists(path)) {
          const backup = `${path}.${randomUUID()}.bak`;
          renameSync(path, backup);
          backups.set(path, backup);
        }
        renameSync(temporary, path);
        promoted.push(path);
      }
      stat = writeAtomically(this.statePath, JSON.stringify(state, null, 2));
    } catch (error) {
      // 先恢复最新改动的产物，保留无法还原的备份以供恢复。
      for (const [, path] of [...staged].reverse()) {
        const backup = backups.get(path);
        if (backup) {
          try { renameSync(backup, path); }
          catch (rollbackError) { console.warn('无法还原画板产物', path, rollbackError); }
        } else if (promoted.includes(path)) {
          removeFile(path);
        }
      }
      throw error;
    } finally {
      for (const [temporary] of staged) removeFile(temporary);
    }
    for (const backup of backups.values()) removeFile(backup);
    if (!moss?.valid) removeFile(this.mossPath);
    if (!regional?.valid) removeFile(this.regionalPath);
    if (!comfyWorkflow?.valid) removeFile(this.comfyWorkflowPath);
    if (!state.targetImagePath) removeFile(this.targetPath);
    if (!state.annotatedPngPath) removeFile(this.pngPath);
    if (!document.references?.length) removeFile(this.referenceSheetPath);
    if (!state.sketchControlPngPath) removeFile(this.sketchControlPath);
    if (!state.maskControlPngPath) removeFile(this.maskControlPath);
    return stat;
  }
}
