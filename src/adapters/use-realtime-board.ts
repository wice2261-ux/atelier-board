import { getLocalePack } from '../i18n/registry';
import { useCallback, useEffect, useRef, useState } from 'react';
import { renderReferenceSheet } from '../canvas/snapshot';
import { referenceSheetInputs } from '../core/reference-sheet';
import {
  createInitialDocument, hasLayoutChanged, mergeRemotePromptIntoLocalLayout, resolveBoardLocale,
  type AtelierBoardDocument, type BoardLocale,
} from '../core/schema';
import { translator } from '../i18n';
import { connectLiveBridge } from './live-bridge';
import { connectMcpApp } from './mcp-app';
import { SyncConflictError, SyncPayloadTooLargeError, UNCHANGED_IMAGE_REF, type KnownImageHashes, type RealtimeChannel, type RealtimeReceipt, type RealtimeState, type SyncOptions } from './port';

export interface ControlMapSyncPayload {
  // 空字符串清除文件，省略字段则保留文件。
  sketchControlPngBase64?: string;
  maskControlPngBase64?: string;
  sketchControlOptions?: SyncOptions['sketchControlOptions'];
  maskControlOptions?: SyncOptions['maskControlOptions'];
}

type Snapshot = () => Promise<{ dataUrl: string }>;
type ImageCache = KnownImageHashes & Pick<AtelierBoardDocument['critique'], 'imageDataUrl' | 'targetImageDataUrl'> & {
  references?: ReadonlyMap<string, string>;
};

export type RemotePromptMerge = {
  remote: AtelierBoardDocument;
  base: AtelierBoardDocument;
  baseLayoutRevision?: number;
};

export type RemoteReplaceMeta = {
  overwroteLocalEdits: boolean;
  mergedPrompt?: true;
  promptMerge?: RemotePromptMerge;
  promptMatchedDocument?: AtelierBoardDocument;
};

function canonical(value: unknown) {
  return JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left.localeCompare(right))) : entry);
}

function isEmptyInitialState({ revision, document }: RealtimeState) {
  if (revision !== 0) return false;
  if (!document) return true;
  const defaults = createInitialDocument();
  const { locale: _locale, ...content } = document;
  return canonical(content) === canonical(defaults);
}

function isSameOriginFrame() {
  try {
    return window.parent !== window && window.parent.location.origin === location.origin;
  } catch {
    return false;
  }
}

function referenceSheetChanged(previous: AtelierBoardDocument | undefined, next: AtelierBoardDocument) {
  if (previous === next) return false;
  if (!previous || previous.references !== next.references
    || resolveBoardLocale(previous.locale) !== resolveBoardLocale(next.locale)) return true;
  if (previous.draftElements === next.draftElements && previous.critique.items === next.critique.items) return false;
  const before = referenceSheetInputs(previous);
  const after = referenceSheetInputs(next);
  return JSON.stringify(before.clips) !== JSON.stringify(after.clips)
    || JSON.stringify(before.critiqueAssetIds) !== JSON.stringify(after.critiqueAssetIds);
}

export function restoreRemoteImages(
  document: AtelierBoardDocument,
  { imageHash, targetImageHash, referenceHashes }: Pick<RealtimeState, 'imageHash' | 'targetImageHash' | 'referenceHashes'>,
  cache: ImageCache,
) {
  const { critique } = document;
  const restoreCritique = critique.imageDataUrl === UNCHANGED_IMAGE_REF || critique.targetImageDataUrl === UNCHANGED_IMAGE_REF;
  const restoreReferences = document.references?.some(asset => asset.imageDataUrl === UNCHANGED_IMAGE_REF);
  if (!restoreCritique && !restoreReferences) return document;

  function restore(value: string | undefined, cached: string | undefined, receivedHash?: string, knownHash?: string) {
    if (value !== UNCHANGED_IMAGE_REF) return value;
    if (!cached || !receivedHash || receivedHash !== knownHash) throw new Error(translator(resolveBoardLocale(document.locale))('remoteImageMismatch'));
    return cached;
  }

  return {
    ...document,
    critique: restoreCritique ? {
      ...critique,
      imageDataUrl: restore(critique.imageDataUrl, cache.imageDataUrl, imageHash, cache.knownImageHash),
      targetImageDataUrl: restore(critique.targetImageDataUrl, cache.targetImageDataUrl, targetImageHash, cache.knownTargetImageHash),
    } : critique,
    references: restoreReferences ? document.references?.map(asset => asset.imageDataUrl !== UNCHANGED_IMAGE_REF ? asset : {
      ...asset,
      imageDataUrl: restore(asset.imageDataUrl, cache.references?.get(asset.id),
        referenceHashes?.[asset.id], cache.knownReferenceHashes?.[asset.id])!,
    }) : document.references,
  };
}

export function useRealtimeBoard(
  doc: AtelierBoardDocument,
  replace: (doc: AtelierBoardDocument, meta: RemoteReplaceMeta) => void,
  snapshot: (doc: AtelierBoardDocument) => ReturnType<Snapshot>,
) {
  const [channel, setChannel] = useState<RealtimeChannel>();
  const [status, setStatus] = useState<'remoteReadFailed' | 'autoSyncing' | 'autoSyncFailed' | 'syncPayloadTooLarge' | Date>();
  const [submitting, setSubmitting] = useState(false);
  const [bridgeUrl, setBridgeUrl] = useState<string>();
  const [layoutRevision, setLayoutRevision] = useState<number>();
  const [controlMapsStale, setControlMapsStale] = useState(false);
  const [hasSavedControlMaps, setHasSavedControlMaps] = useState(false);
  const revision = useRef(-1);
  const layoutRevisionRef = useRef<number | undefined>(undefined);
  const remoteLocale = useRef<BoardLocale | undefined>(undefined);
  const syncedImage = useRef<string | undefined>(undefined);
  const syncedTargetImage = useRef<string | undefined>(undefined);
  const syncedReferences = useRef(new Map<string, string>());
  const imageHashes = useRef<KnownImageHashes>({});
  const annotatedPngStale = useRef(false);
  const [snapshotRefresh, setSnapshotRefresh] = useState(0);
  const referenceSheetStale = useRef(false);
  const referenceSheet = useRef<{ document: AtelierBoardDocument; base64: string } | undefined>(undefined);
  const remoteGeneration = useRef(0);
  const accepted = useRef<AtelierBoardDocument | undefined>(undefined);
  const initialDocRef = useRef(doc);
  const current = useRef(doc);
  current.current = doc;
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const enqueue = useCallback(<T,>(job: () => Promise<T>) => {
    const next = queue.current.then(job);
    queue.current = next.catch(() => {});
    return next;
  }, []);

  const updateAnnotatedPngStale = useCallback((stale = false) => {
    if (stale && !annotatedPngStale.current) setSnapshotRefresh(count => count + 1);
    annotatedPngStale.current = stale;
  }, []);

  const updateLayoutRevision = useCallback((next: number | undefined) => {
    layoutRevisionRef.current = next;
    setLayoutRevision(next);
  }, []);

  const updateArtifactStatus = useCallback((receipt: RealtimeReceipt) => {
    updateAnnotatedPngStale(receipt.annotatedPngStale);
    referenceSheetStale.current = receipt.referenceSheetStale ?? false;
    setControlMapsStale(Boolean(receipt.sketchControlPngStale || receipt.maskControlPngStale));
    setHasSavedControlMaps(Boolean(receipt.sketchControlPngSaved || receipt.maskControlPngSaved));
  }, [updateAnnotatedPngStale]);

  const markSynced = useCallback((receipt: RealtimeReceipt, document: AtelierBoardDocument) => {
    revision.current = receipt.revision;
    remoteLocale.current = document.locale;
    updateArtifactStatus(receipt);
    accepted.current = document;
    updateLayoutRevision(receipt.layoutRevision);
    if (document.critique.imageDataUrl !== syncedImage.current) imageHashes.current.knownImageHash = undefined;
    if (document.critique.targetImageDataUrl !== syncedTargetImage.current) imageHashes.current.knownTargetImageHash = undefined;
    syncedImage.current = document.critique.imageDataUrl;
    syncedTargetImage.current = document.critique.targetImageDataUrl;
    const nextReferences = new Map((document.references ?? []).map(asset => [asset.id, asset.imageDataUrl]));
    if (imageHashes.current.knownReferenceHashes) {
      imageHashes.current.knownReferenceHashes = Object.fromEntries(Object.entries(imageHashes.current.knownReferenceHashes)
        .filter(([id]) => nextReferences.has(id) && nextReferences.get(id) === syncedReferences.current.get(id)));
    }
    syncedReferences.current = nextReferences;
    if (!nextReferences.size) referenceSheet.current = undefined;
    setStatus(new Date());
  }, [updateArtifactStatus, updateLayoutRevision]);

  const acceptRemote = useCallback((state: RealtimeState, afterConflict = false) => {
    if (!afterConflict && state.revision < revision.current) return;
    setBridgeUrl(state.bridgeUrl);
    const firstConnection = revision.current < 0;
    const overwroteLocalEdits = current.current !== (accepted.current ?? initialDocRef.current);
    if (firstConnection && overwroteLocalEdits && isEmptyInitialState(state)) {
      revision.current = state.revision;
      updateLayoutRevision(state.layoutRevision);
      accepted.current = state.document;
      remoteLocale.current = state.document?.locale;
      updateArtifactStatus(state);
      return;
    }
    if (!state.document || (!afterConflict && state.revision === revision.current)) {
      if (state.revision === revision.current && state.layoutRevision !== undefined) updateLayoutRevision(state.layoutRevision);
      updateArtifactStatus(state);
      return;
    }
    const incoming = restoreRemoteImages(state.document, state, {
      ...imageHashes.current, imageDataUrl: syncedImage.current, targetImageDataUrl: syncedTargetImage.current,
      references: syncedReferences.current,
    });
    const previous = accepted.current;
    const incomingImageHashes = {
      knownImageHash: incoming.critique.imageDataUrl ? state.imageHash : undefined,
      knownTargetImageHash: incoming.critique.targetImageDataUrl ? state.targetImageHash : undefined,
      knownReferenceHashes: incoming.references?.length ? state.referenceHashes : undefined,
    };
    if (!firstConnection && previous !== undefined && canonical(previous) === canonical(incoming)) {
      revision.current = state.revision;
      updateLayoutRevision(state.layoutRevision);
      updateArtifactStatus(state);
      imageHashes.current = incomingImageHashes;
      return;
    }
    const baseLayoutRevision = layoutRevisionRef.current;
    const source = incoming.critique.sourceContext;
    const promptChanged = previous && (
      canonical(previous.critique.sourceContext) !== canonical(source)
      || canonical(previous.critique.history) !== canonical(incoming.critique.history)
    );
    const suggestionsChanged = previous && canonical(previous.critique.suggestions) !== canonical(incoming.critique.suggestions);
    const suggestionsMetaChanged = previous && canonical(previous.critique.suggestionsMeta) !== canonical(incoming.critique.suggestionsMeta);
    // 建议单独推回时服务端可能自动打开评审，本地仍需保留尚未同步的构图。
    const suggestionModeSwitch = suggestionsChanged && previous?.mode === 'draft' && incoming.mode === 'critique';
    const comparable = suggestionModeSwitch ? { ...incoming, mode: 'draft' as const } : incoming;
    const promptMerge: RemotePromptMerge | undefined = !firstConnection && previous !== undefined
      && (promptChanged || suggestionsChanged || suggestionsMetaChanged || previous.critique.round !== incoming.critique.round)
      && !hasLayoutChanged(previous, comparable) && hasLayoutChanged(previous, current.current)
      ? { remote: incoming, base: previous, baseLayoutRevision } : undefined;
    const selectedLocale = current.current.locale;
    const localized = !firstConnection && selectedLocale && incoming.locale !== selectedLocale
      ? { ...incoming, locale: selectedLocale } : incoming;
    // 并入回写时，以远端文档为同步基线，让防抖任务继续保存本地布局。
    const document = promptMerge
      ? mergeRemotePromptIntoLocalLayout(current.current, incoming, promptMerge.base, baseLayoutRevision) : localized;
    remoteGeneration.current++;
    current.current = document;
    markSynced(state, promptMerge ? incoming : document);
    remoteLocale.current = incoming.locale;
    imageHashes.current = incomingImageHashes;
    replace(document, promptMerge
      ? { overwroteLocalEdits: false, mergedPrompt: true, promptMerge,
        ...(promptChanged && source && !source.basedOnOlderLayout && { promptMatchedDocument: incoming }) }
      : { overwroteLocalEdits });
  }, [markSynced, replace, updateArtifactStatus, updateLayoutRevision]);

  const toWireDocument = useCallback((document: AtelierBoardDocument): AtelierBoardDocument => {
    if (revision.current < 0) return document;
    const { critique } = document;
    const { imageDataUrl, targetImageDataUrl } = critique;
    return {
      ...document,
      critique: {
        ...critique,
        imageDataUrl: imageDataUrl && imageDataUrl === syncedImage.current ? UNCHANGED_IMAGE_REF : imageDataUrl,
        targetImageDataUrl: targetImageDataUrl && targetImageDataUrl === syncedTargetImage.current ? UNCHANGED_IMAGE_REF : targetImageDataUrl,
      },
      references: document.references?.map(asset => asset.imageDataUrl === syncedReferences.current.get(asset.id)
        ? { ...asset, imageDataUrl: UNCHANGED_IMAGE_REF } : asset),
    };
  }, []);

  const sheetBase64 = useCallback(async (document: AtelierBoardDocument) => {
    if (!document.references?.length) return undefined;
    const cached = referenceSheet.current;
    if (cached && !referenceSheetChanged(cached.document, document)) return cached.base64;
    const result = await renderReferenceSheet(document);
    const base64 = result?.dataUrl.split(',', 2)[1];
    if (base64 !== undefined) referenceSheet.current = { document, base64 };
    return base64;
  }, []);

  useEffect(() => {
    let cancelled = false;
    let connected: RealtimeChannel | undefined;
    let unsubscribe: (() => void) | undefined;
    let pulling = false;
    let needsPull = false;

    void Promise.resolve().then(async () => {
      const getLocale = () => resolveBoardLocale(current.current.locale);
      const connectors = [];
      const connectBridge = () => connectLiveBridge(getLocale);
      const sameOriginFrame = isSameOriginFrame();
      const http = location.protocol === 'http:' || location.protocol === 'https:';
      if (http && sameOriginFrame) connectors.push(connectBridge);
      if (window.parent !== window) connectors.push(() => connectMcpApp(getLocale));
      if (http && !sameOriginFrame) connectors.push(connectBridge);
      for (const connect of connectors) {
        if (cancelled) break;
        try {
          connected = await connect();
          if (!connected) continue;
          if (cancelled) break;
          const active = connected;
          const initial = await active.pullState();
          if (cancelled) break;
          acceptRemote(initial);
          unsubscribe = active.subscribeRemote(nextRevision => {
            if (cancelled || (nextRevision !== undefined && nextRevision <= revision.current)) return;
            needsPull = true;
            if (pulling) return;
            pulling = true;
            void enqueue(async () => {
              try {
                while (needsPull && !cancelled) {
                  needsPull = false;
                  const state = await active.pullState(revision.current, imageHashes.current);
                  if (!cancelled) acceptRemote(state);
                }
              } catch {
                if (!cancelled) setStatus('remoteReadFailed');
              } finally {
                pulling = false;
              }
            });
          });
          setChannel(active);
          return;
        } catch {
          connected?.close();
          connected = undefined;
        }
      }
      connected?.close();
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
      connected?.close();
    };
  }, [acceptRemote, enqueue]);

  useEffect(() => {
    if (!channel || submitting) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void enqueue(async () => {
        if (cancelled || doc !== current.current) return;
        const localeChanged = resolveBoardLocale(doc.locale) !== resolveBoardLocale(remoteLocale.current);
        const repairOnly = doc === accepted.current;
        if (repairOnly && !annotatedPngStale.current && (localeChanged || !(doc.references?.length && referenceSheetStale.current))) return;
        setStatus('autoSyncing');
        try {
          const previous = accepted.current;
          const { critique } = doc;
          const needsSnapshot = annotatedPngStale.current || localeChanged || !previous || previous.mode !== doc.mode || previous.canvas !== doc.canvas
            || previous.draftElements !== doc.draftElements || previous.vectors !== doc.vectors
            || previous.camera !== doc.camera || previous.sketches !== doc.sketches || previous.palette !== doc.palette
            || previous.references !== doc.references
            || previous.critique.imageDataUrl !== critique.imageDataUrl
            || (doc.mode === 'draft' ? previous.outputIntent !== doc.outputIntent
              : previous.critique.targetImageDataUrl !== critique.targetImageDataUrl || previous.critique.items !== critique.items);
          const wireSource = repairOnly && localeChanged ? { ...doc, locale: remoteLocale.current } : doc;
          const needsSheet = (!repairOnly && localeChanged) || referenceSheetStale.current || referenceSheetChanged(previous, doc);
          const [annotated, referenceSheetPngBase64] = await Promise.all([
            needsSnapshot ? snapshot(wireSource) : undefined,
            needsSheet ? sheetBase64(wireSource) : undefined,
          ]);
          if (cancelled || doc !== current.current) return;
          const receipt = await channel.pushState(toWireDocument(wireSource), {
            baseRevision: revision.current < 0 ? undefined : revision.current,
            annotatedPngBase64: annotated?.dataUrl.split(',', 2)[1],
            referenceSheetPngBase64,
          });
          markSynced(receipt, doc);
          remoteLocale.current = wireSource.locale;
        } catch (error) {
          if (error instanceof SyncConflictError) {
            try { acceptRemote(await channel.pullState(), true); return; } catch { /* 保留当前草稿供用户重试。 */ }
          }
          setStatus(error instanceof SyncPayloadTooLargeError ? 'syncPayloadTooLarge' : 'autoSyncFailed');
        }
      });
    }, 400);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [channel, doc, submitting, snapshotRefresh, enqueue, acceptRemote, markSynced, snapshot, sheetBase64, toWireDocument]);

  async function submit(snapshot: Snapshot, attach: boolean) {
    if (!channel) return;
    const generation = remoteGeneration.current;
    setSubmitting(true);
    try {
      return await enqueue(async () => {
        const locale = resolveBoardLocale(doc.locale);
        if (generation !== remoteGeneration.current) throw new SyncConflictError(locale);
        const needsSheet = locale !== resolveBoardLocale(remoteLocale.current) || referenceSheetStale.current || referenceSheetChanged(accepted.current, doc);
        const [{ dataUrl }, referenceSheetPngBase64] = await Promise.all([
          snapshot(), (needsSheet || channel.mode === 'mcp-app') ? sheetBase64(doc) : undefined,
        ]);
        try {
          const receipt = await channel.submitToStudio({ document: doc, wireDocument: toWireDocument(doc), referenceSheetPngBase64 }, {
            annotatedPngBase64: dataUrl.split(',', 2)[1],
            referenceSheetPngBase64: needsSheet ? referenceSheetPngBase64 : undefined,
            baseRevision: revision.current < 0 ? undefined : revision.current,
            attach,
          });
          markSynced(receipt, doc);
          return receipt;
        } catch (error) {
          if (error instanceof SyncConflictError) await channel.pullState().then(state => acceptRemote(state, true)).catch(() => {});
          throw error;
        }
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function syncControlMaps(renderMaps: (latestDoc: AtelierBoardDocument) => Promise<ControlMapSyncPayload>) {
    if (!channel) return;
    const generation = remoteGeneration.current;
    return await enqueue(async () => {
      const conflict = () => new SyncConflictError(resolveBoardLocale(current.current.locale));
      if (generation !== remoteGeneration.current) throw conflict();
      for (let attempt = 0; attempt < 2; attempt++) {
        const latestDoc = current.current;
        const maps = await renderMaps(latestDoc);
        if (generation !== remoteGeneration.current) throw conflict();
        if (current.current !== latestDoc) continue;
        try {
          const receipt = await channel.pushState(toWireDocument(latestDoc), {
            baseRevision: revision.current < 0 ? undefined : revision.current,
            ...maps,
          });
          markSynced(receipt, latestDoc);
          return receipt;
        } catch (error) {
          if (error instanceof SyncConflictError) await channel.pullState().then(state => acceptRemote(state, true)).catch(() => {});
          throw error;
        }
      }
      throw conflict();
    });
  }

  const locale = resolveBoardLocale(doc.locale);
  const t = translator(locale);
  const statusText = status instanceof Date
    ? t('liveSynced', formatSyncTime(status, locale))
    : status ? t(status) : '';
  // 本地几何尚未确认时，最新服务端版本号只代表已同步的画布。
  const currentLayoutRevision = layoutRevision !== undefined && accepted.current && !hasLayoutChanged(accepted.current, doc)
    ? layoutRevision : undefined;
  return { channel, status: statusText, submitting, submit, syncControlMaps, controlMapsStale, hasSavedControlMaps, bridgeUrl, layoutRevision, currentLayoutRevision };
}

function formatSyncTime(status: Date, locale: string) {
  try {
    return status.toLocaleTimeString(getLocalePack(locale)?.htmlLang ?? locale, { hour12: false });
  } catch {
    // 自定义语言包的 HTML 语言标记可能不被当前运行环境支持。
    return status.toLocaleTimeString(undefined, { hour12: false });
  }
}
