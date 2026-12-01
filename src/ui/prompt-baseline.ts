import { parseSourceMossDraft } from '../core/comfy-metadata';
import { historyEntryToSourceContext } from '../core/prompt-history';
import type { AtelierBoardDocument, CritiqueSourceOrigin, PromptHistoryEntry } from '../core/schema';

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
