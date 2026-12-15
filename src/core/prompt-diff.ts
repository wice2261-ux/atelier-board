import { translateCore } from '../i18n/registry';
import { areSamePromptLoras } from './prompt-history';
import type { BoardLocale, PromptHistoryEntry } from './schema';

export interface PromptDiffSegment {
  type: 'equal' | 'added' | 'removed';
  text: string;
}

export interface PromptDiffResult {
  segments: PromptDiffSegment[];
  addedCount: number;
  removedCount: number;
  changed: boolean;
  mode: 'token' | 'clause';
}

const MAX_TOKEN_LENGTH = 2_000;
const MAX_LCS_PAIRS = 400_000;

export function tokenizePrompt(text: string): string[] {
  // 汉字逐字对齐，英文标签中的下划线保留在词内。
  return text.match(/\p{Script=Han}|[\p{Script=Hangul}]+|\d+(?:\.\d+)?|[\p{Script=Latin}_][\p{Script=Latin}\p{M}\d_]*|\r\n|[^\S\r\n]+|[\s\S]/gu) ?? [];
}

function tokenizeClauses(text: string): string[] {
  return text.match(/[^,，\r\n]+|[,，]|\r\n|[\r\n]/g) ?? [];
}

export function diffPromptText(before: string, after: string): PromptDiffResult {
  let left = tokenizePrompt(before);
  let right = tokenizePrompt(after);
  const useClauses = Math.max(left.length, right.length) > MAX_TOKEN_LENGTH || left.length * right.length > MAX_LCS_PAIRS;
  if (useClauses) {
    left = tokenizeClauses(before);
    right = tokenizeClauses(after);
  }

  const runs: { type: PromptDiffSegment['type']; parts: string[] }[] = [];
  let addedCount = 0;
  let removedCount = 0;
  function append(type: PromptDiffSegment['type'], text: string) {
    const last = runs.at(-1);
    if (last?.type === type) last.parts.push(text);
    else runs.push({ type, parts: [text] });
    if (type === 'added') addedCount++;
    if (type === 'removed') removedCount++;
  }

  // 先剥离共同头尾，把 LCS 的预算留给发生变化的范围。
  let start = 0;
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (start < leftEnd && start < rightEnd && left[start] === right[start]) {
    append('equal', left[start++]);
  }
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd--;
    rightEnd--;
  }

  const rows = leftEnd - start;
  const columns = rightEnd - start;
  if (rows && columns && rows * columns <= MAX_LCS_PAIRS) {
    const stride = columns + 1;
    const lcs = new Uint32Array((rows + 1) * stride);
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = columns - 1; j >= 0; j--) {
        const cell = i * stride + j;
        lcs[cell] = left[start + i] === right[start + j]
          ? 1 + lcs[cell + stride + 1]
          : Math.max(lcs[cell + stride], lcs[cell + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < rows && j < columns) {
      const cell = i * stride + j;
      if (left[start + i] === right[start + j]) {
        append('equal', left[start + i++]);
        j++;
      } else if (lcs[cell + stride] >= lcs[cell + 1]) {
        append('removed', left[start + i++]);
      } else {
        append('added', right[start + j++]);
      }
    }
    for (; i < rows; i++) append('removed', left[start + i]);
    for (; j < columns; j++) append('added', right[start + j]);
  } else {
    // 子句数量仍超过预算时，将剩余范围作为整体替换。
    for (let i = start; i < leftEnd; i++) append('removed', left[i]);
    for (let j = start; j < rightEnd; j++) append('added', right[j]);
  }
  for (let i = leftEnd; i < left.length; i++) append('equal', left[i]);

  return {
    segments: runs.map(({ type, parts }) => ({ type, text: parts.join('') })),
    addedCount,
    removedCount,
    changed: before !== after,
    mode: useClauses ? 'clause' : 'token',
  };
}

export interface ParameterDiffItem {
  key: string;
  before?: string;
  after?: string;
}

type PromptParameters = Partial<PromptHistoryEntry>;

function formatSize({ width, height }: PromptParameters, locale: BoardLocale): string | undefined {
  if (width !== undefined && height !== undefined) return `${width} × ${height}`;
  if (width !== undefined) return `${translateCore(locale, 'diff.width')} ${width}`;
  if (height !== undefined) return `${translateCore(locale, 'diff.height')} ${height}`;
}

function formatLoras(loras: PromptParameters['loras'], locale: BoardLocale): string | undefined {
  if (!loras?.length) return undefined;
  const separator = translateCore(locale, 'diff.separator');
  return loras.map(({ name, strengthModel, strengthClip }) => {
    const weights = [];
    if (strengthModel !== undefined) weights.push(`${translateCore(locale, 'diff.model')} ${strengthModel}`);
    if (strengthClip !== undefined) weights.push(`CLIP ${strengthClip}`);
    return weights.length ? `${name} (${weights.join(separator)})` : name;
  }).join(separator);
}

export function diffPromptParameters(
  before: PromptParameters, after: PromptParameters, locale: BoardLocale = 'zh',
): ParameterDiffItem[] {
  const differences: ParameterDiffItem[] = [];
  if (before.model !== after.model) differences.push({ key: 'model', before: before.model, after: after.model });
  if (!areSamePromptLoras(before.loras, after.loras)) {
    differences.push({ key: 'loras', before: formatLoras(before.loras, locale), after: formatLoras(after.loras, locale) });
  }
  for (const key of ['sampler', 'scheduler', 'steps', 'cfg', 'guidance', 'shift', 'seed'] as const) {
    const left = before[key];
    const right = after[key];
    if (left !== right) {
      differences.push({ key, before: left === undefined ? undefined : String(left), after: right === undefined ? undefined : String(right) });
    }
  }
  if (before.width !== after.width || before.height !== after.height) {
    differences.push({ key: 'size', before: formatSize(before, locale), after: formatSize(after, locale) });
  }
  return differences;
}
