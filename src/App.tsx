import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent } from 'react';
import { Aperture, FolderOpen, Grid2X2, Redo2, Save, Undo2 } from 'lucide-react';
import { ClipboardFileAdapter } from './adapters/clipboard-file';
import { LocalDirectoryAdapter } from './adapters/local-fs';
import { useRealtimeBoard } from './adapters/use-realtime-board';
import { critiqueOps, draftKinds, initialTarget, isVectorTool, vectorKinds, type Tool } from './canvas/geometry';
import { Stage, type BoxPart, type StageHandle } from './canvas/Stage';
import { applyReferenceSelection, removeReferenceAsset, type ReferenceEditTarget, type ReferenceSelection } from './canvas/reference-placement';
import { loadCompressedReferenceFile } from './canvas/reference-image';
import { renderAnnotatedSnapshot, renderReferenceSheet } from './canvas/snapshot';
import { parseComfyMetadataFromPng, parseSourceMossDraft } from './core/comfy-metadata';
import { compileMossLayout, parseMossJsonToDraft } from './core/moss-compiler';
import { compileRegionalLayout } from './core/regional-compiler';
import { buildSemanticContext } from './core/semantic-lens';
import { CANVAS_PRESETS, MAX_REFERENCE_ASSETS, VECTOR_KIND_LABELS, clampPoint, createId, createInitialDocument, draftOrder,
  effectiveCritiqueStrategy, nextReferenceCode, resolveOpenItems, scaleBBox, scaleVector, type AtelierBoardDocument,
  CANVAS_SIZE_ERROR, isValidCanvasSize, MAX_CANVAS_EDGE, type BBoxXYXY, type BoardMode, type BoardVector, type CompositionGuide, type CritiqueItem, type DraftElement } from './core/schema';
import { createPosterExample } from './ui/example';
import { Inspector, StudioActions, type UpdateDocument } from './ui/Inspector';
import { ReferenceModal } from './ui/ReferenceModal';
import { Sidebar } from './ui/Sidebar';

type ReferenceEditor = { assetId: string } & ({ targetMode?: undefined } | ReferenceEditTarget);

type ImageNotice = { message: string; showGhost: boolean; resetView: boolean };
type History = {
  past: AtelierBoardDocument[];
  present: AtelierBoardDocument;
  future: AtelierBoardDocument[];
  coldStart?: boolean;
  coalescing?: { key: string; at: number };
  imageNotice?: ImageNotice;
};
type Action = { type: 'remote'; doc: AtelierBoardDocument } | { type: 'undo' | 'redo' } | {
  type: 'edit';
  change: Parameters<UpdateDocument>[0];
  coalesceKey?: string;
  editedAt?: number;
  imageNotice?: (previous: AtelierBoardDocument, next: AtelierBoardDocument) => ImageNotice;
};

export function historyReducer(state: History, action: Action): History {
  const { past, present, future } = state;
  if (action.type === 'remote') return { past: state.coldStart ? [] : [...past, present].slice(-40), present: action.doc, future: [] };
  if (action.type === 'undo') {
    return past.length ? { past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] } : state;
  }
  if (action.type === 'redo') {
    return future.length ? { past: [...past, present].slice(-40), present: future[0], future: future.slice(1) } : state;
  }
  if (action.type !== 'edit') return state;
  const next = action.change(present);
  if (next === present) return state;
  const { coalesceKey, editedAt } = action;
  const coalescing = coalesceKey !== undefined && editedAt !== undefined ? { key: coalesceKey, at: editedAt } : undefined;
  const merge = coalescing && state.coalescing?.key === coalescing.key
    && coalescing.at >= state.coalescing.at && coalescing.at - state.coalescing.at <= 1500;
  return {
    past: merge ? past : [...past, present].slice(-40),
    present: next,
    future: [],
    coalescing,
    imageNotice: action.imageNotice?.(present, next) ?? state.imageNotice,
  };
}

function vectorsForCanvas(doc: AtelierBoardDocument, canvas: AtelierBoardDocument['canvas']) {
  return canvas.width === doc.canvas.width && canvas.height === doc.canvas.height
    ? doc.vectors : doc.vectors?.map(vector => scaleVector(vector, doc.canvas, canvas));
}

function applyGhostDraft(doc: AtelierBoardDocument, draft: ReturnType<typeof parseMossJsonToDraft>, canvas = draft.canvas): AtelierBoardDocument {
  const sameSize = canvas.width === draft.canvas.width && canvas.height === draft.canvas.height;
  const draftElements = sameSize ? draft.elements : draft.elements.map(element => ({
    ...element, bbox: scaleBBox(element.bbox, draft.canvas, canvas),
  }));
  return {
    ...doc, canvas, draftElements, vectors: vectorsForCanvas(doc, canvas),
    summary: { ...doc.summary, meta: draft.summaryMeta, caption: draft.summaryCaption },
  };
}

function imageData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('无法读取底图'));
    reader.readAsDataURL(file);
  });
}

function Dimension({ label, value, regional, onChange }: {
  label: string; value: number; regional: boolean; onChange: (value: number) => void;
}) {
  const [pending, setPending] = useState(String(value));
  const next = Number(pending);
  const valid = isValidCanvasSize(next, 1);
  const multiple = regional ? 8 : 16;
  const misaligned = next % multiple !== 0;
  return <label className="dimension"><span>{label}</span>
    <input type="number" min={1} max={MAX_CANVAS_EDGE} step={1} value={pending} aria-invalid={!valid || (!regional && misaligned)}
      onChange={event => setPending(event.target.value)}
      onBlur={() => {
        if (valid) onChange(next);
        setPending(String(value));
      }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    {(!valid || misaligned) && <span className="dimension-warning" role="status">{valid ? `非 ${multiple} 倍数` : '需填 1–' + MAX_CANVAS_EDGE + ' 的整数'}</span>}
  </label>;
}

export default function App() {
  const [history, dispatch] = useReducer(historyReducer, null, (): History => ({ past: [], present: createInitialDocument(), future: [], coldStart: true }));
  const doc = history.present;
  const update: UpdateDocument = useCallback((change, coalesceKey) => dispatch({
    type: 'edit', change, coalesceKey, editedAt: performance.now(),
  }), []);
  const [selection, select] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [snap, setSnap] = useState(true);
  const [grid, setGrid] = useState(true);
  const [guide, setGuide] = useState<CompositionGuide>('none');
  const [{ ghost, opacity }, setGhostSettings] = useState({ ghost: true, opacity: 0.38 });
  const [underlay, setUnderlay] = useState<boolean>();
  const [underlayOpacity, setUnderlayOpacity] = useState(0.35);
  const [viewKey, setViewKey] = useState(0);
  const [previewMode, setPreviewMode] = useState<'markdown' | 'json'>('json');
  const [toast, setToast] = useState({ message: '', id: 0, error: false });
  const [syncing, setSyncing] = useState(false);
  const [directoryName, setDirectoryName] = useState('');
  const [mossText, setMossText] = useState('');
  const [mossError, setMossError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<StageHandle>(null);
  const clipboard = useRef(new ClipboardFileAdapter()).current;
  const directory = useRef(new LocalDirectoryAdapter()).current;
  const imageRequest = useRef(0);
  const [referenceEditor, setReferenceEditor] = useState<ReferenceEditor | null>(null);
  const [loadingReferences, setLoadingReferences] = useState(false);
  const referenceBatch = useRef<symbol | null>(null);
  const resetReferenceUi = useCallback(() => {
    referenceBatch.current = null;
    setLoadingReferences(false);
    setReferenceEditor(null);
  }, []);
  const currentDocument = useRef(doc);
  useEffect(() => {
    if (currentDocument.current.mode === 'critique' && doc.mode === 'draft' && doc.critique.imageDataUrl) {
      setUnderlay(previous => previous ?? true);
    }
    currentDocument.current = doc;
  }, [doc]);
  const notify = useCallback((message: string, error = false) => setToast(previous => ({ message, error, id: previous.id + 1 })), []);
  const replaceRemote = useCallback((next: AtelierBoardDocument, meta: { overwroteLocalEdits: boolean }) => {
    imageRequest.current++;
    resetReferenceUi();
    if (next.mode === 'critique' && next.draftElements.length > 0
      && JSON.stringify(next.draftElements) !== JSON.stringify(currentDocument.current.draftElements)) {
      setGhostSettings(previous => previous.ghost && previous.opacity > 0 ? previous : { ghost: true, opacity: 0.45 });
    }
    dispatch({ type: 'remote', doc: next });
    if (meta.overwroteLocalEdits) notify('检测到远端更新，已同步最新画板（可按 Ctrl+Z 撤销回刚才的本地改动）');
  }, [notify, resetReferenceUi]);

  const draft = doc.mode === 'draft';
  const mossMode = draft && doc.outputIntent === 'moss-layout-json';
  const regionalMode = draft && doc.outputIntent === 'regional-area';
  const currentTools = draft ? draftKinds : critiqueOps;
  const activeTool = tool === 'select' || isVectorTool(tool) || Object.hasOwn(currentTools, tool) ? tool : 'select';
  const layer = draft ? doc.draftElements.find(entry => entry.id === selection) : undefined;
  const item = draft ? undefined : doc.critique.items.find(entry => entry.id === selection);
  const vector = doc.vectors?.find(entry => entry.id === selection);
  const selected = vector?.id ?? layer?.id ?? item?.id ?? null;
  const referenceAsset = doc.references?.find(asset => asset.id === referenceEditor?.assetId);
  const referenceLayer = referenceEditor?.targetMode === 'draft'
    ? doc.draftElements.find(entry => entry.id === referenceEditor.layerId) : undefined;
  const referenceItem = referenceEditor?.targetMode === 'critique'
    ? doc.critique.items.find(entry => entry.id === referenceEditor.itemId) : undefined;
  const editingReference = referenceLayer ? { targetMode: 'draft' as const, layer: referenceLayer }
    : referenceItem ? { targetMode: 'critique' as const, item: referenceItem } : undefined;
  const ghostOpacity = ghost ? opacity : 0;
  const visibleUnderlayOpacity = underlay ? underlayOpacity : 0;
  const renderSnapshot = useCallback((document: AtelierBoardDocument) => renderAnnotatedSnapshot(document, {
    showGrid: grid, ghostOpacity, underlayOpacity: visibleUnderlayOpacity,
  }), [grid, ghostOpacity, visibleUnderlayOpacity]);
  const snapshot = () => renderSnapshot(doc);
  const realtime = useRealtimeBoard(doc, replaceRemote, renderSnapshot);
  const offline = !realtime.channel;
  const bridgeUrl = realtime.channel?.mode === 'mcp-app' ? realtime.bridgeUrl : undefined;
  const connection = realtime.channel?.mode === 'mcp-app' ? '实时 · Antigravity' : offline ? '离线模式' : '实时 · Local Bridge';
  const sourceContext = doc.critique.sourceContext;
  const sourceDraft = useMemo(() => sourceContext && parseSourceMossDraft(sourceContext, doc.canvas), [sourceContext, doc.canvas]);
  const compiled = mossMode ? compileMossLayout(doc) : null;
  const regional = regionalMode ? compileRegionalLayout(doc) : null;
  const issues = (compiled ?? regional)?.issues;
  const markdown = buildSemanticContext(doc);
  const showJson = issues !== undefined && previewMode === 'json';
  const jsonLabel = regionalMode ? '区域 JSON' : 'MOSS JSON';
  const jsonPreview = compiled?.finalSingleLineJson
    ?? (regional?.valid ? regional.formattedJson : '请修正校验错误后生成区域 JSON。');
  const preset = CANVAS_PRESETS.find(entry => entry.width === doc.canvas.width && entry.height === doc.canvas.height);

  useEffect(() => {
    if (!toast.message) return;
    const timer = window.setTimeout(() => setToast(previous => ({ ...previous, message: '' })), 4200);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.message]);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (dialog.current?.open || referenceEditor || event.isComposing) return;
      const editing = event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]')
        || document.activeElement?.closest('input,textarea,select,[contenteditable]');
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        if (editing) return;
        event.preventDefault();
        dispatch({ type: event.shiftKey ? 'redo' : 'undo' });
        return;
      }
      if (editing || event.ctrlKey || event.metaKey || event.altKey) return;
      const index = Number(event.key) - 1;
      const kind = [...Object.keys(currentTools), ...Object.keys(vectorKinds)][index] as Tool | undefined;
      if (event.key.toLowerCase() === 'v') setTool('select');
      else if (kind) setTool(kind);
      else if (event.key === 'Escape') {
        if (stage.current?.cancelGesture()) return;
        if (tool !== 'select') setTool('select');
        else select(null);
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [currentTools, referenceEditor, tool]);

  const showGhostDraft = useCallback(() => {
    setGhostSettings(previous => ({ ghost: true, opacity: previous.opacity || 0.35 }));
    setViewKey(previous => previous + 1);
  }, []);

  useEffect(() => {
    const notice = history.imageNotice;
    if (!notice) return;
    if (notice.showGhost) showGhostDraft();
    else if (notice.resetView) setViewKey(previous => previous + 1);
    notify(notice.message);
  }, [history.imageNotice, notify, showGhostDraft]);

  function restoreSourceDraft() {
    if (!sourceDraft) return;
    update(current => applyGhostDraft(current, sourceDraft, current.critique.imageDataUrl ? current.canvas : sourceDraft.canvas));
    showGhostDraft();
    notify('已从原图提示词还原 MOSS 幽灵蓝图');
  }

  const loadImage = useCallback(async (file: File) => {
    const request = ++imageRequest.current;
    try {
      const [imageDataUrl, buffer] = await Promise.all([imageData(file), file.arrayBuffer()]);
      const image = new Image();
      image.src = imageDataUrl;
      await image.decode();
      const latest = currentDocument.current;
      if (request !== imageRequest.current || latest.mode !== 'critique') return;
      const { naturalWidth, naturalHeight } = image;
      if (!isValidCanvasSize(naturalWidth, naturalHeight)) {
        notify(CANVAS_SIZE_ERROR, true);
        return;
      }
      const dimensions = { width: naturalWidth, height: naturalHeight };
      const metadata = parseComfyMetadataFromPng(new Uint8Array(buffer), { ...latest.canvas, ...dimensions });
      const ghostDraft = metadata?.mossDraft;
      const replacesImage = (doc: AtelierBoardDocument) =>
        Boolean(doc.critique.imageDataUrl && doc.critique.imageDataUrl !== imageDataUrl);
      const shouldArchive = (doc: AtelierBoardDocument) => doc.mode === 'critique'
        && replacesImage(doc) && doc.critique.items.some(item => item.status === 'open');
      dispatch({ type: 'edit', change: current => {
        if (current.mode !== 'critique') return current;
        const previousContext = current.critique.sourceContext;
        const sourceContext = metadata?.context ?? (previousContext?.source === 'manual' || previousContext?.source === 'atelier-ai' ? previousContext : undefined);
        const strategy = sourceContext?.positivePrompt.trim() && !previousContext?.positivePrompt.trim()
          && current.critique.strategy !== 'iterative-restore' ? undefined : current.critique.strategy;
        const canvas = { ...current.canvas, ...dimensions };
        const resized = canvas.width !== current.canvas.width || canvas.height !== current.canvas.height;
        const items = shouldArchive(current) ? resolveOpenItems(current.critique.items) : current.critique.items;
        const next = {
          ...current,
          canvas,
          vectors: vectorsForCanvas(current, canvas),
          draftElements: resized ? current.draftElements.map(element => ({
            ...element, bbox: scaleBBox(element.bbox, current.canvas, canvas),
          })) : current.draftElements,
          critique: {
            ...current.critique, imageDataUrl, imageName: file.name || '粘贴的底图',
            round: current.critique.round + (replacesImage(current) ? 1 : 0),
            items: resized ? items.map(item => ({
              ...item,
              actualBbox: scaleBBox(item.actualBbox, current.canvas, canvas),
              targetBbox: item.targetBbox && scaleBBox(item.targetBbox, current.canvas, canvas),
            })) : items,
            imageNaturalWidth: dimensions.width, imageNaturalHeight: dimensions.height,
            sourceContext, strategy,
          },
        };
        return ghostDraft && current.draftElements.length === 0
          ? applyGhostDraft(next, ghostDraft, canvas) : next;
      }, imageNotice: (previous, next) => {
        const showGhost = Boolean(ghostDraft && previous.draftElements.length === 0);
        const message = showGhost ? '已从 ComfyUI PNG 提取提示词，并自动还原 MOSS 幽灵蓝图'
          : metadata ? '已从 ComfyUI PNG 自动提取原提示词与参数'
            : '已载入底图（未检测到 ComfyUI 元数据，可在右侧填入原提示词）';
        const roundMessage = next.critique.round !== previous.critique.round ? `。已进入第 ${next.critique.round} 轮` : '';
        const archiveMessage = shouldArchive(previous) ? '。已将上一轮旧框归档，可在左侧恢复或按 Ctrl+Z 撤销' : '';
        return { message: message + roundMessage + archiveMessage, showGhost, resetView: true };
      } });
    } catch {
      if (request === imageRequest.current && currentDocument.current.mode === 'critique') {
        notify('图片无法解码，请选择浏览器支持的图片', true);
      }
    }
  }, [notify]);

  async function run(operation: () => Promise<string | undefined>) {
    try {
      const result = await operation();
      if (result) notify(result);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      notify(error instanceof Error ? error.message : '操作失败', true);
    }
  }

  function pinRestoreTarget() {
    void run(async () => {
      const { imageDataUrl, imageName } = doc.critique;
      if (!imageDataUrl) return;
      let targetImageDataUrl = imageDataUrl;
      if (!targetImageDataUrl.startsWith('data:image/png;base64,')) {
        const image = new Image();
        image.src = imageDataUrl;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('无法保存复原目标图');
        context.drawImage(image, 0, 0);
        targetImageDataUrl = canvas.toDataURL('image/png');
        if (!targetImageDataUrl.startsWith('data:image/png;base64,')) throw new Error('无法保存复原目标图');
      }
      update(current => {
        const { critique } = current;
        if (current.mode !== 'critique' || critique.imageDataUrl !== imageDataUrl || critique.targetImageDataUrl
          || effectiveCritiqueStrategy(critique) !== 'iterative-restore') return current;
        return { ...current, critique: {
          ...critique,
          targetImageName: imageName?.trim() || '复原目标图', targetImageDataUrl,
        } };
      });
      return undefined;
    });
  }

  function replace(next: AtelierBoardDocument) {
    imageRequest.current++;
    resetReferenceUi();
    update(() => next);
    select(null);
    setTool('select');
    setViewKey(key => key + 1);
  }

  async function addReferenceFiles(files: File[]) {
    if (!files.length || referenceBatch.current) return;
    const available = MAX_REFERENCE_ASSETS - (currentDocument.current.references?.length ?? 0);
    if (available <= 0) {
      notify(`最多可保留 ${MAX_REFERENCE_ASSETS} 张参考图`, true);
      return;
    }
    const images = files.filter(file => !file.type || file.type.startsWith('image/'));
    if (!images.length) {
      notify('请选择图片文件', true);
      return;
    }
    const batch = Symbol();
    referenceBatch.current = batch;
    setLoadingReferences(true);
    const results = await Promise.allSettled(images.slice(0, available).map(async file => ({
      ...await loadCompressedReferenceFile(file), id: createId('ref'),
    })));
    if (referenceBatch.current !== batch) return;
    referenceBatch.current = null;
    setLoadingReferences(false);
    const loaded = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    if (!loaded.length) {
      notify('参考图无法解码，请选择浏览器支持的图片', true);
      return;
    }
    update(current => {
      const references = [...(current.references ?? [])];
      for (const asset of loaded.slice(0, MAX_REFERENCE_ASSETS - references.length)) {
        references.push({ ...asset, code: nextReferenceCode(references) });
      }
      return { ...current, references };
    });
    const note = [
      `已添加 ${loaded.length} 张参考图`,
      images.length > available ? `最多可保留 ${MAX_REFERENCE_ASSETS} 张` : '',
      results.length > loaded.length || files.length > images.length ? '已跳过无法读取的图片或非图片文件' : '',
    ].filter(Boolean).join('，');
    notify(note);
  }

  function removeReference(id: string) {
    update(current => removeReferenceAsset(current, id));
  }

  function placeReference(editor: ReferenceEditor, selection: ReferenceSelection) {
    const editing = editor.targetMode ? editor : undefined;
    const prefix = selection.targetMode === 'draft' ? 'el' : 'review';
    const ids = {
      boxes: selection.boxes.map(() => createId(prefix)),
      vectors: selection.addCanvasVectors ? selection.sourceVectors.map(() => createId('vector')) : [],
    };
    if (doc.mode !== selection.targetMode) imageRequest.current++;
    update(current => applyReferenceSelection(current, editor.assetId, selection, ids, editing));
    select(editing?.targetMode === 'draft' ? editing.layerId : editing?.itemId ?? ids.boxes[0]);
    setTool('select');
  }

  function setMode(mode: BoardMode) {
    if (doc.mode === mode) return;
    imageRequest.current++;
    update(current => ({ ...current, mode }));
    setTool('select');
    select(null);
  }

  function changeDimension(key: 'width' | 'height', value: number) {
    const proposed = { ...doc.canvas, [key]: value };
    if (!isValidCanvasSize(proposed.width, proposed.height)) {
      notify(CANVAS_SIZE_ERROR, true);
      return;
    }
    update(current => {
      if (value === current.canvas[key]) return current;
      const canvas = { ...current.canvas, [key]: value };
      return { ...current, canvas, vectors: vectorsForCanvas(current, canvas) };
    });
    if (value !== doc.canvas[key]) setViewKey(previous => previous + 1);
  }

  function patchLayer(id: string, patch: Partial<DraftElement>, coalesceKey?: string) {
    update(current => ({ ...current, draftElements: current.draftElements.map(entry => entry.id === id ? { ...entry, ...patch } : entry) }), coalesceKey);
  }

  function patchItem(id: string, patch: Partial<CritiqueItem>, coalesceKey?: string) {
    update(current => ({ ...current, critique: { ...current.critique, items: current.critique.items.map(entry => entry.id === id ? { ...entry, ...patch } : entry) } }), coalesceKey);
  }

  function patchVector(id: string, patch: Partial<BoardVector>, coalesceKey?: string) {
    update(current => {
      const previous = current.vectors;
      const entry = previous?.find(vector => vector.id === id);
      if (!previous || !entry) return current;
      const { width, height } = current.canvas;
      const from = patch.from ? clampPoint(patch.from, width, height) : entry.from;
      const to = patch.to ? clampPoint(patch.to, width, height) : entry.to;
      if ((patch.from || patch.to) && from[0] === to[0] && from[1] === to[1]) return current;
      const vectors = previous.map(vector => vector.id === id ? { ...vector, ...patch, from, to } : vector);
      return { ...current, vectors };
    }, coalesceKey);
  }

  function createVector(from: BoardVector['from'], to: BoardVector['to']) {
    if (!isVectorTool(activeTool)) return;
    const kind = activeTool;
    const id = createId('vector');
    update(current => ({ ...current, vectors: [...(current.vectors ?? []), {
      id, kind, from, to, label: VECTOR_KIND_LABELS[kind], comment: '',
    }] }));
    select(id);
    setTool('select');
  }

  function createBox(bbox: BBoxXYXY) {
    if (activeTool === 'select' || isVectorTool(activeTool)) return;
    const id = createId(draft ? 'el' : 'review');
    if (draft) {
      const kind = activeTool as DraftElement['kind'];
      update(current => {
        const zIndex = (draftOrder(current).at(-1)?.zIndex ?? 0) + 1;
        return { ...current, draftElements: [...current.draftElements, { id, kind, bbox, zIndex, label: draftKinds[kind], caption: '', locked: false }] };
      });
    } else {
      const op = activeTool as CritiqueItem['op'];
      update(current => ({
        ...current,
        critique: { ...current.critique, items: [...current.critique.items, {
          id, op, label: critiqueOps[op], comment: '', status: 'open', actualBbox: bbox,
          targetBbox: op === 'move' ? initialTarget(bbox) : undefined,
        }] },
      }));
    }
    select(id);
    setTool('select');
  }

  function editBox(id: string, part: BoxPart, bbox: BBoxXYXY) {
    if (draft) patchLayer(id, { bbox });
    else patchItem(id, part === 'target' ? { targetBbox: bbox } : { actualBbox: bbox });
  }

  function importMoss(event: FormEvent) {
    event.preventDefault();
    try {
      const imported = parseMossJsonToDraft(mossText, doc.canvas);
      const { width, height } = imported.canvas;
      if (!isValidCanvasSize(width, height)) throw new Error(CANVAS_SIZE_ERROR);
      if (imported.elements.some(element => !element.bbox.every(Number.isFinite))) {
        throw new Error('框坐标需为有限数字');
      }
      replace({
        ...doc, mode: 'draft', outputIntent: 'moss-layout-json', canvas: imported.canvas, draftElements: imported.elements,
        vectors: vectorsForCanvas(doc, imported.canvas),
        summary: { ...doc.summary, meta: imported.summaryMeta, caption: imported.summaryCaption },
      });
      dialog.current?.close();
      notify('MOSS 版式已导入');
    } catch (error) {
      setMossError(error instanceof Error ? error.message : '无法解析 MOSS JSON');
    }
  }

  function submit(attach: boolean) {
    void run(async () => {
      if (offline) {
        if (doc.references?.length) {
          const [annotated, sheet] = await Promise.all([snapshot(), renderReferenceSheet(doc)]);
          return clipboard.syncToHarness({ document: doc, markdown, annotatedPng: annotated.blob, referenceSheetPng: sheet?.blob });
        }
        await clipboard.copySemanticMarkdown(markdown);
        return '离线模式，已复制语义稿';
      }
      const result = await realtime.submit(snapshot, attach);
      if (result?.deliveryFailed) notify(result.message, true);
      else return result?.message;
    });
  }

  function sync() {
    if (syncing) return;
    setSyncing(true);
    void run(async () => {
      try {
        if (!directory.hasDirectory) setDirectoryName(await directory.selectDirectory());
        const latestDoc = currentDocument.current;
        const latestMarkdown = buildSemanticContext(latestDoc);
        const latestCompiled = latestDoc.mode === 'draft' && latestDoc.outputIntent === 'moss-layout-json'
          ? compileMossLayout(latestDoc) : null;
        const latestRegional = latestDoc.mode === 'draft' && latestDoc.outputIntent === 'regional-area'
          ? compileRegionalLayout(latestDoc) : null;
        const [annotated, sheet] = await Promise.all([renderSnapshot(latestDoc), renderReferenceSheet(latestDoc)]);
        const result = await directory.syncToHarness({
          document: latestDoc, markdown: latestMarkdown, annotatedPng: annotated.blob, referenceSheetPng: sheet?.blob,
          mossJson: latestCompiled?.valid ? latestCompiled.finalSingleLineJson : undefined,
          regionalJson: latestRegional?.valid ? latestRegional.formattedJson : undefined,
        });
        if (latestRegional && !latestRegional.valid) return `${result}，区域校验有错误，已跳过区域 JSON`;
        return latestCompiled && !latestCompiled.valid ? `${result}，MOSS 校验有错误，已跳过版式文件` : result;
      } finally {
        setSyncing(false);
      }
    });
  }

  return <div className="workbench">
    <header className="topbar">
      <div className="identity"><Aperture size={23} /><span>Atelier Board</span></div>
      <div className="connection" role="status">
        <span className="connection-pill" data-live={!offline}>{connection}</span>
        {!offline && realtime.status && <span className="muted">{realtime.status}</span>}
      </div>
      <nav className="mode-tabs" aria-label="画板模式">
        <button aria-pressed={draft} onClick={() => setMode('draft')}><strong>Draft</strong> 构图草案</button>
        <button aria-pressed={!draft} onClick={() => setMode('critique')}><strong>Critique</strong> 差异评审</button>
      </nav>
      <div className="top-actions">
        <select aria-label="画幅预设" value={preset?.id ?? ''} onChange={event => {
          const next = CANVAS_PRESETS.find(entry => entry.id === event.target.value);
          if (!next) return;
          update(current => {
            const canvas = { ...current.canvas, width: next.width, height: next.height };
            return { ...current, canvas, vectors: vectorsForCanvas(current, canvas) };
          });
          setViewKey(previous => previous + 1);
        }}>
          <option value="" disabled>自定义画幅</option>
          {CANVAS_PRESETS.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
        <div className="dimensions">
          <Dimension key={`width-${doc.canvas.width}`} label="宽" value={doc.canvas.width} regional={regionalMode} onChange={value => changeDimension('width', value)} />
          <span>×</span>
          <Dimension key={`height-${doc.canvas.height}`} label="高" value={doc.canvas.height} regional={regionalMode} onChange={value => changeDimension('height', value)} />
        </div>
        <button className="top-btn" aria-pressed={grid} onClick={() => setGrid(!grid)}><Grid2X2 size={15} /> 网格</button>
        <select className="guide-select" aria-label="构图参考线" value={guide} onChange={event => setGuide(event.target.value as CompositionGuide)}>
          <option value="none">无参考线</option>
          <option value="thirds">三分法</option>
          <option value="diagonal">对角线</option>
          <option value="golden">黄金分割</option>
        </select>
        <button className="top-btn" aria-pressed={snap} onClick={() => setSnap(!snap)}>16px 吸附</button>
        <div className="history-controls">
          <button className="icon-btn" title="撤销 Ctrl+Z" aria-label="撤销" disabled={!history.past.length}
            onMouseDown={event => event.preventDefault()} onClick={() => dispatch({ type: 'undo' })}><Undo2 size={17} /></button>
          <button className="icon-btn" title="重做 Ctrl+Shift+Z" aria-label="重做" disabled={!history.future.length}
            onMouseDown={event => event.preventDefault()} onClick={() => dispatch({ type: 'redo' })}><Redo2 size={17} /></button>
        </div>
        <button className="top-btn" onClick={() => { setMossError(''); dialog.current?.showModal(); }}>导入 MOSS</button>
        <button className="icon-btn" title="载入工程 JSON" aria-label="载入工程 JSON" onClick={() => void run(async () => {
          const loaded = await clipboard.importDocument();
          if (loaded) { replace(loaded); return '工程已载入'; }
        })}><FolderOpen size={17} /></button>
        <button className="icon-btn" title="保存工程 JSON" aria-label="保存工程 JSON" onClick={() => void run(async () => {
          await clipboard.exportDocument(doc, realtime.channel?.downloadFile);
          return '工程存档已下载';
        })}><Save size={17} /></button>
      </div>
    </header>

    <main className="workspace">
      <Sidebar doc={doc} tool={activeTool} selected={selected} ghost={ghost} opacity={opacity}
        underlay={underlay ?? false} underlayOpacity={underlayOpacity} setUnderlay={setUnderlay} setUnderlayOpacity={setUnderlayOpacity}
        setTool={setTool} select={id => { select(id); setTool('select'); }}
        setGhost={value => setGhostSettings(previous => ({ ...previous, ghost: value }))}
        setOpacity={value => setGhostSettings(previous => ({ ...previous, opacity: value }))} image={loadImage} update={update}
        loadingReferences={loadingReferences} addReferences={addReferenceFiles}
        openReference={assetId => setReferenceEditor({ assetId })} removeReference={removeReference} />
      <div className="canvas-column">
        <div className="canvas-header">
          <span>{draft ? '构图舞台' : `评审舞台 · Round ${doc.critique.round}`}</span>
          <div><button onClick={() => { replace(createPosterExample()); notify('已加载「山间来信」示例'); }}>加载示例海报</button>
            <button onClick={() => { replace({ ...createInitialDocument(preset), mode: doc.mode, canvas: doc.canvas }); notify('画布已清空，可撤销'); }}>清空画布</button></div>
        </div>
        <Stage ref={stage} key={viewKey} doc={doc} tool={activeTool} selected={selected} snap={snap} showGrid={grid} guide={guide} ghostOpacity={ghostOpacity}
          underlayOpacity={visibleUnderlayOpacity} onSelect={id => {
            select(id);
            if (doc.vectors?.some(entry => entry.id === id)) setTool('select');
          }} onCreate={createBox} onEdit={editBox} onImage={loadImage}
          onCreateVector={createVector} onEditVector={patchVector} />
        <div className="canvas-footer"><span>{doc.canvas.width} × {doc.canvas.height} px</span><span>滚轮缩放 · 空格 / 中键拖动平移</span></div>
      </div>
      <aside className="right-panel" aria-label="属性与画室交互">
        <Inspector doc={doc} layer={layer} item={item} vector={vector} update={update}
          pinRestoreTarget={pinRestoreTarget} notify={notify}
          recropReference={assetId => {
            if (layer) setReferenceEditor({ assetId, targetMode: 'draft', layerId: layer.id });
            else if (item) setReferenceEditor({ assetId, targetMode: 'critique', itemId: item.id });
          }}
          restoreSourceDraft={sourceDraft ? restoreSourceDraft : undefined}
          updateLayer={(patch, key) => { if (layer) patchLayer(layer.id, patch, key); }}
          updateItem={(patch, key) => { if (item) patchItem(item.id, patch, key); }}
          updateVector={(patch, key) => { if (vector) patchVector(vector.id, patch, key); }} />
        <StudioActions offline={offline} canAttach={!!realtime.channel?.canAttach} submitting={realtime.submitting} onSubmit={submit}>
          {bridgeUrl && <div className="bridge-address">
            <span>大屏浏览器实时地址：{bridgeUrl}</span>
            <button className="action-btn" onClick={() => void run(async () => {
              await clipboard.copyText(bridgeUrl);
              return '实时地址已复制';
            })}>复制地址</button>
          </div>}
          {issues && <div className="preview-tabs">
            <button aria-pressed={!showJson} onClick={() => setPreviewMode('markdown')}>语义 Markdown</button>
            <button aria-pressed={showJson} onClick={() => setPreviewMode('json')}>{jsonLabel}</button>
          </div>}
          {issues && <details className="validation"><summary>
            <span className="error-pill">{issues.filter(issue => issue.level === 'error').length} error</span>
            <span className="warning-pill">{issues.filter(issue => issue.level === 'warning').length} warning</span>
          </summary>
            {issues.length ? <ul>{issues.map((issue, index) => <li key={index} className={issue.level === 'error' ? 'error-text' : 'warning-text'}>{issue.message}</li>)}</ul> : <p>版式校验通过</p>}
          </details>}
          <pre className="preview" aria-label={showJson ? `${jsonLabel} 预览` : '语义稿预览'} tabIndex={0}>{showJson ? jsonPreview : markdown}</pre>
          <button className="primary-btn" onClick={() => void run(async () => { await clipboard.copySemanticMarkdown(markdown); return '语义稿已复制'; })}>复制给 AI（语义稿）</button>
          {compiled && <button className="action-btn" disabled={!compiled.valid} onClick={() => void run(async () => {
            await clipboard.copyMossJson(compiled.finalSingleLineJson);
            return 'MOSS 单行 JSON 已复制';
          })}>复制 MOSS 单行 JSON</button>}
          {regional && <button className="action-btn" disabled={!regional.valid} onClick={() => void run(async () => {
            await clipboard.copyText(regional.formattedJson);
            return '区域 JSON 已复制';
          })}>复制区域 JSON</button>}
          <div className="export-pair">
            <button className="action-btn" onClick={() => void run(async () => { await clipboard.downloadSnapshot((await snapshot()).blob, realtime.channel?.downloadFile); return 'annotated.png 已下载'; })}>导出标注 PNG</button>
            <button className="action-btn" onClick={() => void run(() => clipboard.copySnapshot(snapshot().then(result => result.blob), realtime.channel?.downloadFile))}>复制标注图</button>
          </div>
          {!!doc.references?.length && <button className="action-btn" onClick={() => void run(async () => {
            const sheet = await renderReferenceSheet(doc);
            if (sheet) {
              await clipboard.downloadReferenceSheet(sheet.blob, realtime.channel?.downloadFile);
              return 'reference-sheet.png 已下载';
            }
          })}>下载参考拼版</button>}
          <button className="action-btn" disabled={syncing} onClick={sync}>{syncing ? '同步中…' : '同步到本地目录'}</button>
          {directoryName && <button className="directory-button" disabled={syncing} onClick={() => void run(async () => {
            const name = await directory.selectDirectory();
            setDirectoryName(name);
            return `已选择「${name}」`;
          })}>更换目录 · {directoryName}</button>}
        </StudioActions>
      </aside>
    </main>

    <dialog ref={dialog} aria-labelledby="moss-dialog-title">
      <form onSubmit={importMoss}>
        <h2 id="moss-dialog-title">导入 MOSS JSON</h2>
        <p className="muted">支持可编辑草稿和最终单行 JSON。最终稿按当前画幅还原坐标。</p>
        <textarea aria-label="MOSS JSON 内容" rows={10} autoFocus value={mossText} onChange={event => { setMossText(event.target.value); setMossError(''); }} />
        {mossError && <p className="error-text" role="alert">{mossError}</p>}
        <div className="dialog-actions">
          <button type="button" className="action-btn" onClick={() => dialog.current?.close()}>取消</button>
          <button type="submit" className="primary-btn" disabled={!mossText.trim()}>导入到画布</button>
        </div>
      </form>
    </dialog>
    {referenceEditor && referenceAsset && (!referenceEditor.targetMode || editingReference) && <ReferenceModal
      key={referenceLayer?.id ?? referenceItem?.id ?? referenceAsset.id}
      asset={referenceAsset} mode={doc.mode} editing={editingReference}
      onClose={() => setReferenceEditor(null)}
      onConfirm={selection => placeReference(referenceEditor, selection)} />}
    <div className="toast-host" role="status" aria-live="polite">
      {toast.message && <div className={toast.error ? 'toast toast-error' : 'toast'}>{toast.message}</div>}
    </div>
  </div>;
}

