import { parseSourceMossDraft } from '../core/comfy-metadata';
import { historyEntryToSourceContext, isSamePromptSnapshot } from '../core/prompt-history';
import { extractLayoutSnapshot, hasLayoutChanged, type AtelierBoardDocument, type CritiqueSourceContext, type CritiqueSourceOrigin, type PromptHistoryEntry } from '../core/schema';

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
    ...doc, critique: { ...critique, sourceContext: { ...source, basedOnOlderLayout: undefined } },
  } : doc;
}

function applyPromptLayout(doc: AtelierBoardDocument, { critique, ...layout }: PromptLayoutSnapshot): AtelierBoardDocument {
  return { ...doc, ...layout, critique: { ...doc.critique, ...critique } };
}

export function findPromptRevertLayout(
  doc: AtelierBoardDocument, past: AtelierBoardDocument[], matched?: PromptMatchedLayout,
): PromptLayoutSnapshot | undefined {
  const source = doc.critique.sourceContext;
  if (!source?.basedOnOlderLayout) return;
  if (matched?.source === source) {
    return hasLayoutChanged(doc, applyPromptLayout(doc, matched.layout)) ? matched.layout : undefined;
  }
  const previous = [...past].reverse().find(entry => hasLayoutChanged(doc, entry));
  return previous && extractLayoutSnapshot(previous);
}

export function revertPromptLayout(doc: AtelierBoardDocument, snapshot: PromptLayoutSnapshot): AtelierBoardDocument {
  return clearStalePrompt(applyPromptLayout(doc, snapshot));
}
