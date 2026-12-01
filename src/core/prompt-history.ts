import { countPromptCharacters, createId, MAX_PROMPT_HISTORY, MAX_PROMPT_HISTORY_CHARS, MAX_PROMPT_LENGTH, MAX_PROMPT_LORAS, type CritiqueSourceContext, type CritiqueSourceLora, type PromptHistoryEntry } from './schema';

const SNAPSHOT_KEYS = [
  'positivePrompt', 'negativePrompt', 'model', 'sampler', 'scheduler', 'steps', 'cfg', 'guidance', 'seed', 'shift',
  'width', 'height',
] as const;
type PromptSnapshot = Pick<PromptHistoryEntry, typeof SNAPSHOT_KEYS[number] | 'loras' | 'imageName'>;

function copySourceContext({
  source, positivePrompt, negativePrompt, model, loras, sampler, scheduler, steps, cfg, guidance, seed, shift, width, height,
}: CritiqueSourceContext): CritiqueSourceContext {
  return {
    source, positivePrompt, negativePrompt, model, sampler, scheduler, steps, cfg, guidance, seed, shift, width, height,
    loras: loras?.map(({ name, strengthModel, strengthClip }) => ({ name, strengthModel, strengthClip })),
  };
}

export function createPromptHistoryEntry(
  context: CritiqueSourceContext,
  { round, createdAt = new Date().toISOString(), imageName, note, id = createId('prompt') }:
    { round: number; createdAt?: string; imageName?: string; note?: string; id?: string },
): PromptHistoryEntry {
  return { ...copySourceContext(context), id, round, createdAt, imageName, note };
}

export function areSamePromptLoras(before?: CritiqueSourceLora[], after?: CritiqueSourceLora[]): boolean {
  const left = before ?? [];
  const right = after ?? [];
  return left.length === right.length && left.every((lora, index) => {
    const other = right[index];
    return lora.name === other.name && lora.strengthModel === other.strengthModel && lora.strengthClip === other.strengthClip;
  });
}

export function isSamePromptSnapshot(a: PromptSnapshot, b: PromptSnapshot): boolean {
  return (a.imageName?.trim() ?? '') === (b.imageName?.trim() ?? '')
    && SNAPSHOT_KEYS.every(key => a[key] === b[key]) && areSamePromptLoras(a.loras, b.loras);
}

export function fitsPromptHistoryEntry(context: CritiqueSourceContext): boolean {
  return context.positivePrompt.length <= MAX_PROMPT_LENGTH
    && (context.negativePrompt?.length ?? 0) <= MAX_PROMPT_LENGTH
    && (context.loras?.length ?? 0) <= MAX_PROMPT_LORAS;
}

export function appendPromptHistory(
  history: PromptHistoryEntry[] | undefined, entry: PromptHistoryEntry, maxEntries = MAX_PROMPT_HISTORY,
): PromptHistoryEntry[] {
  if (!entry.positivePrompt.trim() && !entry.negativePrompt?.trim()) return [...(history ?? [])];

  if (!fitsPromptHistoryEntry(entry)) return history ?? [];

  const latest = history?.at(-1);
  const capacity = Math.max(0, Math.trunc(maxEntries));
  const duplicate = latest && isSamePromptSnapshot(latest, entry);
  const note = entry.note?.trim();
  const updated = note && note !== latest?.note?.trim();
  if (duplicate && !updated && history && history.length <= capacity) return history;
  const next = [...(history ?? [])];
  if (duplicate) {
    if (updated) next[next.length - 1] = { ...latest, note: entry.note };
  } else {
    next.push(entry);
  }

  let remaining = MAX_PROMPT_HISTORY_CHARS;
  let start = next.length;
  const earliest = Math.max(0, next.length - capacity);
  while (start > earliest) {
    remaining -= countPromptCharacters(next[start - 1]);
    if (remaining < 0) break;
    start--;
  }
  return next.slice(start);
}

export function historyEntryToSourceContext(entry: PromptHistoryEntry): CritiqueSourceContext {
  return copySourceContext(entry);
}
