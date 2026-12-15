import { LocaleProvider, useLocale } from './i18n/react';
import { exportLocalePackTemplate, listLocalePacks, resolveRegisteredLocale } from './i18n';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent } from 'react';
import { Aperture, FolderOpen, Grid2X2, Redo2, Save, TriangleAlert, Undo2 } from 'lucide-react';
import { ClipboardFileAdapter, downloadFile } from './adapters/clipboard-file';
import { LocalDirectoryAdapter } from './adapters/local-fs';
import { useRealtimeBoard, type RemotePromptMerge, type RemoteReplaceMeta } from './adapters/use-realtime-board';
import { reconcileVectorsForCanvas, syncVectorsForMovedBox } from './core/vector-anchors';
import { prepareSketchPoints, scaleSketchStroke } from './core/sketch';
import { sanitizeBoardBoxReferences } from './ui/board-objects';
import { normalizeCamera, setHorizonEnabled } from './ui/camera';
import { boardTools, critiqueOps, draftKinds, initialTarget, isSketchTool, isVectorTool, moveFreeBBox, type Tool } from './canvas/geometry';
import { Stage, type BoardSelection, type BoxPart, type StageHandle } from './canvas/Stage';
import { applyReferenceSelection, removeReferenceAsset, type ReferenceEditTarget, type ReferenceSelection } from './canvas/reference-placement';
import { loadCompressedReferenceFile } from './canvas/reference-image';
import { renderAnnotatedSnapshot, renderReferenceSheet } from './canvas/snapshot';
import { renderCleanMaskMap, renderCleanSketchMap } from './canvas/control-maps';
import { hasCleanMaskContent, hasCleanSketchContent } from './core/control-maps';
import { compileVectorPromptCues } from './core/vector-prompts';
import { ControlMapExportPanel, DEFAULT_CONTROL_MAP_SETTINGS, type ControlMapSettings } from './ui/ControlMapExportPanel';
import { MAX_SCAN_BYTES, parseSourceMossDraft } from './core/comfy-metadata';
import { parseImageMetadata } from './core/image-metadata';
import { appendPromptHistory, createPromptHistoryEntry, fitsPromptHistoryEntry } from './core/prompt-history';
import { clearStalePrompt, clearStaleSuggestions, findLayoutRevert, findPromptRevertLayout, previewMatchedLayout, rememberPromptLayout,
  restorePromptBaseline, revertPromptLayout, revertSuggestionsLayout, samePromptSource,
  type PromptLayoutSnapshot, type PromptMatchedLayout } from './ui/prompt-baseline';
import { loadUiMode, saveUiMode } from './ui/ui-mode';
import { PromptHistoryModal } from './ui/PromptHistoryModal';
import { compileMossLayout, parseMossJsonToDraft } from './core/moss-compiler';
import { compileRegionalLayout } from './core/regional-compiler';
import { buildSemanticContext } from './core/semantic-lens';
import { CANVAS_PRESETS, MAX_REFERENCE_ASSETS, canvasPresetName, canvasSizeError, draftKindLabel, critiqueOpLabel, vectorKindLabel, clampPoint, createId, createInitialDocument, draftOrder,
  buildLayoutSnapshotPreview, effectiveCritiqueStrategy, extractLayoutSnapshot, hasActivePalette, mergeRemotePromptIntoLocalLayout, nextReferenceCode, resolveOpenItems, scaleBBox, scaleCritiqueItems, scaleCritiqueSuggestions, type AtelierBoardDocument,
  isValidCanvasSize, MAX_CANVAS_EDGE, MAX_SKETCH_POINTS, MAX_SKETCH_STROKES, type BBoxXYXY, type BoardMode, type BoardSketchStroke, type BoardVector, type CompositionGuide, type CritiqueItem, type DraftElement } from './core/schema';
import { createPosterExample } from './ui/example';
import { Inspector, StudioActions, type UpdateDocument } from './ui/Inspector';
import { ReferenceModal } from './ui/ReferenceModal';
import { Sidebar } from './ui/Sidebar';
import { TemplateModal } from './ui/TemplateModal';
import { LocalePackModal } from './ui/LocalePackModal';
import { LinterDrawer, visibleLints } from './ui/LinterDrawer';
import { lintBoard } from './core/board-linter';
import { compileComfyUiRegionalWorkflow, type ComfyAreaMode } from './core/comfyui-workflow';
import { applyCompositionTemplate, COMPOSITION_TEMPLATES } from './core/templates';
import { reviewSuggestions } from './ui/suggestion-review';

type ReferenceEditor = { assetId: string } & ({ targetMode?: undefined } | ReferenceEditTarget);

type OverlayTarget = 'prompt' | 'suggestions';
type SuggestionsMatchedLayout = {
  meta: NonNullable<AtelierBoardDocument['critique']['suggestionsMeta']>;
  layout: PromptLayoutSnapshot;
};
type ImageNotice = { message: string; showGhost: boolean; resetView: boolean };
type History = {
  past: AtelierBoardDocument[];
  present: AtelierBoardDocument;
  future: AtelierBoardDocument[];
  coldStart?: boolean;
  promptMatchedLayout?: PromptMatchedLayout;
  suggestionsMatchedLayout?: SuggestionsMatchedLayout;
  coalescing?: { key: string; at: number; sliding?: boolean };
  imageNotice?: ImageNotice;
};
type Action = {
  type: 'remote'; doc: AtelierBoardDocument; mergedPrompt?: true; promptMerge?: RemotePromptMerge;
  matchedLayout?: PromptLayoutSnapshot; matchedSuggestionsLayout?: PromptLayoutSnapshot;
} | { type: 'undo' | 'redo' } | {
  type: 'edit';
  change: Parameters<UpdateDocument>[0];
  coalesceKey?: string;
  editedAt?: number;
  sliding?: boolean;
  imageNotice?: (previous: AtelierBoardDocument, next: AtelierBoardDocument) => ImageNotice;
};

export function historyReducer(state: History, action: Action): History {
  const { past, present, future } = state;
  if (action.type === 'remote') {
    // 已排队但尚未渲染的本地编辑也要保留。
    const { promptMerge } = action;
    const next = action.mergedPrompt
      ? mergeRemotePromptIntoLocalLayout(present, promptMerge?.remote ?? action.doc, promptMerge?.base, promptMerge?.baseLayoutRevision)
      : action.doc;
    const promptMatchedLayout = rememberPromptLayout(next, state.promptMatchedLayout, action.matchedLayout);
    const meta = next.critique.suggestionsMeta;
    const suggestionsMatchedLayout = meta?.basedOnOlderLayout && action.matchedSuggestionsLayout
      ? { meta, layout: action.matchedSuggestionsLayout } : state.suggestionsMatchedLayout;
    if (action.mergedPrompt) return { ...state, present: next, promptMatchedLayout, suggestionsMatchedLayout };
    return { past: state.coldStart ? [] : [...past, present].slice(-40), present: next, future: [], promptMatchedLayout, suggestionsMatchedLayout };
  }
  if (action.type === 'undo') {
    const next = past.at(-1);
    return next ? {
      past: past.slice(0, -1), present: next, future: [present, ...future],
      promptMatchedLayout: rememberPromptLayout(next, state.promptMatchedLayout),
      suggestionsMatchedLayout: state.suggestionsMatchedLayout,
    } : state;
  }
  if (action.type === 'redo') {
    const next = future[0];
    return next ? {
      past: [...past, present].slice(-40), present: next, future: future.slice(1),
      promptMatchedLayout: rememberPromptLayout(next, state.promptMatchedLayout),
      suggestionsMatchedLayout: state.suggestionsMatchedLayout,
    } : state;
  }
  if (action.type !== 'edit') return state;
  const next = action.change(present);
  const { coalesceKey, editedAt, sliding } = action;
  const previous = state.coalescing;
  const sameKey = coalesceKey !== undefined && previous?.key === coalesceKey;
  if (next === present) return sliding === false && sameKey ? { ...state, coalescing: undefined } : state;
  const coalescing = coalesceKey !== undefined && editedAt !== undefined && sliding !== false
    ? { key: coalesceKey, at: editedAt, sliding } : undefined;
  const merge = sameKey && (sliding !== undefined ? previous.sliding === true
    : coalescing && !previous.sliding && coalescing.at >= previous.at && coalescing.at - previous.at <= 1500);
  return {
    past: merge ? past : [...past, present].slice(-40),
    present: next,
    future: [],
    coalescing,
    promptMatchedLayout: rememberPromptLayout(next, state.promptMatchedLayout),
    suggestionsMatchedLayout: state.suggestionsMatchedLayout,
    imageNotice: action.imageNotice?.(present, next) ?? state.imageNotice,
  };
}

export function reconcileBoardGeometry(previous: AtelierBoardDocument, next: AtelierBoardDocument): AtelierBoardDocument {
  const { canvas, draftElements, critique } = next;
  const resized = canvas.width !== previous.canvas.width || canvas.height !== previous.canvas.height;
  const items = scaleCritiqueItems(critique.items, previous.canvas, canvas);
  const suggestions = scaleCritiqueSuggestions(critique.suggestions, previous.canvas, canvas);
  return sanitizeBoardBoxReferences({
    ...next,
    critique: { ...critique, items, suggestions, suggestionsMeta: suggestions?.length ? critique.suggestionsMeta : undefined },
    vectors: reconcileVectorsForCanvas(next.vectors, draftElements, items, previous.canvas, canvas),
    sketches: resized ? next.sketches?.map(stroke => scaleSketchStroke(stroke, previous.canvas, canvas)) : next.sketches,
  });
}

function applyGhostDraft(doc: AtelierBoardDocument, draft: ReturnType<typeof parseMossJsonToDraft>, canvas = draft.canvas, previous = doc): AtelierBoardDocument {
  const sameSize = canvas.width === draft.canvas.width && canvas.height === draft.canvas.height;
  const draftElements = sameSize ? draft.elements : draft.elements.map(element => ({
    ...element, bbox: scaleBBox(element.bbox, draft.canvas, canvas),
  }));
  return reconcileBoardGeometry(previous, {
    ...doc, canvas, draftElements,
    summary: { ...doc.summary, meta: draft.summaryMeta, caption: draft.summaryCaption },
  });
}

const REALTIME_IMAGE_BUDGET = 24 * 1024 * 1024;
const REALTIME_SNAPSHOT_PIXELS = 4 * 1024 * 1024;
const compatibleBaseImage = /^data:image\/(?:png|jpe?g|webp|gif|svg\+xml)[;,]/i;

function encodeBaseImage(image: HTMLImageElement, mime: 'image/png' | 'image/jpeg', scale = 1): string {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) return '';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const encoded = canvas.toDataURL(mime, mime === 'image/jpeg' ? 0.92 : undefined);
  return encoded.startsWith(`data:${mime};base64,`) ? encoded : '';
}

export function templateWouldReplaceContent(doc: AtelierBoardDocument): boolean {
  const { summary } = doc;
  const hasCustomMeta = summary.meta.length > 0
    && !(summary.meta.length === 1 && CANVAS_PRESETS.some(preset => preset.ratio === summary.meta[0]));
  return Boolean(doc.draftElements.length || doc.vectors?.length || doc.sketches?.length
    || hasActivePalette(doc.palette) || normalizeCamera(doc.camera)
    || summary.caption || summary.visualFocus || summary.feeling || hasCustomMeta);
}

function imageData(file: File, errorMessage: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(errorMessage));
    reader.readAsDataURL(file);
  });
}

function Dimension({ label, value, regional, onChange }: {
  label: string; value: number; regional: boolean; onChange: (value: number) => void;
}) {
  const { t } = useLocale();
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
    {(!valid || misaligned) && <span className="dimension-warning" role="status">{valid ? t('notMultiple', multiple) : t('dimensionRange', MAX_CANVAS_EDGE)}</span>}
  </label>;
}

export default function App() {
  return <LocaleProvider><Board /></LocaleProvider>;
}

function Board() {
  const { locale, setLocale, t, availableLocales = listLocalePacks() } = useLocale();
  const translate = useRef(t);
  translate.current = t;
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== window.parent || window.parent === window) return;
      const { type, lang } = event.data ?? {};
      const resolved = type === 'atelier-board:locale' ? resolveRegisteredLocale(lang) : undefined;
      if (resolved) setLocale(resolved);
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [setLocale]);
  const [history, dispatch] = useReducer(historyReducer, null, (): History => ({ past: [], present: createInitialDocument(undefined, locale), future: [], coldStart: true }));
  const doc = useMemo(() => history.present.locale === locale
    ? history.present : { ...history.present, locale }, [history.present, locale]);
  const currentDocument = useRef(doc);
  const submittedPromptLayout = useRef<PromptLayoutSnapshot | undefined>(undefined);
  const submittedSuggestionsLayout = useRef<{ layout: PromptLayoutSnapshot; revision?: number } | undefined>(undefined);
  const [oldLayoutOverlayTarget, setOldLayoutOverlayTarget] = useState<OverlayTarget | null>(null);
  const [uiMode, setUiMode] = useState(loadUiMode);
  const update = useCallback((change: Parameters<UpdateDocument>[0], coalesceKey?: string, sliding?: boolean) => dispatch({
    type: 'edit', coalesceKey, sliding, editedAt: performance.now(),
    change(current) {
      const localized = current.locale === locale ? current : { ...current, locale };
      const next = change(localized);
      return next === localized ? current : next;
    },
  }), [locale]);
  const [selection, select] = useState<BoardSelection | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [snap, setSnap] = useState(true);
  const [grid, setGrid] = useState(true);
  const [guide, setGuide] = useState<CompositionGuide>('none');
  const [{ ghost, opacity }, setGhostSettings] = useState({ ghost: true, opacity: 0.38 });
  const [underlay, setUnderlay] = useState<boolean>();
  const [underlayOpacity, setUnderlayOpacity] = useState(0.35);
  const [viewKey, setViewKey] = useState(0);
  const [previewMode, setPreviewMode] = useState<'markdown' | 'json' | 'comfyui'>('json');
  const [controlMapSettings, setControlMapSettings] = useState<ControlMapSettings>(DEFAULT_CONTROL_MAP_SETTINGS);
  const [syncingControlMaps, setSyncingControlMaps] = useState(false);
  const comfyAreaMode: ComfyAreaMode = doc.regionalOptions?.areaMode ?? 'pixel';
  const includeVectorsInRegional = doc.regionalOptions?.includeVectors ?? true;
  function updateRegionalOptions(patch: Partial<NonNullable<AtelierBoardDocument['regionalOptions']>>) {
    update(current => {
      const areaMode = patch.areaMode ?? current.regionalOptions?.areaMode ?? 'pixel';
      const includeVectors = patch.includeVectors ?? current.regionalOptions?.includeVectors ?? true;
      const regionalOptions = areaMode === 'pixel' && includeVectors ? undefined
        : { ...(areaMode !== 'pixel' && { areaMode }), ...(!includeVectors && { includeVectors }) };
      return { ...current, regionalOptions };
    }, 'regional-options');
  }
  const [templateOpen, setTemplateOpen] = useState(false);
  const [localeModalOpen, setLocaleModalOpen] = useState(false);
  const [dismissedLints, setDismissedLints] = useState<string[]>([]);
  const [linterOpen, setLinterOpen] = useState(false);
  const [documentVersion, setDocumentVersion] = useState(0);
  const resetDocumentUi = useCallback(() => {
    setOldLayoutOverlayTarget(null);
    setDismissedLints([]);
    setDocumentVersion(version => version + 1);
  }, []);
  const [toast, setToast] = useState({ message: '', id: 0, error: false });
  const [syncing, setSyncing] = useState(false);
  const [directoryName, setDirectoryName] = useState('');
  const [mossText, setMossText] = useState('');
  const [mossError, setMossError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<StageHandle>(null);
  const clipboard = useRef(new ClipboardFileAdapter(() => currentDocument.current.locale ?? 'zh')).current;
  const directory = useRef(new LocalDirectoryAdapter(() => currentDocument.current.locale ?? 'zh')).current;
  const imageRequest = useRef(0);
  const [referenceEditor, setReferenceEditor] = useState<ReferenceEditor | null>(null);
  const [loadingReferences, setLoadingReferences] = useState(false);
  const referenceRequest = useRef(0);
  const referenceBatch = useRef<number | null>(null);
  const resetReferenceUi = useCallback(() => {
    referenceRequest.current++;
    referenceBatch.current = null;
    setLoadingReferences(false);
    setReferenceEditor(null);
  }, []);
  const navigateHistory = useCallback((type: 'undo' | 'redo') => {
    imageRequest.current++;
    resetReferenceUi();
    dispatch({ type });
  }, [resetReferenceUi]);
  useEffect(() => {
    if (currentDocument.current.mode !== doc.mode) setOldLayoutOverlayTarget(null);
    if (currentDocument.current.mode === 'critique' && doc.mode === 'draft' && doc.critique.imageDataUrl) {
      setUnderlay(previous => previous ?? true);
    }
    currentDocument.current = doc;
  }, [doc]);
  const notify = useCallback((message: string, error = false) => setToast(previous => ({ message, error, id: previous.id + 1 })), []);
  const replaceRemote = useCallback((next: AtelierBoardDocument, meta: RemoteReplaceMeta) => {
    const current = currentDocument.current;
    const source = next.critique.sourceContext;
    const previousSource = current.critique.sourceContext;
    const promptUpdated = source?.source === 'atelier-ai' && (
      !samePromptSource(previousSource, source) || previousSource?.basedOnOlderLayout !== source.basedOnOlderLayout
      || current.critique.history?.at(-1)?.id !== next.critique.history?.at(-1)?.id
    );
    let matchedLayout: PromptLayoutSnapshot | undefined;
    if (meta.promptMatchedDocument) matchedLayout = extractLayoutSnapshot(meta.promptMatchedDocument);
    else if (promptUpdated) matchedLayout = source.basedOnOlderLayout ? submittedPromptLayout.current : extractLayoutSnapshot(next);
    if (promptUpdated) submittedPromptLayout.current = undefined;
    const suggestionsMeta = next.critique.suggestionsMeta;
    const suggestionsRevision = suggestionsMeta?.basedOnLayoutRevision ?? suggestionsMeta?.basedOnLayout?.layoutRevision;
    const submitted = submittedSuggestionsLayout.current;
    const merge = meta.promptMerge;
    let matchedSuggestionsLayout: PromptLayoutSnapshot | undefined;
    if (suggestionsMeta?.basedOnOlderLayout && next.critique.suggestions?.length) {
      if (merge && suggestionsRevision === merge.baseLayoutRevision) {
        matchedSuggestionsLayout = extractLayoutSnapshot(merge.base);
      } else if (submitted && submitted.revision === suggestionsRevision) {
        matchedSuggestionsLayout = submitted.layout;
      }
    }
    if (meta.mergedPrompt) {
      dispatch({ type: 'remote', doc: next, mergedPrompt: true, promptMerge: merge, matchedLayout, matchedSuggestionsLayout });
      return;
    }

    stage.current?.cancelGesture();
    imageRequest.current++;
    resetReferenceUi();
    if (next.mode === 'critique' && next.draftElements.length > 0
      && JSON.stringify(next.draftElements) !== JSON.stringify(currentDocument.current.draftElements)) {
      setGhostSettings(previous => previous.ghost && previous.opacity > 0 ? previous : { ghost: true, opacity: 0.45 });
    }
    resetDocumentUi();
    dispatch({ type: 'remote', doc: next, matchedLayout, matchedSuggestionsLayout });
    if (meta.overwroteLocalEdits) notify(translate.current('remoteOverwrite'));
  }, [notify, resetReferenceUi, resetDocumentUi]);

  const draft = doc.mode === 'draft';
  const mossMode = draft && doc.outputIntent === 'moss-layout-json';
  const regionalMode = draft && doc.outputIntent === 'regional-area';
  const currentTools = draft ? draftKinds : critiqueOps;
  const activeTool = tool === 'select' || isVectorTool(tool) || isSketchTool(tool) || Object.hasOwn(currentTools, tool) ? tool : 'select';
  const layer = draft && selection?.kind === 'layer' ? doc.draftElements.find(entry => entry.id === selection.id) : undefined;
  const item = !draft && selection?.kind === 'item' ? doc.critique.items.find(entry => entry.id === selection.id) : undefined;
  const vector = selection?.kind === 'vector' ? doc.vectors?.find(entry => entry.id === selection.id) : undefined;
  const sketch = selection?.kind === 'sketch' ? doc.sketches?.find(entry => entry.id === selection.id) : undefined;
  const suggestion = !draft && selection?.kind === 'suggestion'
    ? doc.critique.suggestions?.find(entry => entry.id === selection.id) : undefined;
  const selected = layer || item || vector || sketch || suggestion ? selection : null;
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
  const renderLiveSnapshot = useCallback((document: AtelierBoardDocument) => renderAnnotatedSnapshot(document, {
    showGrid: grid, ghostOpacity, underlayOpacity: visibleUnderlayOpacity, maxPixels: REALTIME_SNAPSHOT_PIXELS,
  }), [grid, ghostOpacity, visibleUnderlayOpacity]);
  const realtime = useRealtimeBoard(doc, replaceRemote, renderLiveSnapshot);
  const offline = !realtime.channel;
  const realtimeConnected = useRef(!offline);
  realtimeConnected.current = !offline;
  const bridgeUrl = realtime.channel?.mode === 'mcp-app' ? realtime.bridgeUrl : undefined;
  const connection = realtime.channel?.mode === 'mcp-app' ? t('liveAntigravity') : offline ? t('offline') : t('liveBridge');
  const sourceContext = doc.critique.sourceContext;
  const revertLayout = useMemo(() => findPromptRevertLayout(doc, history.past, history.promptMatchedLayout),
    [doc, history.past, history.promptMatchedLayout]);
  const suggestionsMeta = doc.critique.suggestionsMeta;
  const staleSuggestions = !draft && !!doc.critique.suggestions?.length && suggestionsMeta?.basedOnOlderLayout === true;
  const matchedSuggestionsLayout = history.suggestionsMatchedLayout?.meta === suggestionsMeta
    ? history.suggestionsMatchedLayout?.layout : undefined;
  const revertSuggestions = useMemo(() => staleSuggestions
    ? findLayoutRevert(doc, history.past, suggestionsMeta.basedOnLayout, matchedSuggestionsLayout) : undefined,
  [doc, history.past, staleSuggestions, suggestionsMeta, matchedSuggestionsLayout]);
  const olderSuggestionsLayout = useMemo(() => staleSuggestions
    ? suggestionsMeta.basedOnLayout ?? (matchedSuggestionsLayout
      && previewMatchedLayout(doc, matchedSuggestionsLayout, suggestionsMeta.basedOnLayoutRevision)) : undefined,
  [doc, staleSuggestions, suggestionsMeta, matchedSuggestionsLayout]);
  const olderPromptLayout = useMemo(() => sourceContext?.basedOnOlderLayout
    ? sourceContext.basedOnLayout ?? (revertLayout && previewMatchedLayout(doc, revertLayout, sourceContext.basedOnLayoutRevision)) : undefined,
  [doc, sourceContext, revertLayout]);
  const currentLayout = useMemo(() => buildLayoutSnapshotPreview(doc, realtime.currentLayoutRevision), [doc, realtime.currentLayoutRevision]);
  const oldLayoutOverlay = (oldLayoutOverlayTarget === 'prompt' ? olderPromptLayout
    : oldLayoutOverlayTarget === 'suggestions' ? olderSuggestionsLayout : undefined) ?? null;
  useEffect(() => {
    if (!oldLayoutOverlay) setOldLayoutOverlayTarget(null);
  }, [oldLayoutOverlay, oldLayoutOverlayTarget]);

  function toggleOldLayoutOverlay(target: OverlayTarget) {
    setOldLayoutOverlayTarget(active => active === target ? null : target);
  }

  const sourceDraft = useMemo(() => sourceContext && parseSourceMossDraft(sourceContext, doc.canvas), [sourceContext, doc.canvas]);
  const compiled = mossMode ? compileMossLayout(doc) : null;
  const regional = regionalMode ? compileRegionalLayout(doc, { locale, includeVectors: includeVectorsInRegional }) : null;
  const comfyWorkflow = useMemo(() => regionalMode
    ? compileComfyUiRegionalWorkflow(doc, { mode: comfyAreaMode, locale, includeVectors: includeVectorsInRegional })
    : null, [doc, comfyAreaMode, locale, regionalMode, includeVectorsInRegional, availableLocales]);
  const regionalVectorCount = useMemo(() => regionalMode
    ? compileVectorPromptCues(doc, locale).injectedCount : 0, [doc, locale, regionalMode, availableLocales]);
  const lints = useMemo(() => lintBoard(doc, locale), [doc, locale, availableLocales]);
  const visibleDiagnostics = visibleLints(lints, dismissedLints);
  const hasLintWarning = visibleDiagnostics.some(issue => issue.level === 'warning');
  const showComfy = regionalMode && previewMode === 'comfyui';
  const issues = (showComfy ? comfyWorkflow : compiled ?? regional)?.issues;
  useEffect(() => {
    if (!regionalMode) setPreviewMode(previous => previous === 'comfyui' ? 'markdown' : previous);
  }, [regionalMode]);
  const markdown = buildSemanticContext(doc);
  const showJson = issues !== undefined && previewMode === 'json';
  const jsonLabel = regionalMode ? t('regionalJson') : 'MOSS JSON';
  const jsonPreview = compiled?.finalSingleLineJson
    ?? (regional?.valid ? regional.formattedJson : t('fixRegional'));
  const preset = CANVAS_PRESETS.find(entry => entry.width === doc.canvas.width && entry.height === doc.canvas.height);

  useEffect(() => {
    if (!toast.message) return;
    const timer = window.setTimeout(() => setToast(previous => ({ ...previous, message: '' })), 4200);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.message]);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (dialog.current?.open || referenceEditor || historyOpen || templateOpen || localeModalOpen || event.isComposing) return;
      const editing = event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]')
        || document.activeElement?.closest('input,textarea,select,[contenteditable]');
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        if (editing) return;
        event.preventDefault();
        navigateHistory(event.shiftKey ? 'redo' : 'undo');
        return;
      }
      if (editing || event.ctrlKey || event.metaKey || event.altKey) return;
      const index = Number(event.key) - 1;
      const kind = boardTools(draft)[index];
      if (event.key.toLowerCase() === 'v') setTool('select');
      else if (event.key.toLowerCase() === 'f') setTool('flow');
      else if (event.key.toLowerCase() === 'c') setTool('contour');
      else if (kind) setTool(kind);
      else if (event.key === 'Escape') {
        if (stage.current?.cancelGesture()) return;
        if (tool !== 'select') setTool('select');
        else select(null);
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [draft, referenceEditor, historyOpen, templateOpen, localeModalOpen, navigateHistory, tool]);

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

  function copyPrompt(text: string) {
    void run(async () => {
      await clipboard.copyText(text);
      return t('promptCopied');
    });
  }

  function restoreSourceDraft() {
    if (!sourceDraft) return;
    update(current => applyGhostDraft(current, sourceDraft, current.critique.imageDataUrl ? current.canvas : sourceDraft.canvas));
    showGhostDraft();
    notify(t('restoredGhost'));
  }

  const loadImage = useCallback(async (file: File) => {
    const request = ++imageRequest.current;
    try {
      const originalDataUrl = await imageData(file, t('readBaseFailed'));
      if (request !== imageRequest.current || currentDocument.current.mode !== 'critique') return;
      const image = new Image();
      image.src = originalDataUrl;
      await image.decode();
      const latest = currentDocument.current;
      if (request !== imageRequest.current || latest.mode !== 'critique') return;
      const { naturalWidth, naturalHeight } = image;
      if (!isValidCanvasSize(naturalWidth, naturalHeight)) {
        notify(canvasSizeError(locale), true);
        return;
      }
      const dimensions = { width: naturalWidth, height: naturalHeight };
      let metadata: Awaited<ReturnType<typeof parseImageMetadata>>;
      if (file.size <= MAX_SCAN_BYTES) {
        const buffer = await file.arrayBuffer();
        if (request !== imageRequest.current || currentDocument.current.mode !== 'critique') return;
        metadata = await parseImageMetadata(new Uint8Array(buffer), { ...latest.canvas, ...dimensions });
        if (request !== imageRequest.current || currentDocument.current.mode !== 'critique') return;
      }
      let imageDataUrl = originalDataUrl;
      let optimized = realtimeConnected.current && originalDataUrl.length > REALTIME_IMAGE_BUDGET;
      if (!optimized && !compatibleBaseImage.test(originalDataUrl)) {
        imageDataUrl = encodeBaseImage(image, 'image/png');
        optimized = realtimeConnected.current && imageDataUrl.length > REALTIME_IMAGE_BUDGET;
      }
      if (optimized) {
        imageDataUrl = encodeBaseImage(image, 'image/jpeg');
        if (!imageDataUrl || imageDataUrl.length > REALTIME_IMAGE_BUDGET) {
          const scale = Math.min(0.8, Math.sqrt(REALTIME_SNAPSHOT_PIXELS / (naturalWidth * naturalHeight)));
          imageDataUrl = encodeBaseImage(image, 'image/jpeg', scale);
        }
        if (!imageDataUrl || imageDataUrl.length > REALTIME_IMAGE_BUDGET) {
          notify(t('baseImageOverBudget'), true);
          return;
        }
      }
      if (!imageDataUrl) throw new Error(t('decodeFailed'));
      const imageName = file.name || t('pastedBase');
      const ghostDraft = metadata?.mossDraft;
      const createdAt = new Date().toISOString();
      const previousPromptId = createId('prompt');
      const incomingPromptId = metadata?.context ? createId('prompt') : undefined;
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
        const nextRound = current.critique.round + (replacesImage(current) ? 1 : 0);
        let promptHistory = current.critique.history;
        if (previousContext && previousContext !== sourceContext
          && (previousContext.positivePrompt.trim() || previousContext.negativePrompt?.trim())) {
          promptHistory = appendPromptHistory(promptHistory, createPromptHistoryEntry(previousContext, {
            round: current.critique.round, imageName: current.critique.imageName, createdAt, id: previousPromptId,
          }));
        }
        if (metadata?.context) {
          promptHistory = appendPromptHistory(promptHistory, createPromptHistoryEntry(metadata.context, { round: nextRound, imageName, createdAt, id: incomingPromptId }));
        }
        const next = {
          ...current,
          canvas,
          draftElements: resized ? current.draftElements.map(element => ({
            ...element, bbox: scaleBBox(element.bbox, current.canvas, canvas),
          })) : current.draftElements,
          critique: {
            ...current.critique, imageDataUrl, imageName,
            suggestions: current.critique.imageDataUrl === imageDataUrl ? current.critique.suggestions : undefined,
            suggestionsMeta: current.critique.imageDataUrl === imageDataUrl ? current.critique.suggestionsMeta : undefined,
            round: nextRound, history: promptHistory,
            items,
            imageNaturalWidth: dimensions.width, imageNaturalHeight: dimensions.height,
            sourceContext, strategy,
          },
        };
        return ghostDraft && current.draftElements.length === 0
          ? applyGhostDraft(next, ghostDraft, canvas, current) : reconcileBoardGeometry(current, next);
      }, imageNotice: (previous, next) => {
        const showGhost = Boolean(ghostDraft && previous.draftElements.length === 0);
        const source = metadata?.context.source;
        const message = showGhost ? t('restoredComfy')
          : source === 'comfyui-png' ? t('extractedComfy')
          : source === 'a1111-png' ? t('extractedA1111')
          : source === 'novelai-png' ? t('extractedNovelAi')
          : source === 'image-exif' ? t('extractedExif')
          : metadata === undefined ? t('metadataSkipped') : t('loadedBase');
        const roundMessage = next.critique.round !== previous.critique.round ? t('advancedRound', next.critique.round) : '';
        const archiveMessage = shouldArchive(previous) ? t('archivedRound') : '';
        const oldContext = previous.critique.sourceContext;
        const oversizedSnapshot = [oldContext !== next.critique.sourceContext ? oldContext : undefined, metadata?.context]
          .some(context => context && (context.positivePrompt.trim() || context.negativePrompt?.trim()) && !fitsPromptHistoryEntry(context));
        const snapshotMessage = oversizedSnapshot ? ` · ${t('promptSnapshotTooLarge')}` : '';
        const optimizationMessage = optimized ? ` · ${t(metadata?.context ? 'baseImageOptimizedWithMetadata' : 'baseImageOptimized')}` : '';
        return { message: message + roundMessage + archiveMessage + snapshotMessage + optimizationMessage, showGhost, resetView: true };
      } });
    } catch {
      if (request === imageRequest.current && currentDocument.current.mode === 'critique') {
        notify(t('decodeFailed'), true);
      }
    }
  }, [locale, notify, t]);

  async function run(operation: () => Promise<string | undefined>) {
    try {
      const result = await operation();
      if (result) notify(result);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      notify(error instanceof Error ? error.message : t('operationFailed'), true);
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
        if (!context) throw new Error(t('saveTargetFailed'));
        context.drawImage(image, 0, 0);
        targetImageDataUrl = canvas.toDataURL('image/png');
        if (!targetImageDataUrl.startsWith('data:image/png;base64,')) throw new Error(t('saveTargetFailed'));
      }
      update(current => {
        const { critique } = current;
        if (current.mode !== 'critique' || critique.imageDataUrl !== imageDataUrl || critique.targetImageDataUrl
          || effectiveCritiqueStrategy(critique) !== 'iterative-restore') return current;
        return { ...current, critique: {
          ...critique,
          targetImageName: imageName?.trim() || t('restoreTarget'), targetImageDataUrl,
        } };
      });
      return undefined;
    });
  }

  function review(action: Parameters<typeof reviewSuggestions>[1]) {
    const result = reviewSuggestions(doc.critique, action);
    if (result.critique === doc.critique) return;
    update(current => current.critique === doc.critique ? { ...current, critique: result.critique } : current);
    if (result.selection) {
      select(result.selection);
      setTool('select');
    } else if (selection?.kind === 'suggestion' && !result.critique.suggestions?.some(entry => entry.id === selection.id)) {
      select(null);
    }
  }

  function applyTemplate(id: string, keepCanvasSize: boolean) {
    const template = COMPOSITION_TEMPLATES.find(entry => entry.id === id);
    if (!template) return;
    stage.current?.cancelGesture();
    imageRequest.current++;
    resetReferenceUi();
    resetDocumentUi();
    update(current => applyCompositionTemplate(id, current, { keepCanvasSize, locale }));
    if (!keepCanvasSize && (doc.canvas.width !== template.recommendedCanvas.width || doc.canvas.height !== template.recommendedCanvas.height)) {
      setViewKey(key => key + 1);
    }
    select(null);
    setTool('select');
    setTemplateOpen(false);
  }

  function replace(next: AtelierBoardDocument) {
    submittedPromptLayout.current = undefined;
    submittedSuggestionsLayout.current = undefined;
    resetDocumentUi();
    imageRequest.current++;
    resetReferenceUi();
    update(() => next);
    select(null);
    setTool('select');
    setViewKey(key => key + 1);
  }

  const addReferenceFiles = useCallback(async (files: File[]) => {
    if (!files.length || referenceBatch.current !== null) return;
    const available = MAX_REFERENCE_ASSETS - (currentDocument.current.references?.length ?? 0);
    if (available <= 0) {
      notify(t('referenceLimit', MAX_REFERENCE_ASSETS), true);
      return;
    }
    const images = files.filter(file => !file.type || file.type.startsWith('image/'));
    if (!images.length) {
      notify(t('chooseImages'), true);
      return;
    }
    const batch = ++referenceRequest.current;
    referenceBatch.current = batch;
    setLoadingReferences(true);
    const results = await Promise.allSettled(images.slice(0, available).map(async file => ({
      ...await loadCompressedReferenceFile(file, locale), id: createId('ref'),
    })));
    if (referenceRequest.current !== batch) return;
    referenceBatch.current = null;
    setLoadingReferences(false);
    const loaded = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    if (!loaded.length) {
      notify(t('decodeReferenceFailed'), true);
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
      t('referencesAdded', loaded.length),
      images.length > available ? t('referenceLimitShort', MAX_REFERENCE_ASSETS) : '',
      results.length > loaded.length || files.length > images.length ? t('referencesSkipped') : '',
    ].filter(Boolean).join(t('noticeSeparator'));
    notify(note);
  }, [notify, t, update]);

  useEffect(() => {
    function paste(event: ClipboardEvent) {
      if (dialog.current?.open || referenceEditor || historyOpen || templateOpen || localeModalOpen) return;
      const files = Array.from(event.clipboardData?.items ?? []).flatMap(item => {
        const file = item.type.startsWith('image/') ? item.getAsFile() : null;
        return file ? [file] : [];
      });
      if (!files.length) return;
      const focus = document.activeElement?.closest('input, textarea, select, [contenteditable]');
      if (focus && event.clipboardData?.getData('text/plain')) return;
      event.preventDefault();
      if (currentDocument.current.mode === 'critique') void loadImage(files[0]);
      else void addReferenceFiles(files);
    }
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [addReferenceFiles, loadImage, referenceEditor, historyOpen, templateOpen, localeModalOpen]);

  function removeReference(id: string) {
    update(current => sanitizeBoardBoxReferences(removeReferenceAsset(current, id)));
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
    select({ kind: selection.targetMode === 'draft' ? 'layer' : 'item',
      id: editing?.targetMode === 'draft' ? editing.layerId : editing?.itemId ?? ids.boxes[0] });
    setTool('select');
  }

  function setMode(mode: BoardMode) {
    if (doc.mode === mode) return;
    setOldLayoutOverlayTarget(null);
    imageRequest.current++;
    update(current => ({ ...current, mode }));
    setTool('select');
    select(null);
  }

  function changeDimension(key: 'width' | 'height', value: number) {
    const proposed = { ...doc.canvas, [key]: value };
    if (!isValidCanvasSize(proposed.width, proposed.height)) {
      notify(canvasSizeError(locale), true);
      return;
    }
    update(current => {
      if (value === current.canvas[key]) return current;
      const canvas = { ...current.canvas, [key]: value };
      return reconcileBoardGeometry(current, { ...current, canvas });
    });
    if (value !== doc.canvas[key]) setViewKey(previous => previous + 1);
  }

  function patchLayer(id: string, patch: Partial<DraftElement>, coalesceKey?: string, sliding?: boolean) {
    update(current => {
      const layer = current.draftElements.find(entry => entry.id === id);
      if (!layer) return current;
      let allowedPatch = patch;
      if (layer.locked && patch.locked !== false && (Object.hasOwn(patch, 'bbox') || Object.hasOwn(patch, 'rotation'))) {
        const { bbox: _bbox, rotation: _rotation, ...rest } = patch;
        if (!Object.keys(rest).length) return current;
        allowedPatch = rest;
      }
      const next = { ...layer, ...allowedPatch };
      const vectors = allowedPatch.bbox || Object.hasOwn(allowedPatch, 'rotation')
        ? syncVectorsForMovedBox(current.vectors, id, next.bbox, next.rotation, current.canvas) : current.vectors;
      return { ...current, vectors, draftElements: current.draftElements.map(entry => entry.id === id ? next : entry) };
    }, coalesceKey, sliding);
  }

  function patchItem(id: string, patch: Partial<CritiqueItem>, coalesceKey?: string, sliding?: boolean) {
    update(current => {
      const item = current.critique.items.find(entry => entry.id === id);
      if (!item) return current;
      const next = { ...item, ...patch };
      if (patch.op !== undefined && patch.op !== item.op) {
        const { width, height } = current.canvas;
        next.targetBbox = patch.op === 'move'
          ? item.targetBbox ?? moveFreeBBox(initialTarget(item.actualBbox), 0, 0, width, height) : undefined;
        next.targetRotation = patch.op === 'move' ? item.actualRotation : undefined;
      }
      const vectors = patch.actualBbox || Object.hasOwn(patch, 'actualRotation')
        ? syncVectorsForMovedBox(current.vectors, id, next.actualBbox, next.actualRotation, current.canvas) : current.vectors;
      const items = current.critique.items.map(entry => entry.id === id ? next : entry);
      return { ...current, vectors, critique: { ...current.critique, items } };
    }, coalesceKey, sliding);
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

  function createVector(from: BoardVector['from'], to: BoardVector['to'], anchors?: Pick<BoardVector, 'fromAnchor' | 'toAnchor'>) {
    if (!isVectorTool(activeTool)) return;
    const kind = activeTool;
    const id = createId('vector');
    update(current => ({ ...current, vectors: [...(current.vectors ?? []), {
      id, kind, from, to, ...anchors, label: vectorKindLabel(kind, locale), comment: '',
    }] }));
    select({ kind: 'vector', id });
    setTool('select');
  }

  function createSketch(kind: BoardSketchStroke['kind'], points: BoardSketchStroke['points']) {
    const latest = currentDocument.current;
    if ((latest.sketches?.length ?? 0) >= MAX_SKETCH_STROKES) {
      notify(t('sketchLimit', MAX_SKETCH_STROKES), true);
      return;
    }
    const checked = prepareSketchPoints(points, latest.canvas);
    if (checked.length < 2 || checked.length > MAX_SKETCH_POINTS) {
      notify(t('invalidSketch'), true);
      return;
    }
    const id = createId('sketch');
    update(current => {
      if ((current.sketches?.length ?? 0) >= MAX_SKETCH_STROKES) return current;
      const prepared = current.canvas === latest.canvas ? checked : prepareSketchPoints(points, current.canvas);
      if (prepared.length < 2 || prepared.length > MAX_SKETCH_POINTS) return current;
      return { ...current, sketches: [...(current.sketches ?? []), { id, kind, points: prepared, label: '', comment: '' }] };
    });
    select({ kind: 'sketch', id });
  }

  function patchSketch(id: string, patch: Partial<BoardSketchStroke>, coalesceKey?: string) {
    update(current => ({ ...current, sketches: current.sketches?.map(entry => entry.id === id ? { ...entry, ...patch } : entry) }), coalesceKey);
  }

  function createBox(bbox: BBoxXYXY) {
    if (activeTool === 'select' || isVectorTool(activeTool) || isSketchTool(activeTool)) return;
    const id = createId(draft ? 'el' : 'review');
    if (draft) {
      const kind = activeTool as DraftElement['kind'];
      update(current => {
        const zIndex = (draftOrder(current).at(-1)?.zIndex ?? 0) + 1;
        return { ...current, draftElements: [...current.draftElements, { id, kind, bbox, zIndex, label: draftKindLabel(kind, locale), caption: '', locked: false }] };
      });
    } else {
      const op = activeTool as CritiqueItem['op'];
      update(current => ({
        ...current,
        critique: { ...current.critique, items: [...current.critique.items, {
          id, op, label: critiqueOpLabel(op, locale), comment: '', status: 'open', actualBbox: bbox,
          targetBbox: op === 'move' ? moveFreeBBox(initialTarget(bbox), 0, 0, current.canvas.width, current.canvas.height) : undefined,
        }] },
      }));
    }
    select({ kind: draft ? 'layer' : 'item', id });
    setTool('select');
  }

  function editBox(id: string, part: BoxPart, bbox: BBoxXYXY, rotation?: number) {
    if (draft) patchLayer(id, { bbox, ...(rotation !== undefined && { rotation }) });
    else if (part === 'target') patchItem(id, { targetBbox: bbox, ...(rotation !== undefined && { targetRotation: rotation }) });
    else patchItem(id, { actualBbox: bbox, ...(rotation !== undefined && { actualRotation: rotation }) });
  }

  function importMoss(event: FormEvent) {
    event.preventDefault();
    try {
      const imported = parseMossJsonToDraft(mossText, doc.canvas, locale);
      const { width, height } = imported.canvas;
      if (!isValidCanvasSize(width, height)) throw new Error(canvasSizeError(locale));
      replace(reconcileBoardGeometry(doc, {
        ...doc, mode: 'draft', outputIntent: 'moss-layout-json', canvas: imported.canvas, draftElements: imported.elements,
        summary: { ...doc.summary, meta: imported.summaryMeta, caption: imported.summaryCaption },
      }));
      dialog.current?.close();
      notify(t('mossImported'));
    } catch (error) {
      setMossError(error instanceof Error && !(error instanceof SyntaxError) ? error.message : t('mossParseFailed'));
    }
  }

  function revertToLayout(layout: PromptLayoutSnapshot, target: OverlayTarget) {
    setOldLayoutOverlayTarget(null);
    stage.current?.cancelGesture();
    imageRequest.current++;
    resetReferenceUi();
    update(current => {
      if (target === 'prompt') {
        return current.critique.sourceContext === sourceContext ? revertPromptLayout(current, layout) : current;
      }
      return current.critique.suggestionsMeta === suggestionsMeta ? revertSuggestionsLayout(current, layout) : current;
    });
    if (doc.canvas.width !== layout.canvas.width || doc.canvas.height !== layout.canvas.height) setViewKey(key => key + 1);
    if (doc.mode !== layout.mode) {
      select(null);
      setTool('select');
    }
    notify(t(target === 'prompt' ? 'revertedToPromptLayout' : 'revertedToSuggestionsLayout'));
  }

  function revertToPromptLayout() {
    if (revertLayout && sourceContext?.basedOnOlderLayout) revertToLayout(revertLayout, 'prompt');
  }

  function revertToSuggestionsLayout() {
    if (revertSuggestions && staleSuggestions) revertToLayout(revertSuggestions, 'suggestions');
  }

  function dismissStalePrompt() {
    update(clearStalePrompt);
    notify(t('stalePromptDismissed'));
  }

  function dismissStaleSuggestions() {
    update(clearStaleSuggestions);
    notify(t('staleSuggestionsDismissed'));
  }

  function rememberSubmittedLayout(revision?: number) {
    const layout = extractLayoutSnapshot(doc);
    submittedPromptLayout.current = layout;
    if (doc.mode === 'critique') submittedSuggestionsLayout.current = { layout, revision };
  }

  function submit(attach: boolean, regenerate?: OverlayTarget) {
    if (regenerate) setOldLayoutOverlayTarget(null);
    const copiedMessage = regenerate === 'suggestions' ? 'regenerateSuggestionsCopied' : 'regeneratePromptCopied';
    void run(async () => {
      if (offline) {
        if (!regenerate && doc.references?.length) {
          const [annotated, sheet] = await Promise.all([snapshot(), renderReferenceSheet(doc)]);
          const message = await clipboard.syncToHarness({ document: doc, markdown, annotatedPng: annotated.blob, referenceSheetPng: sheet?.blob });
          rememberSubmittedLayout();
          return message;
        }
        await clipboard.copySemanticMarkdown(markdown);
        rememberSubmittedLayout();
        return t(regenerate ? copiedMessage : 'offlineCopied');
      }
      if (realtime.submitting) return;
      const copyBrief = regenerate && realtime.channel?.mode === 'local-bridge';
      const [result] = await Promise.all([
        realtime.submit(() => renderLiveSnapshot(doc), attach).then(receipt => {
          if (receipt) rememberSubmittedLayout(receipt.layoutRevision);
          return receipt;
        }),
        copyBrief ? clipboard.copySemanticMarkdown(markdown) : undefined,
      ]);
      if (!result) return;
      if (result.deliveryFailed) {
        notify(result.message, true);
        return;
      }
      return copyBrief ? t(copiedMessage) : result.message;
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
        const latestComfyWorkflow = latestDoc.mode === 'draft' && latestDoc.outputIntent === 'regional-area'
          ? compileComfyUiRegionalWorkflow(latestDoc) : null;
        const activeSelectedId = latestDoc.mode === 'draft'
          ? (selection?.kind === 'layer' && latestDoc.draftElements.some(entry => entry.id === selection.id) ? selection.id : undefined)
          : (selection?.kind === 'item' && latestDoc.critique.items.some(entry => entry.id === selection.id) ? selection.id : undefined);
        const maskScope = controlMapSettings.maskScope === 'selected' && activeSelectedId ? 'selected' : 'all';
        const [annotated, sheet, sketchMap, maskMap] = await Promise.all([
          renderSnapshot(latestDoc),
          renderReferenceSheet(latestDoc),
          renderCleanSketchMap(latestDoc, {
            background: controlMapSettings.sketchBackground,
            includeFlow: !controlMapSettings.contoursOnly,
          }),
          renderCleanMaskMap(latestDoc, {
            scope: maskScope,
            selectedId: activeSelectedId,
            invert: controlMapSettings.maskInvert,
            includeClosedContours: controlMapSettings.includeClosedContours,
            featherPx: controlMapSettings.maskFeatherPx,
          }),
        ]);
        const result = await directory.syncToHarness({
          document: latestDoc, markdown: latestMarkdown, annotatedPng: annotated.blob, referenceSheetPng: sheet?.blob,
          mossJson: latestCompiled?.valid ? latestCompiled.finalSingleLineJson : undefined,
          regionalJson: latestRegional?.valid ? latestRegional.formattedJson : undefined,
          comfyWorkflowJson: latestComfyWorkflow?.valid ? latestComfyWorkflow.formattedJson : undefined,
          sketchControlPng: sketchMap?.blob,
          maskControlPng: maskMap?.blob,
        });
        if (latestRegional && !latestRegional.valid) return t('regionalSkipped', result);
        return latestCompiled && !latestCompiled.valid ? t('mossSkipped', result) : result;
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
      <nav className="mode-tabs" aria-label={t('boardMode')}>
        <button aria-pressed={draft} onClick={() => setMode('draft')}><strong>Draft</strong> {t('draftTab')}</button>
        <button aria-pressed={!draft} onClick={() => setMode('critique')}><strong>Critique</strong> {t('critiqueTab')}</button>
      </nav>
      <div className="top-actions">
        <select aria-label={t('canvasPreset')} value={preset?.id ?? ''} onChange={event => {
          const next = CANVAS_PRESETS.find(entry => entry.id === event.target.value);
          if (!next) return;
          update(current => {
            const canvas = { ...current.canvas, width: next.width, height: next.height };
            return reconcileBoardGeometry(current, { ...current, canvas });
          });
          setViewKey(previous => previous + 1);
        }}>
          <option value="" disabled>{t('customCanvas')}</option>
          {CANVAS_PRESETS.map(entry => <option key={entry.id} value={entry.id}>{canvasPresetName(entry, locale)}</option>)}
        </select>
        {uiMode === 'pro' && <>
          <div className="dimensions">
            <Dimension key={`width-${doc.canvas.width}`} label={t('width')} value={doc.canvas.width} regional={regionalMode} onChange={value => changeDimension('width', value)} />
            <span>×</span>
            <Dimension key={`height-${doc.canvas.height}`} label={t('height')} value={doc.canvas.height} regional={regionalMode} onChange={value => changeDimension('height', value)} />
          </div>
          <button className="top-btn" aria-pressed={grid} onClick={() => setGrid(!grid)}><Grid2X2 size={15} /> {t('grid')}</button>
          <select className="guide-select" aria-label={t('guides')} value={guide} onChange={event => setGuide(event.target.value as CompositionGuide)}>
            <option value="none">{t('noGuide')}</option>
            <option value="thirds">{t('thirds')}</option>
            <option value="diagonal">{t('diagonal')}</option>
            <option value="golden">{t('golden')}</option>
          </select>
          <button className="top-btn" aria-pressed={doc.camera?.horizon?.enabled === true} onClick={() => {
            update(current => ({ ...current, camera: setHorizonEnabled(current.camera, !current.camera?.horizon?.enabled) }));
            if (!doc.camera?.horizon?.enabled) setTool('select');
          }}>{t('horizon')}</button>
          <button className="top-btn" aria-pressed={snap} onClick={() => setSnap(!snap)}>{t('snap')}</button>
        </>}
        <div className="history-controls">
          <button className="icon-btn" title={t('undoTitle')} aria-label={t('undo')} disabled={!history.past.length}
            onMouseDown={event => event.preventDefault()} onClick={() => navigateHistory('undo')}><Undo2 size={17} /></button>
          <button className="icon-btn" title={t('redoTitle')} aria-label={t('redo')} disabled={!history.future.length}
            onMouseDown={event => event.preventDefault()} onClick={() => navigateHistory('redo')}><Redo2 size={17} /></button>
        </div>
        {uiMode === 'pro' && <button className="top-btn" onClick={() => { setMossError(''); dialog.current?.showModal(); }}>{t('importMoss')}</button>}
        <button className="icon-btn" title={t('loadProject')} aria-label={t('loadProject')} onClick={() => void run(async () => {
          const loaded = await clipboard.importDocument();
          if (loaded) { replace(loaded); return t('projectLoaded'); }
        })}><FolderOpen size={17} /></button>
        <button className="icon-btn" title={t('saveProject')} aria-label={t('saveProject')} onClick={() => void run(async () => {
          await clipboard.exportDocument(doc, realtime.channel?.downloadFile);
          return t('projectDownloaded');
        })}><Save size={17} /></button>
        <div className="mode-tabs ui-mode-toggle" role="group" aria-label={t('uiMode')}>
          {(['simple', 'pro'] as const).map(mode => <button key={mode} type="button" aria-pressed={uiMode === mode} onClick={() => {
            setUiMode(mode);
            saveUiMode(mode);
          }}>{t(mode === 'simple' ? 'simpleView' : 'proView')}</button>)}
        </div>
        <select className="lang-select" aria-label={t('switchLanguage')} title={t('switchLanguage')}
          value={locale} onChange={event => {
            const next = event.currentTarget.value;
            if (next === '__manage__') setLocaleModalOpen(true);
            else setLocale(next);
          }}>
          {availableLocales.map(pack => <option key={pack.locale} value={pack.locale}>{pack.nativeName}</option>)}
          <option value="__manage__">+ {t('manageLocalePacks')}</option>
        </select>
      </div>
    </header>

    <main className="workspace">
      <Sidebar doc={doc} uiMode={uiMode} tool={activeTool} selected={selected} ghost={ghost} opacity={opacity}
        underlay={underlay ?? false} underlayOpacity={underlayOpacity} setUnderlay={setUnderlay} setUnderlayOpacity={setUnderlayOpacity}
        setTool={setTool} select={id => { select(id); setTool('select'); }}
        setGhost={value => setGhostSettings(previous => ({ ...previous, ghost: value }))}
        setOpacity={value => setGhostSettings(previous => ({ ...previous, opacity: value }))} image={loadImage} update={update}
        onAcceptSuggestion={id => review({ type: 'accept', id })} onDismissSuggestion={id => review({ type: 'dismiss', id })}
        onAcceptAllSuggestions={() => review({ type: 'accept-all' })} onClearSuggestions={() => review({ type: 'clear' })}
        staleSuggestionsActions={{
          comparison: olderSuggestionsLayout && {
            older: olderSuggestionsLayout, current: currentLayout, overlayActive: oldLayoutOverlayTarget === 'suggestions',
            onToggleOverlay: () => toggleOldLayoutOverlay('suggestions'),
          },
          regenerating: realtime.submitting, onRegenerate: () => submit(false, 'suggestions'),
          onRevert: revertSuggestions ? revertToSuggestionsLayout : undefined, onDismiss: dismissStaleSuggestions,
        }}
        loadingReferences={loadingReferences} addReferences={addReferenceFiles}
        openReference={assetId => setReferenceEditor({ assetId })} removeReference={removeReference} />
      <div className="canvas-column">
        <div className="canvas-header">
          <span>{draft ? t('draftStage') : t('critiqueStage', doc.critique.round)}</span>
          <div><button onClick={() => { replace(createPosterExample(locale)); notify(t('exampleLoaded')); }}>{t('loadExample')}</button>
            <button onClick={() => setTemplateOpen(true)}>{t('compositionTemplates')}</button>
            {(visibleDiagnostics.length > 0 || dismissedLints.length > 0 || linterOpen) && <button className="lint-toggle"
              data-level={visibleDiagnostics.length ? hasLintWarning ? 'warning' : 'tip' : undefined}
              aria-expanded={linterOpen} aria-controls={linterOpen ? 'board-linter' : undefined} onClick={() => setLinterOpen(open => !open)}>
              {visibleDiagnostics.length > 0 && <TriangleAlert size={13} aria-hidden="true" />}{t('linterBadge', visibleDiagnostics.length)}
            </button>}
            <button onClick={() => { replace({ ...createInitialDocument(preset, locale), mode: doc.mode, canvas: doc.canvas }); notify(t('canvasCleared')); }}>{t('clearCanvas')}</button></div>
        </div>
        {linterOpen && <LinterDrawer issues={visibleDiagnostics} dismissed={dismissedLints.length > 0}
          onRestore={() => setDismissedLints([])} onDismiss={id => setDismissedLints(previous => [...previous, id])}
          onSelect={id => { select({ kind: draft ? 'layer' : 'item', id }); setTool('select'); }} />}
        <Stage ref={stage} key={viewKey} doc={doc} tool={activeTool} selected={selected} snap={snap} showGrid={grid} guide={guide} ghostOpacity={ghostOpacity}
          underlayOpacity={visibleUnderlayOpacity} oldLayoutOverlay={oldLayoutOverlay} onSelect={next => {
            select(next);
            if (next?.kind === 'vector') setTool('select');
          }} onCreate={createBox} onEdit={editBox} onImage={loadImage}
          onCreateVector={createVector} onEditVector={patchVector}
          onEditCamera={camera => update(current => ({ ...current, camera: normalizeCamera({ ...current.camera, horizon: camera.horizon }) }), 'camera:horizon')}
          onSketchRejected={message => notify(message, true)} onCreateSketch={createSketch} onEditSketch={(id, points) => patchSketch(id, { points })} />
        <div className="canvas-footer"><span>{doc.canvas.width} × {doc.canvas.height} px</span><span>{t('canvasHelp')}</span></div>
      </div>
      <aside className="right-panel" aria-label={t('propertiesAndStudio')}>
        <Inspector doc={doc} uiMode={uiMode} canRevertPromptLayout={!!revertLayout} regeneratingPrompt={realtime.submitting}
          onRegeneratePrompt={() => submit(false, 'prompt')} onRevertPromptLayout={revertToPromptLayout} onDismissStalePrompt={dismissStalePrompt}
          olderLayout={olderPromptLayout} currentLayout={currentLayout} overlayActive={oldLayoutOverlayTarget === 'prompt'}
          onToggleOverlay={() => toggleOldLayoutOverlay('prompt')}
          layer={layer} item={item} suggestion={suggestion} documentVersion={documentVersion}
          onAcceptSuggestion={id => review({ type: 'accept', id })} onDismissSuggestion={id => review({ type: 'dismiss', id })} vector={vector} sketch={sketch} update={update}
          updateSketch={(patch, key) => { if (sketch) patchSketch(sketch.id, patch, key); }}
          deleteSketch={id => update(current => ({ ...current, sketches: current.sketches?.filter(entry => entry.id !== id) }))}
          pinRestoreTarget={pinRestoreTarget} notify={notify} copyPrompt={copyPrompt} openHistory={() => setHistoryOpen(true)}
          recropReference={assetId => {
            if (layer) setReferenceEditor({ assetId, targetMode: 'draft', layerId: layer.id });
            else if (item) setReferenceEditor({ assetId, targetMode: 'critique', itemId: item.id });
          }}
          restoreSourceDraft={sourceDraft ? restoreSourceDraft : undefined}
          updateLayer={(patch, key, sliding) => { if (layer) patchLayer(layer.id, patch, key, sliding); }}
          updateItem={(patch, key, sliding) => { if (item) patchItem(item.id, patch, key, sliding); }}
          updateVector={(patch, key) => { if (vector) patchVector(vector.id, patch, key); }} />
        <StudioActions offline={offline} canAttach={!!realtime.channel?.canAttach} submitting={realtime.submitting} onSubmit={submit}>
          {bridgeUrl && <div className="bridge-address">
            <span>{t('bridgeAddress')} {bridgeUrl}</span>
            <button className="action-btn" onClick={() => void run(async () => {
              await clipboard.copyText(bridgeUrl);
              return t('bridgeCopied');
            })}>{t('copyAddress')}</button>
          </div>}
          {issues && <div className="preview-tabs">
            <button aria-pressed={!showJson && !showComfy} onClick={() => setPreviewMode('markdown')}>{t('semanticMarkdown')}</button>
            <button aria-pressed={showJson} onClick={() => setPreviewMode('json')}>{jsonLabel}</button>
            {regionalMode && <button aria-pressed={showComfy} onClick={() => setPreviewMode('comfyui')}>{t('comfyUi')}</button>}
          </div>}
          {issues && <details className="validation"><summary>
            <span className="error-pill">{issues.filter(issue => issue.level === 'error').length} error</span>
            <span className="warning-pill">{issues.filter(issue => issue.level === 'warning').length} warning</span>
          </summary>
            {issues.length ? <ul>{issues.map((issue, index) => <li key={index} className={issue.level === 'error' ? 'error-text' : 'warning-text'}>{issue.message}</li>)}</ul> : <p>{t('layoutValid')}</p>}
          </details>}
          <pre className="preview" aria-label={showComfy ? t('jsonPreview', t('comfyUi')) : showJson ? t('jsonPreview', jsonLabel) : t('semanticPreview')}
            tabIndex={0}>{showComfy ? comfyWorkflow?.formattedJson || t('fixRegional') : showJson ? jsonPreview : markdown}</pre>
          <button className="primary-btn" onClick={() => void run(async () => { await clipboard.copySemanticMarkdown(markdown); return t('semanticCopied'); })}>{t('copyForAI')}</button>
          {compiled && <button className="action-btn" disabled={!compiled.valid} onClick={() => void run(async () => {
            await clipboard.copyMossJson(compiled.finalSingleLineJson);
            return t('mossCopied');
          })}>{t('copyMoss')}</button>}
          {regional && <button className="action-btn" disabled={!regional.valid} onClick={() => void run(async () => {
            await clipboard.copyText(regional.formattedJson);
            return t('regionalCopied');
          })}>{t('copyRegional')}</button>}
          {comfyWorkflow && <section className="comfy-export" aria-label={t('comfyUi')}>
            <label className="field"><span>{t('comfyUi')}</span>
              <select value={comfyAreaMode} onChange={event => updateRegionalOptions({ areaMode: event.currentTarget.value as ComfyAreaMode })}>
                <option value="pixel">{t('comfyPixel')}</option>
                <option value="percentage">{t('comfyPercentage')}</option>
              </select>
            </label>
            {regionalVectorCount > 0 && <label className="check">
              <input type="checkbox" checked={includeVectorsInRegional}
                onChange={event => updateRegionalOptions({ includeVectors: event.currentTarget.checked })} />
              {t('injectVectorCues', regionalVectorCount)}
            </label>}
            <button className="action-btn" disabled={!comfyWorkflow.valid} onClick={() => void run(async () => {
              await clipboard.copyText(comfyWorkflow.formattedJson);
              return t('comfyCopied');
            })}>{t('comfyCopy')}</button>
            <button className="action-btn" disabled={!comfyWorkflow.valid} onClick={() => void run(async () => {
              const blob = new Blob([comfyWorkflow.formattedJson], { type: 'application/json' });
              await (realtime.channel?.downloadFile ?? downloadFile)(blob, 'atelier-comfyui-regional.workflow.json');
              return t('comfyDownloaded');
            })}>{t('comfyDownload')}</button>
          </section>}
          <div className="export-pair">
            <button className="action-btn" onClick={() => void run(async () => { await clipboard.downloadSnapshot((await snapshot()).blob, realtime.channel?.downloadFile); return t('annotatedDownloaded'); })}>{t('exportAnnotated')}</button>
            <button className="action-btn" onClick={() => void run(() => clipboard.copySnapshot(snapshot().then(result => result.blob), realtime.channel?.downloadFile))}>{t('copyAnnotated')}</button>
          </div>
          <ControlMapExportPanel
            doc={doc}
            selectedBoxId={draft ? layer?.id : item?.id}
            settings={controlMapSettings}
            offline={offline}
            syncingMaps={syncingControlMaps}
            stale={realtime.controlMapsStale}
            hasSavedMaps={realtime.hasSavedControlMaps}
            onChange={patch => setControlMapSettings(previous => ({ ...previous, ...patch }))}
            onExportSketch={() => void run(async () => {
              const rendered = await renderCleanSketchMap(doc, {
                background: controlMapSettings.sketchBackground,
                includeFlow: !controlMapSettings.contoursOnly,
              });
              if (!rendered) return t('controlMapsSketchEmpty');
              await clipboard.downloadPng(rendered.blob, 'sketch-control.png', realtime.channel?.downloadFile);
              return t('sketchDownloaded');
            })}
            onCopySketch={() => void run(() => {
              const sketchOptions = {
                background: controlMapSettings.sketchBackground,
                includeFlow: !controlMapSettings.contoursOnly,
              };
              if (!hasCleanSketchContent(doc, sketchOptions)) return Promise.resolve(t('controlMapsSketchEmpty'));
              const blobPromise = renderCleanSketchMap(doc, sketchOptions).then(rendered => {
                if (!rendered) throw new Error(t('controlMapsSketchEmpty'));
                return rendered.blob;
              });
              return clipboard.copyPng(blobPromise, 'sketch-control.png',
                t('sketchCopied'), t('sketchClipboardUnavailable'), realtime.channel?.downloadFile);
            })}
            onExportMask={() => void run(async () => {
              const activeBoxId = draft ? layer?.id : item?.id;
              const rendered = await renderCleanMaskMap(doc, {
                scope: controlMapSettings.maskScope === 'selected' && activeBoxId ? 'selected' : 'all',
                selectedId: activeBoxId,
                invert: controlMapSettings.maskInvert,
                includeClosedContours: controlMapSettings.includeClosedContours,
                featherPx: controlMapSettings.maskFeatherPx,
              });
              if (!rendered) return t('controlMapsMaskEmpty');
              await clipboard.downloadPng(rendered.blob, 'inpaint-mask.png', realtime.channel?.downloadFile);
              return t('maskDownloaded');
            })}
            onCopyMask={() => void run(() => {
              const activeBoxId = draft ? layer?.id : item?.id;
              const maskOptions = {
                scope: (controlMapSettings.maskScope === 'selected' && activeBoxId ? 'selected' : 'all') as ControlMapSettings['maskScope'],
                selectedId: activeBoxId,
                invert: controlMapSettings.maskInvert,
                includeClosedContours: controlMapSettings.includeClosedContours,
                featherPx: controlMapSettings.maskFeatherPx,
              };
              if (!hasCleanMaskContent(doc, maskOptions)) return Promise.resolve(t('controlMapsMaskEmpty'));
              const blobPromise = renderCleanMaskMap(doc, maskOptions).then(rendered => {
                if (!rendered) throw new Error(t('controlMapsMaskEmpty'));
                return rendered.blob;
              });
              return clipboard.copyPng(blobPromise, 'inpaint-mask.png',
                t('maskCopied'), t('maskClipboardUnavailable'), realtime.channel?.downloadFile);
            })}
            onSyncControlMaps={() => {
              if (syncingControlMaps || offline) return;
              setSyncingControlMaps(true);
              const hadSavedMaps = realtime.hasSavedControlMaps;
              void run(async () => {
                try {
                  const receipt = await realtime.syncControlMaps(async latestDoc => {
                    const activeBoxId = latestDoc.mode === 'draft'
                      ? (selection?.kind === 'layer' && latestDoc.draftElements.some(entry => entry.id === selection.id) ? selection.id : undefined)
                      : (selection?.kind === 'item' && latestDoc.critique.items.some(entry => entry.id === selection.id) ? selection.id : undefined);
                    const sketchControlOptions = { includeFlow: !controlMapSettings.contoursOnly };
                    const maskControlOptions = {
                      scope: controlMapSettings.maskScope === 'selected' && activeBoxId ? 'selected' as const : 'all' as const,
                      selectedId: activeBoxId,
                      includeClosedContours: controlMapSettings.includeClosedContours,
                    };
                    const [sketchMap, maskMap] = await Promise.all([
                      renderCleanSketchMap(latestDoc, { ...sketchControlOptions, background: controlMapSettings.sketchBackground }),
                      renderCleanMaskMap(latestDoc, {
                        ...maskControlOptions, invert: controlMapSettings.maskInvert, featherPx: controlMapSettings.maskFeatherPx,
                      }),
                    ]);
                    return {
                      sketchControlPngBase64: sketchMap?.dataUrl.split(',', 2)[1] ?? '',
                      maskControlPngBase64: maskMap?.dataUrl.split(',', 2)[1] ?? '',
                      sketchControlOptions,
                      maskControlOptions,
                    };
                  });
                  const syncedNames = [receipt?.sketchControlPngSaved && 'sketch-control.png',
                    receipt?.maskControlPngSaved && 'inpaint-mask.png'].filter(Boolean).join(' + ');
                  return syncedNames ? t('controlMapsSynced', syncedNames)
                    : hadSavedMaps ? t('controlMapsCleared') : t('controlMapsNothingToSync');
                } finally {
                  setSyncingControlMaps(false);
                }
              });
            }} />
          {!!doc.references?.length && <button className="action-btn" onClick={() => void run(async () => {
            const sheet = await renderReferenceSheet(doc);
            if (sheet) {
              await clipboard.downloadReferenceSheet(sheet.blob, realtime.channel?.downloadFile);
              return t('sheetDownloaded');
            }
          })}>{t('downloadSheet')}</button>}
          <button className="action-btn" disabled={syncing} onClick={sync}>{syncing ? t('syncing') : t('syncDirectory')}</button>
          {directoryName && <button className="directory-button" disabled={syncing} onClick={() => void run(async () => {
            const name = await directory.selectDirectory();
            setDirectoryName(name);
            return t('directorySelected', name);
          })}>{t('changeDirectory')} {directoryName}</button>}
        </StudioActions>
      </aside>
    </main>

    <dialog ref={dialog} aria-labelledby="moss-dialog-title">
      <form onSubmit={importMoss}>
        <h2 id="moss-dialog-title">{t('importMossJson')}</h2>
        <p className="muted">{t('importMossHelp')}</p>
        <textarea aria-label={t('mossContents')} rows={10} autoFocus value={mossText} onChange={event => { setMossText(event.target.value); setMossError(''); }} />
        {mossError && <p className="error-text" role="alert">{mossError}</p>}
        <div className="dialog-actions">
          <button type="button" className="action-btn" onClick={() => dialog.current?.close()}>{t('cancel')}</button>
          <button type="submit" className="primary-btn" disabled={!mossText.trim()}>{t('importToCanvas')}</button>
        </div>
      </form>
    </dialog>
    {templateOpen && <TemplateModal occupied={templateWouldReplaceContent(doc)}
      onClose={() => setTemplateOpen(false)} onApply={applyTemplate} />}
    {localeModalOpen && <LocalePackModal onClose={() => setLocaleModalOpen(false)} notify={notify}
      onDownloadTemplate={() => void run(async () => {
        const template = exportLocalePackTemplate('en');
        const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' });
        await (realtime.channel?.downloadFile ?? downloadFile)(blob, 'atelier-board-locale-template.json');
        return t('localeTemplateDownloaded');
      })} />}
    {historyOpen && <PromptHistoryModal critique={doc.critique} copyPrompt={copyPrompt}
      onClose={() => setHistoryOpen(false)} onRestore={entry => {
        update(current => restorePromptBaseline(current, entry));
        setHistoryOpen(false);
        notify(t('promptRestored'));
      }} />}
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

