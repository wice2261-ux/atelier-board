import { useCallback, useEffect, useRef, useState } from 'react';
import { renderReferenceSheet } from '../canvas/snapshot';
import { referenceSheetInputs } from '../core/reference-sheet';
import { resolveBoardLocale, type AtelierBoardDocument, type BoardLocale } from '../core/schema';
import { translator } from '../i18n';
import { connectLiveBridge } from './live-bridge';
import { connectMcpApp } from './mcp-app';
import { SyncConflictError, UNCHANGED_IMAGE_REF, type KnownImageHashes, type RealtimeChannel, type RealtimeReceipt, type RealtimeState } from './port';

type Snapshot = () => Promise<{ dataUrl: string }>;
type ImageCache = KnownImageHashes & Pick<AtelierBoardDocument['critique'], 'imageDataUrl' | 'targetImageDataUrl'> & {
  references?: ReadonlyMap<string, string>;
};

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
  replace: (doc: AtelierBoardDocument, meta: { overwroteLocalEdits: boolean }) => void,
  snapshot: (doc: AtelierBoardDocument) => ReturnType<Snapshot>,
) {
  const [channel, setChannel] = useState<RealtimeChannel>();
  const [status, setStatus] = useState<'remoteReadFailed' | 'autoSyncing' | 'autoSyncFailed' | Date>();
  const [submitting, setSubmitting] = useState(false);
  const [bridgeUrl, setBridgeUrl] = useState<string>();
  const revision = useRef(-1);
  const remoteLocale = useRef<BoardLocale>('zh');
  const syncedImage = useRef<string | undefined>(undefined);
  const syncedTargetImage = useRef<string | undefined>(undefined);
  const syncedReferences = useRef(new Map<string, string>());
  const imageHashes = useRef<KnownImageHashes>({});
  const referenceSheetStale = useRef(false);
  const referenceSheet = useRef<{ document: AtelierBoardDocument; base64: string } | undefined>(undefined);
  const remoteGeneration = useRef(0);
  const accepted = useRef<AtelierBoardDocument | undefined>(undefined);
  const current = useRef(doc);
  current.current = doc;
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const enqueue = useCallback(<T,>(job: () => Promise<T>) => {
    const next = queue.current.then(job);
    queue.current = next.catch(() => {});
    return next;
  }, []);

  const markSynced = useCallback((receipt: RealtimeReceipt, document: AtelierBoardDocument) => {
    revision.current = receipt.revision;
    remoteLocale.current = resolveBoardLocale(document.locale);
    referenceSheetStale.current = receipt.referenceSheetStale ?? false;
    accepted.current = document;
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
  }, []);

  const acceptRemote = useCallback((state: RealtimeState, afterConflict = false) => {
    if (!afterConflict && state.revision < revision.current) return;
    setBridgeUrl(state.bridgeUrl);
    if (!state.document || (!afterConflict && state.revision === revision.current)) {
      referenceSheetStale.current = state.referenceSheetStale ?? false;
      return;
    }
    const incoming = restoreRemoteImages(state.document, state, {
      ...imageHashes.current, imageDataUrl: syncedImage.current, targetImageDataUrl: syncedTargetImage.current,
      references: syncedReferences.current,
    });
    const incomingLocale = resolveBoardLocale(incoming.locale);
    const selectedLocale = current.current.locale;
    // After initial hydration, another view's language does not trigger a reciprocal write.
    const document = revision.current >= 0 && selectedLocale && incoming.locale !== selectedLocale
      ? { ...incoming, locale: selectedLocale } : incoming;
    const overwroteLocalEdits = Boolean(accepted.current && current.current !== accepted.current);
    remoteGeneration.current++;
    current.current = document;
    markSynced(state, document);
    remoteLocale.current = incomingLocale;
    imageHashes.current = {
      knownImageHash: document.critique.imageDataUrl ? state.imageHash : undefined,
      knownTargetImageHash: document.critique.targetImageDataUrl ? state.targetImageHash : undefined,
      knownReferenceHashes: document.references?.length ? state.referenceHashes : undefined,
    };
    replace(document, { overwroteLocalEdits });
  }, [markSynced, replace]);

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
      if (window.parent !== window) connectors.push(() => connectMcpApp(getLocale));
      if (location.protocol === 'http:' || location.protocol === 'https:') connectors.push(() => connectLiveBridge(getLocale));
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
        const localeChanged = resolveBoardLocale(doc.locale) !== remoteLocale.current;
        if (doc === accepted.current && (localeChanged || !(doc.references?.length && referenceSheetStale.current))) return;
        setStatus('autoSyncing');
        try {
          const previous = accepted.current;
          const { critique } = doc;
          const needsSnapshot = localeChanged || previous?.mode !== doc.mode || previous.canvas !== doc.canvas
            || previous.draftElements !== doc.draftElements || previous.vectors !== doc.vectors
            || previous.references !== doc.references
            || previous.critique.imageDataUrl !== critique.imageDataUrl
            || (doc.mode === 'draft' ? previous.outputIntent !== doc.outputIntent
              : previous.critique.targetImageDataUrl !== critique.targetImageDataUrl || previous.critique.items !== critique.items);
          const needsSheet = localeChanged || referenceSheetStale.current || referenceSheetChanged(previous, doc);
          const [annotated, referenceSheetPngBase64] = await Promise.all([
            needsSnapshot ? snapshot(doc) : undefined,
            needsSheet ? sheetBase64(doc) : undefined,
          ]);
          if (cancelled || doc !== current.current) return;
          const receipt = await channel.pushState(toWireDocument(doc), {
            baseRevision: revision.current < 0 ? undefined : revision.current,
            annotatedPngBase64: annotated?.dataUrl.split(',', 2)[1],
            referenceSheetPngBase64,
          });
          markSynced(receipt, doc);
        } catch (error) {
          if (error instanceof SyncConflictError) {
            try { acceptRemote(await channel.pullState(), true); return; } catch { /* 保留当前草稿供用户重试。 */ }
          }
          setStatus('autoSyncFailed');
        }
      });
    }, 400);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [channel, doc, submitting, enqueue, acceptRemote, markSynced, snapshot, sheetBase64, toWireDocument]);

  async function submit(snapshot: Snapshot, attach: boolean) {
    if (!channel) return;
    const generation = remoteGeneration.current;
    setSubmitting(true);
    try {
      return await enqueue(async () => {
        const locale = resolveBoardLocale(doc.locale);
        if (generation !== remoteGeneration.current) throw new SyncConflictError(locale);
        const needsSheet = locale !== remoteLocale.current || referenceSheetStale.current || referenceSheetChanged(accepted.current, doc);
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

  const locale = resolveBoardLocale(doc.locale);
  const t = translator(locale);
  const statusText = status instanceof Date
    ? t('liveSynced', status.toLocaleTimeString(locale === 'en' ? 'en-US' : 'zh-CN', { hour12: false }))
    : status ? t(status) : '';
  return { channel, status: statusText, submitting, submit, bridgeUrl };
}
