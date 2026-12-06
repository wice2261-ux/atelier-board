import { parseSourceMossDraft } from '../core/comfy-metadata';
import { historyEntryToSourceContext, isSamePromptSnapshot } from '../core/prompt-history';
import { buildLayoutSnapshotPreview, extractLayoutSnapshot, hasLayoutChanged, matchesLayoutSnapshotPreview, scaleCritiqueSuggestions,
  type AtelierBoardDocument, type CritiqueSourceContext, type CritiqueSourceOrigin, type LayoutSnapshotPreview, type PromptHistoryEntry } from '../core/schema';

export const promptSourceMessage = {
  'comfyui-png': 'comfySource',
  'a1111-png': 'a1111Source',
  'novelai-png': 'novelAiSource',
  'image-exif': 'exifSource',
  'atelier-ai': 'aiSource',
  manual: 'manualSource',
  missing: 'noSource',
} as const satisfies Record<CritiqueSourceOrigin | 'missing', string>;

export function restorePromptBaseline(doc: AtelierBoardDocument, entry: PromptHistoryEntry): AtelierBoardDocument {
  const sourceContext = historyEntryToSourceContext(entry);
  if (parseSourceMossDraft(sourceContext, doc.canvas)) sourceContext.hasMossLayout = true;
  const { critique } = doc;
  const strategy = sourceContext.positivePrompt.trim() && !critique.sourceContext?.positivePrompt.trim()
    && critique.strategy !== 'iterative-restore' ? undefined : critique.strategy;
  return { ...doc, critique: { ...critique, sourceContext, strategy } };
}

export type PromptLayoutSnapshot = ReturnType<typeof extractLayoutSnapshot>;
export type PromptMatchedLayout = { source: CritiqueSourceContext; layout: PromptLayoutSnapshot };

export function samePromptSource(left: CritiqueSourceContext | undefined, right: CritiqueSourceContext): boolean {
  return !!left && left.source === right.source && isSamePromptSnapshot(left, right);
}

export function rememberPromptLayout(
  doc: AtelierBoardDocument, previous?: PromptMatchedLayout, layout?: PromptLayoutSnapshot,
): PromptMatchedLayout | undefined {
  const source = doc.critique.sourceContext;
  if (!source) return;
  if (layout) return { source, layout };
  if (previous && (source === previous.source || samePromptSource(previous.source, source))) {
    return source === previous.source ? previous : { source, layout: previous.layout };
  }
  if (!source.basedOnOlderLayout) return { source, layout: extractLayoutSnapshot(doc) };
}

export function clearStalePrompt(doc: AtelierBoardDocument): AtelierBoardDocument {
  const { critique } = doc;
  const source = critique.sourceContext;
  return source?.basedOnOlderLayout ? {
    ...doc, critique: { ...critique, sourceContext: {
      ...source, basedOnOlderLayout: undefined, basedOnLayoutRevision: undefined, basedOnLayout: undefined,
    } },
  } : doc;
}

function applyMatchedLayout(doc: AtelierBoardDocument, { critique, ...layout }: PromptLayoutSnapshot): AtelierBoardDocument {
  const suggestions = scaleCritiqueSuggestions(doc.critique.suggestions, doc.canvas, layout.canvas);
  return { ...doc, ...layout, critique: {
    ...doc.critique, ...critique, suggestions, suggestionsMeta: suggestions?.length ? doc.critique.suggestionsMeta : undefined,
  } };
}

export function findLayoutRevert(
  doc: AtelierBoardDocument, past: AtelierBoardDocument[], older?: LayoutSnapshotPreview, matched?: PromptLayoutSnapshot,
): PromptLayoutSnapshot | undefined {
  if (matched) {
    const candidate = applyMatchedLayout(doc, matched);
    if (!older || matchesLayoutSnapshotPreview(candidate, older)) {
      return hasLayoutChanged(doc, candidate) ? matched : undefined;
    }
  }
  if (!older) return;
  // 轻快照只用于匹配会话中的完整布局，无法单独恢复完整项目。
  const previous = [...past].reverse().find(entry => matchesLayoutSnapshotPreview(entry, older) && hasLayoutChanged(doc, entry));
  return previous && extractLayoutSnapshot(previous);
}

export function findPromptRevertLayout(
  doc: AtelierBoardDocument, past: AtelierBoardDocument[], matched?: PromptMatchedLayout,
): PromptLayoutSnapshot | undefined {
  const source = doc.critique.sourceContext;
  if (!source?.basedOnOlderLayout) return;
  const matchedLayout = matched?.source === source ? matched.layout : undefined;
  if (source.basedOnLayout || matchedLayout) {
    return findLayoutRevert(doc, past, source.basedOnLayout, matchedLayout);
  }
  const previous = [...past].reverse().find(entry => hasLayoutChanged(doc, entry));
  return previous && extractLayoutSnapshot(previous);
}

export function revertPromptLayout(doc: AtelierBoardDocument, snapshot: PromptLayoutSnapshot): AtelierBoardDocument {
  return clearStalePrompt(applyMatchedLayout(doc, snapshot));
}

export function previewMatchedLayout(doc: AtelierBoardDocument, layout: PromptLayoutSnapshot, revision?: number): LayoutSnapshotPreview {
  return buildLayoutSnapshotPreview(applyMatchedLayout(doc, layout), revision);
}

export function clearStaleSuggestions(doc: AtelierBoardDocument): AtelierBoardDocument {
  return doc.critique.suggestionsMeta
    ? { ...doc, critique: { ...doc.critique, suggestionsMeta: undefined } } : doc;
}

export function revertSuggestionsLayout(doc: AtelierBoardDocument, snapshot: PromptLayoutSnapshot): AtelierBoardDocument {
  return clearStaleSuggestions(applyMatchedLayout(doc, snapshot));
}
