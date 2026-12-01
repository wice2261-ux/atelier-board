import { randomUUID } from 'node:crypto';
import { closeSync, openSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parseDocument } from '../src/adapters/clipboard-file';
import { UNCHANGED_IMAGE_REF } from '../src/adapters/port';
import { pngChunkCrc } from '../src/core/png';
import { parseSourceMossDraft } from '../src/core/comfy-metadata';
import { compileMossLayout, parseMossJsonToDraft } from '../src/core/moss-compiler';
import { appendPromptHistory, createPromptHistoryEntry, fitsPromptHistoryEntry } from '../src/core/prompt-history';
import { referenceSheetInputs } from '../src/core/reference-sheet';
import { compileRegionalLayout } from '../src/core/regional-compiler';
import { CANVAS_SIZE_ERROR, canvasSizeError, isValidCanvasSize, isValidRegionStrength, MAX_CANVAS_EDGE, MAX_REGION_STRENGTH,
  MAX_PROMPT_LENGTH, MAX_PROMPT_LORAS, MIN_REGION_STRENGTH, PROMPT_LANGUAGE_KEYS, TARGET_MODEL_KEYS, createId, createInitialDocument, resolveBoardLocale, resolveOpenItems,
  type AtelierBoardDocument, type BoardLocale, type BoardVector, type CritiqueSourceContext, type DraftElement } from '../src/core/schema';
import { buildSemanticContext } from '../src/core/semantic-lens';
import { translator } from '../src/i18n';

export interface BoardState {
  document: AtelierBoardDocument;
  revision: number;
  lastUpdatedAt: string;
  lastSubmittedAt?: string;
  annotatedPngPath?: string;
  annotatedPngStale?: boolean;
  referenceSheetPngPath?: string;
  referenceSheetStale?: boolean;
  targetImagePath?: string;
  agentPromptNote?: string;
}

export interface StateEvent {
  revision: number;
  source: string;
}

export const syncInput = z.object({
  // 工程字段由 parseDocument 统一校验，保留完整的原图基底上下文。
  document: z.record(z.string(), z.unknown()),
  annotatedPngBase64: z.string().optional(),
  referenceSheetPngBase64: z.string().optional(),
  submitted: z.boolean().optional(),
  baseRevision: z.number().int().nonnegative().optional(),
  source: z.string().max(128).optional(),
});

export const draftInput = z.object({
  keepMode: z.boolean().optional().describe('Keep the current mode when true, for example to show a Ghost Blueprint over the critique image. Defaults to false (switch to Draft Layout).'),
  mossJson: z.string().optional().describe('Supply either mossJson or elements. If both are supplied, elements overrides the imported element list.'),
  outputIntent: z.enum(['spatial-discussion', 'moss-layout-json', 'regional-area']).optional(),
  promptProfile: z.object({
    targetModel: z.enum(TARGET_MODEL_KEYS),
    customModel: z.string().max(120).optional(),
    promptLanguage: z.enum(PROMPT_LANGUAGE_KEYS).optional(),
  }).optional().describe('Optional target image model preset and prompt language preference.'),
  canvas: z.object({ width: z.number().int().positive().max(MAX_CANVAS_EDGE, CANVAS_SIZE_ERROR), height: z.number().int().positive().max(MAX_CANVAS_EDGE, CANVAS_SIZE_ERROR) })
    .refine(({ width, height }) => isValidCanvasSize(width, height), CANVAS_SIZE_ERROR).optional(),
  summary: z.object({
    caption: z.string().optional(), visualFocus: z.string().optional(),
    feeling: z.string().optional(), meta: z.array(z.string()).optional(),
  }).optional(),
  elements: z.array(z.object({
    kind: z.enum(['subject', 'text', 'region', 'foreground']).optional(),
    label: z.string(), caption: z.string().optional(), text: z.string().optional(),
    bbox: z.array(z.number()).length(4).describe('Bounding box [x1, y1, x2, y2] in absolute pixels with a top-left origin. Requires x1 < x2 and y1 < y2. Use absolute coordinates here instead of centered MOSS yxyx coordinates.'),
    rotation: z.number().min(-180).max(180).optional().describe('Optional clockwise rotation in degrees around the box center (-180 to 180).'),
    strength: z.number().min(MIN_REGION_STRENGTH).max(MAX_REGION_STRENGTH).optional()
      .describe('Optional regional strength (0.1 to 2.0, defaults to 1.0) for Regional Area output.'),
    locked: z.boolean().optional(),
  })).optional().describe('Supply either mossJson or elements. If both are supplied, elements overrides the imported element list.'),
  vectors: z.array(z.object({
    kind: z.enum(['light', 'gaze', 'direction']).optional(),
    label: z.string(),
    comment: z.string().optional(),
    from: z.array(z.number()).length(2).describe('Arrow start [x, y] in absolute pixels with a top-left origin.'),
    to: z.array(z.number()).length(2).describe('Arrow end [x, y] in absolute pixels with a top-left origin.'),
    depthHint: z.enum(['neutral', 'toward-camera', 'away-from-camera']).optional(),
  })).optional().describe('Optional composition arrows for key light, gaze, or direction. Both endpoints are [x, y] in pixels with a top-left origin.'),
});

export const agentPromptInput = z.object({
  positivePrompt: z.string().max(MAX_PROMPT_LENGTH).trim().min(1).describe('Full updated positive prompt in the requested language (English, Chinese, or mixed). Accepts MOSS JSON.'),
  negativePrompt: z.string().max(MAX_PROMPT_LENGTH).optional().describe('Full negative prompt. Omit to keep the existing prompt, or pass an empty string to clear it.'),
  model: z.string().optional(),
  loras: z.array(z.object({
    name: z.string(),
    strengthModel: z.number().optional(),
    strengthClip: z.number().optional(),
  })).max(MAX_PROMPT_LORAS).optional(),
  sampler: z.string().optional(),
  scheduler: z.string().optional(),
  steps: z.number().int().positive().optional(),
  cfg: z.number().optional(),
  guidance: z.number().optional(),
  seed: z.number().int().nonnegative().optional(),
  shift: z.number().optional(),
  advanceRound: z.boolean().optional().describe('Advance the critique round manually. Loading a new output image already advances the round, so leave this false for routine revisions.'),
  markItemsResolved: z.boolean().optional().describe('Mark open critique items as resolved. Users can reopen them in the sidebar.'),
  note: z.string().optional().describe('Short revision note to save with the prompt.'),
  syncGhostBlueprint: z.boolean().optional().describe('Defaults to true. Update the Ghost Blueprint and summary when positivePrompt contains valid MOSS JSON. Set false to skip.'),
  clearSourceParams: z.boolean().optional().describe('Clear source model, LoRA, sampling, and size settings when changing models or workflows.'),
});

export class RevisionConflict extends Error {
  constructor(readonly revision: number, locale: BoardLocale = 'zh') {
    super(locale === 'en' ? `The board is now at revision ${revision}. Fetch the latest state and retry.` : `画板已更新到版本 ${revision}，请拉取最新状态后重试`);
  }
}

const persistedFields = z.object({
  revision: z.number().int().nonnegative(),
  lastUpdatedAt: z.string(),
  lastSubmittedAt: z.string().optional(),
  annotatedPngPath: z.string().optional(),
  annotatedPngStale: z.boolean().optional(),
  referenceSheetPngPath: z.string().optional(),
  referenceSheetStale: z.boolean().optional(),
  targetImagePath: z.string().optional(),
  agentPromptNote: z.string().optional(),
  document: z.unknown(),
});

function writeAtomically(path: string, content: string | Buffer) {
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
  let hasImageData = false;
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const size = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const next = offset + 12 + size;
    if (size > 0x7fffffff || next > buffer.length || !/^[A-Za-z]{4}$/.test(type)) return false;
    if (pngChunkCrc(buffer.subarray(offset + 4, next - 4)) !== buffer.readUInt32BE(next - 4)) return false;
    if (type === 'IHDR' && offset !== 8) return false;
    if (type === 'IDAT' && size > 0) hasImageData = true;
    if (type === 'IEND') return hasImageData && size === 0 && next === buffer.length;
    offset = next;
  }
  return false;
}

function decodePng(value: string, label = '标注图', locale: BoardLocale = 'zh'): Buffer {
  const encoded = value.replace(/^data:image\/png;base64,/, '').replace(/[ \t\r\n\f]/g, '');
  const png = Buffer.from(encoded, 'base64');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1
    || (encoded.endsWith('=') && encoded.length % 4 !== 0) || !validatePngBuffer(png)) {
    throw new Error(locale === 'en' ? `${label} must be a complete PNG with each side at most 16384 pixels` : label + '必须为完整的 PNG，且宽高不超过 16384 像素');
  }
  return png;
}

const LOCK_TIMEOUT_MS = 10_000;
const lockWait = new Int32Array(new SharedArrayBuffer(4));

export function isMossLayout(doc: AtelierBoardDocument) {
  return doc.mode === 'draft' && doc.outputIntent === 'moss-layout-json';
}

export function isRegionalLayout(doc: AtelierBoardDocument) {
  return doc.mode === 'draft' && doc.outputIntent === 'regional-area';
}

export class StateStore {
  readonly dataDir: string;
  readonly statePath: string;
  readonly contextPath: string;
  readonly mossPath: string;
  readonly regionalPath: string;
  readonly pngPath: string;
  readonly referenceSheetPath: string;
  readonly targetPath: string;
  #state: BoardState;
  #stateStat?: Pick<Stats, 'mtimeMs' | 'size' | 'ino'>;
  #listeners = new Set<(event: StateEvent) => void>();

  constructor(dataDir = '.atelier-board-data') {
    this.dataDir = resolve(dataDir);
    this.statePath = join(this.dataDir, 'atelier-state.json');
    this.contextPath = join(this.dataDir, 'atelier-context.md');
    this.mossPath = join(this.dataDir, 'moss-layout.json');
    this.regionalPath = join(this.dataDir, 'regional-layout.json');
    this.pngPath = join(this.dataDir, 'annotated.png');
    this.referenceSheetPath = join(this.dataDir, 'reference-sheet.png');
    this.targetPath = join(this.dataDir, 'target-reference.png');
    mkdirSync(this.dataDir, { recursive: true });

    this.#state = { document: createInitialDocument(), revision: 0, lastUpdatedAt: new Date().toISOString() };
    this.withWriteLock(() => this.initialize());
  }

  private initialize() {
    if (!existsSync(this.statePath)) {
      this.#stateStat = this.persist(this.#state);
      return;
    }

    try {
      const stat = statSync(this.statePath);
      this.#state = this.readStateFromDisk();
      this.#stateStat = stat;
    } catch {
      const timestamp = new Date().toISOString().replace(/:/g, '-');
      console.error('画板存档读取或校验失败，已回退到初始画板。');
      try {
        copyFileSync(this.statePath, join(this.dataDir, `atelier-state.corrupt.${timestamp}.json`), constants.COPYFILE_EXCL);
      } catch {
        console.error('无法备份损坏的画板存档。');
      }
      try {
        this.#stateStat = this.persist(this.#state);
      } catch {
        console.error('无法保存恢复后的画板，当前使用内存状态。');
      }
      return;
    }
    const target = this.#state.document.critique.targetImageDataUrl;
    if (target && !existsSync(this.targetPath)) {
      try {
        writeAtomically(this.targetPath, decodePng(target, '复原目标图'));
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
          const guard = openSync(recovery, 'wx');
          try {
            if (Date.now() - statSync(path).mtimeMs >= LOCK_TIMEOUT_MS) {
              const pid = Number(readFileSync(path, 'utf8'));
              let alive = Number.isSafeInteger(pid) && pid > 0;
              if (alive) {
                try { process.kill(pid, 0); }
                catch (error) { alive = (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
              }
              if (!alive) {
                rmSync(path);
                continue;
              }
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
    const stored = persistedFields.parse(JSON.parse(readFileSync(this.statePath, 'utf8')));
    const document = parseDocument(JSON.stringify(stored.document));
    const hasReferences = Boolean(document.references?.length);
    const referenceSheetPngPath = hasReferences && stored.referenceSheetPngPath && existsSync(this.referenceSheetPath)
      ? this.referenceSheetPath : undefined;
    return {
      ...stored,
      document,
      targetImagePath: document.critique.targetImageDataUrl ? this.targetPath : undefined,
      annotatedPngPath: stored.annotatedPngPath && existsSync(this.pngPath) ? this.pngPath : undefined,
      referenceSheetPngPath,
      referenceSheetStale: hasReferences ? !referenceSheetPngPath || stored.referenceSheetStale === true : undefined,
    };
  }

  reloadIfChangedOnDisk(): void {
    try {
      const stat = statSync(this.statePath);
      if (stat.mtimeMs === this.#stateStat?.mtimeMs && stat.size === this.#stateStat.size && stat.ino === this.#stateStat.ino) return;
      this.#state = this.readStateFromDisk();
      this.#stateStat = stat;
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
    return this.update(previous, parseDocument(JSON.stringify(document), locale), input.source ?? source, {
      submitted: input.submitted,
      png: input.annotatedPngBase64 === undefined ? undefined : decodePng(input.annotatedPngBase64, locale === 'en' ? 'Annotated image' : '标注图', locale),
      referenceSheetPng: input.referenceSheetPngBase64 === undefined ? undefined
        : decodePng(input.referenceSheetPngBase64, locale === 'en' ? 'Reference collage' : '参考拼版', locale),
    });
  }

  pushDraft(input: z.infer<typeof draftInput>): BoardState {
    const previous = this.state;
    const current = previous.document;
    const { keepMode, ...draft } = input;
    const mode = keepMode === true ? current.mode : 'draft';
    if (!Object.values(draft).some(value => value !== undefined)) return this.setMode(mode);
    const locale = resolveBoardLocale(current.locale);
    const english = locale === 'en';
    input.elements?.forEach(({ bbox: [x1, y1, x2, y2], strength }, index) => {
      if (x1 >= x2 || y1 >= y2) throw new Error(english ? `Element ${index + 1} must have x1 < x2 and y1 < y2` : `第 ${index + 1} 个元素的 bbox 必须满足 x1 < x2 且 y1 < y2`);
      if (strength !== undefined && !isValidRegionStrength(strength)) throw new Error(english
        ? `Element ${index + 1} strength must be between ${MIN_REGION_STRENGTH} and ${MAX_REGION_STRENGTH}`
        : `第 ${index + 1} 个元素的区域强度须在 ${MIN_REGION_STRENGTH} 到 ${MAX_REGION_STRENGTH} 之间`);
    });
    input.vectors?.forEach(({ from, to }, index) => {
      if (from[0] === to[0] && from[1] === to[1]) throw new Error(english ? `Arrow ${index + 1} must have distinct endpoints` : `第 ${index + 1} 个矢量箭头的起点与终点不能重合`);
    });
    const fallbackCanvas = { ...current.canvas, ...input.canvas };
    if (!isValidCanvasSize(fallbackCanvas.width, fallbackCanvas.height)) throw new Error(canvasSizeError(locale));
    const imported = input.mossJson === undefined ? undefined : parseMossJsonToDraft(input.mossJson, fallbackCanvas, locale);
    const profile = input.promptProfile;
    const customModel = profile?.targetModel === 'custom' ? profile.customModel?.trim() : undefined;
    const document: AtelierBoardDocument = {
      ...current,
      mode,
      ...(profile && { promptProfile: {
        targetModel: profile.targetModel,
        promptLanguage: profile.promptLanguage ?? current.promptProfile?.promptLanguage ?? 'auto',
        ...(customModel && { customModel }),
      } }),
      outputIntent: input.outputIntent ?? (imported ? 'moss-layout-json' : current.outputIntent),
      canvas: imported?.canvas ?? fallbackCanvas,
      summary: {
        ...current.summary,
        ...(imported && { meta: imported.summaryMeta, caption: imported.summaryCaption }),
        ...input.summary,
      },
      draftElements: input.elements?.map(({ rotation, strength, ...element }, index) => {
        const roundedStrength = strength === undefined ? undefined : Math.round(strength * 100) / 100;
        return {
          ...element, ...(rotation !== undefined && rotation !== 0 ? { rotation } : {}),
          ...(roundedStrength !== undefined && roundedStrength !== 1 ? { strength: roundedStrength } : {}),
          bbox: element.bbox as DraftElement['bbox'], id: createId('el'), kind: element.kind ?? (element.text ? 'text' : 'subject'),
          caption: element.caption ?? '', locked: element.locked ?? false, zIndex: index + 1,
        };
      }) ?? imported?.elements ?? current.draftElements,
      vectors: input.vectors?.map(vector => ({
        ...vector, id: createId('vector'), kind: vector.kind ?? 'direction', comment: vector.comment ?? '',
        from: vector.from as BoardVector['from'], to: vector.to as BoardVector['to'],
      })) ?? current.vectors,
    };
    return this.update(previous, parseDocument(JSON.stringify(document), locale), 'mcp');
  }

  syncPromptFromAgent(raw: z.infer<typeof agentPromptInput>): BoardState {
    const {
      positivePrompt, negativePrompt, advanceRound, note, syncGhostBlueprint, markItemsResolved, clearSourceParams, ...sourceParams
    } = agentPromptInput.parse(raw);
    const previous = this.state;
    const current = previous.document;
    const { critique } = current;
    const context: CritiqueSourceContext = {
      ...(clearSourceParams ? undefined : critique.sourceContext), ...sourceParams, source: 'atelier-ai', positivePrompt,
      negativePrompt: negativePrompt === undefined ? critique.sourceContext?.negativePrompt
        : negativePrompt.trim() ? negativePrompt : undefined,
    };
    const { sourceContext, imageName } = critique;
    const previousContext = sourceContext && (sourceContext.positivePrompt.trim() || sourceContext.negativePrompt?.trim())
      ? sourceContext : undefined;
    if ((previousContext && !fitsPromptHistoryEntry(previousContext)) || !fitsPromptHistoryEntry(context)) {
      throw new Error(translator(resolveBoardLocale(current.locale))('promptSnapshotTooLarge'));
    }
    const imported = parseSourceMossDraft({ positivePrompt }, current.canvas);
    if (!clearSourceParams) context.hasMossLayout = Boolean(imported);
    const blueprint = syncGhostBlueprint !== false ? imported : undefined;
    const nextRound = critique.round + (advanceRound ? 1 : 0);
    const revisionNote = note?.trim() || undefined;
    let history = critique.history;
    if (previousContext) {
      history = appendPromptHistory(history, createPromptHistoryEntry(previousContext, { round: critique.round, imageName }));
    }
    history = appendPromptHistory(history, createPromptHistoryEntry(context, { round: nextRound, imageName, note: revisionNote }));
    return this.update(previous, {
      ...current,
      canvas: blueprint?.canvas ?? current.canvas,
      draftElements: blueprint?.elements ?? current.draftElements,
      ...(blueprint && {
        summary: { ...current.summary, meta: blueprint.summaryMeta, caption: blueprint.summaryCaption },
        outputIntent: 'moss-layout-json',
      }),
      critique: {
        ...critique,
        items: markItemsResolved ? resolveOpenItems(critique.items) : critique.items,
        round: nextRound,
        strategy: critique.sourceContext?.positivePrompt.trim() || critique.strategy === 'iterative-restore' ? critique.strategy : undefined,
        sourceContext: context,
        history,
      },
    }, 'mcp', { agentPromptNote: revisionNote });
  }

  setMode(mode?: AtelierBoardDocument['mode']): BoardState {
    const previous = this.state;
    return !mode || mode === previous.document.mode ? previous : this.update(previous, { ...previous.document, mode }, 'mcp');
  }

  private update(base: BoardState, document: AtelierBoardDocument, source: string, options: {
    submitted?: boolean; png?: Buffer; referenceSheetPng?: Buffer; agentPromptNote?: string;
  } = {}) {
    const locale = resolveBoardLocale(document.locale);
    if (!isValidCanvasSize(document.canvas.width, document.canvas.height)) throw new Error(canvasSizeError(locale));
    const timestamp = new Date().toISOString();
    const previous = base.document;
    const changedImage = document.critique.imageDataUrl !== previous.critique.imageDataUrl;
    const changedComparisonImage = document.mode === 'critique' && document.critique.targetImageDataUrl && changedImage;
    const changedReferences = !isDeepStrictEqual(document.references ?? [], previous.references ?? []);
    const changedLocale = locale !== resolveBoardLocale(previous.locale);
    const changedVisual = changedLocale || document.mode !== previous.mode || changedImage || changedReferences
      || document.critique.targetImageDataUrl !== previous.critique.targetImageDataUrl
      || (document.mode === 'draft' && document.outputIntent !== previous.outputIntent)
      || !isDeepStrictEqual(document.canvas, previous.canvas)
      || !isDeepStrictEqual(document.draftElements, previous.draftElements)
      || !isDeepStrictEqual(document.vectors ?? [], previous.vectors ?? [])
      || !isDeepStrictEqual(document.critique.items, previous.critique.items);
    const hasReferences = Boolean(document.references?.length);
    const referenceSheetPng = hasReferences ? options.referenceSheetPng : undefined;
    const referenceSheetPngPath = hasReferences && (referenceSheetPng || base.referenceSheetPngPath && existsSync(this.referenceSheetPath))
      ? this.referenceSheetPath : undefined;
    const next: BoardState = {
      document,
      revision: base.revision + 1,
      lastUpdatedAt: timestamp,
      lastSubmittedAt: options.submitted ? timestamp : base.lastSubmittedAt,
      annotatedPngPath: options.png ? this.pngPath : changedComparisonImage ? undefined : base.annotatedPngPath,
      annotatedPngStale: options.png ? false : changedVisual || base.annotatedPngStale,
      referenceSheetPngPath,
      referenceSheetStale: hasReferences ? !referenceSheetPng && (
        !referenceSheetPngPath || base.referenceSheetStale === true || changedLocale || changedReferences
        || !isDeepStrictEqual(referenceSheetInputs(document), referenceSheetInputs(previous))
      ) : undefined,
    };
    const target = document.critique.targetImageDataUrl;
    next.targetImagePath = target ? this.targetPath : undefined;
    next.agentPromptNote = Object.hasOwn(options, 'agentPromptNote') ? options.agentPromptNote : base.agentPromptNote;
    const targetPng = target && (target !== previous.critique.targetImageDataUrl || !existsSync(this.targetPath))
      ? decodePng(target, locale === 'en' ? 'Restoration target image' : '复原目标图', locale) : undefined;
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
      this.#stateStat = this.persist(next, options.png, targetPng, referenceSheetPng);
      this.#state = next;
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

  private persist(state: BoardState, png?: Buffer, targetPng?: Buffer, referenceSheetPng?: Buffer) {
    const { document } = state;
    const context = buildSemanticContext(document);
    const mossJson = isMossLayout(document) ? compileMossLayout(document).finalSingleLineJson : undefined;
    const regional = isRegionalLayout(document) ? compileRegionalLayout(document) : undefined;
    writeAtomically(this.contextPath, context);
    if (mossJson !== undefined) writeAtomically(this.mossPath, mossJson);
    if (regional?.valid) writeAtomically(this.regionalPath, regional.formattedJson);
    if (png) writeAtomically(this.pngPath, png);
    if (targetPng) writeAtomically(this.targetPath, targetPng);
    if (referenceSheetPng) writeAtomically(this.referenceSheetPath, referenceSheetPng);
    const stat = writeAtomically(this.statePath, JSON.stringify(state, null, 2));
    if (mossJson === undefined) removeFile(this.mossPath);
    if (!regional?.valid) removeFile(this.regionalPath);
    if (!state.targetImagePath) removeFile(this.targetPath);
    if (!state.annotatedPngPath) removeFile(this.pngPath);
    if (!document.references?.length) removeFile(this.referenceSheetPath);
    return stat;
  }
}
