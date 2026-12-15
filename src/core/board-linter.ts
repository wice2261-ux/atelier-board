import { translateCore } from '../i18n/registry';
import {
  openItems, resolveBoardLocale, rotatedBBoxBounds,
  type AtelierBoardDocument, type BBoxXYXY, type BoardLocale, type CritiqueItem, type DraftElement,
} from './schema';

export type LintLevel = 'warning' | 'tip';
export type LintCode = 'too-many-elements' | 'text-box-crowded' | 'empty-element-copy'
  | 'high-strength-overlap' | 'heavy-subject-overlap' | 'regional-alignment' | 'regional-rotated-box'
  | 'critique-lock-conflict' | 'critique-move-tiny' | 'critique-remove-no-fill' | 'critique-empty-comment'
  | 'critique-too-many-open';

export interface LintIssue {
  id: string;
  code: LintCode;
  level: LintLevel;
  elementId?: string;
  message: string;
}

const MAX_PAIR_CHECKS = 2_000;
const MAX_OVERLAP_ISSUES = 10;

const rules: Record<LintCode, LintLevel> = {
  'too-many-elements': 'tip',
  'text-box-crowded': 'warning',
  'empty-element-copy': 'tip',
  'high-strength-overlap': 'warning',
  'heavy-subject-overlap': 'tip',
  'regional-alignment': 'warning',
  'regional-rotated-box': 'tip',
  'critique-lock-conflict': 'warning',
  'critique-move-tiny': 'warning',
  'critique-remove-no-fill': 'tip',
  'critique-empty-comment': 'tip',
  'critique-too-many-open': 'tip',
};

function overlap(a: BBoxXYXY, b: BBoxXYXY): number {
  const width = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const height = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const area = (box: BBoxXYXY) => (box[2] - box[0]) * (box[3] - box[1]);
  const smaller = Math.min(area(a), area(b));
  return smaller > 0 ? width * height / smaller : 0;
}

function crowdedText(element: DraftElement): boolean {
  if (element.kind !== 'text') return false;
  const count = [...(element.text?.trim() ?? '')].reduce((sum, char) => sum + (
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u.test(char) ? 1.5 : 1
  ), 0);
  const [x1, y1, x2, y2] = element.bbox;
  return count > 0 && ((x2 - x1) * (y2 - y1) / count < 180 || y2 - y1 < 22);
}

function tinyMove(item: CritiqueItem, threshold: number): boolean {
  if (item.op !== 'move' || !item.targetBbox) return false;
  const [x1, y1, x2, y2] = item.actualBbox;
  const [tx1, ty1, tx2, ty2] = item.targetBbox;
  return Math.hypot(tx1 + tx2 - x1 - x2, ty1 + ty2 - y1 - y2) / 2 < threshold
    && Math.abs((tx2 - tx1) - (x2 - x1)) < 4 && Math.abs((ty2 - ty1) - (y2 - y1)) < 4;
}

export function lintBoard(doc: AtelierBoardDocument, locale: BoardLocale = resolveBoardLocale(doc.locale)): LintIssue[] {
  const issues: LintIssue[] = [];
  const add = (code: LintCode, elementId?: string, pairId?: string) => {
    const level = rules[code];
    const ids = pairId === undefined ? [elementId ?? 'board'] : [elementId!, pairId].sort();
    issues.push({ id: [code, ...ids.map(id => id.replaceAll('%', '%25').replaceAll(':', '%3A'))].join(':'), code, level,
      ...(elementId !== undefined && { elementId }), message: translateCore(locale, `lint.${code}`) });
  };
  const { width, height } = doc.canvas;

  if (doc.mode === 'critique') {
    const items = openItems(doc);
    if (items.length > 8) add('critique-too-many-open');
    for (const item of items) {
      if (tinyMove(item, Math.max(4, Math.min(width, height) * 0.008))) add('critique-move-tiny', item.id);
      if (!item.comment.trim()) {
        if (item.op === 'remove') add('critique-remove-no-fill', item.id);
        if (item.op === 'fix' || item.op === 'add') add('critique-empty-comment', item.id);
      }
    }
    const locks = items.filter(item => item.op === 'lock').map(lock => ({
      id: lock.id, bounds: rotatedBBoxBounds(lock.actualBbox, lock.actualRotation),
    }));
    let checks = 0;
    let conflicts = 0;
    for (const item of items) {
      if (item.op !== 'fix' && item.op !== 'remove' && item.op !== 'move') continue;
      const source = rotatedBBoxBounds(item.actualBbox, item.actualRotation);
      const target = item.op === 'move' && item.targetBbox
        ? rotatedBBoxBounds(item.targetBbox, item.targetRotation) : undefined;
      for (const lock of locks) {
        if (checks >= MAX_PAIR_CHECKS) return issues;
        checks++;
        let conflict = overlap(lock.bounds, source) > 0.3;
        if (!conflict && target && checks < MAX_PAIR_CHECKS) {
          checks++;
          conflict = overlap(lock.bounds, target) > 0.3;
        }
        if (conflict) {
          add('critique-lock-conflict', item.id, lock.id);
          if (++conflicts >= MAX_OVERLAP_ISSUES) return issues;
        }
      }
    }
    return issues;
  }

  const elements = doc.draftElements.filter(element => element.reference?.visible !== false);
  const regional = doc.outputIntent === 'regional-area';
  if (regional && (width % 8 !== 0 || height % 8 !== 0)) add('regional-alignment');
  if (elements.length > 8) add('too-many-elements');
  for (const element of elements) {
    if (regional && element.rotation) add('regional-rotated-box', element.id);
    if (crowdedText(element)) add('text-box-crowded', element.id);
    if (!element.caption.trim() && !element.text?.trim()) add('empty-element-copy', element.id);
  }
  const bounds = elements.map(element => rotatedBBoxBounds(element.bbox, element.rotation));
  let checks = 0;
  let highStrengthIssues = 0;
  let heavySubjectIssues = 0;
  for (const [index, element] of elements.entries()) {
    for (let next = index + 1; next < elements.length; next++) {
      if (checks >= MAX_PAIR_CHECKS) return issues;
      checks++;
      const other = elements[next];
      const ratio = overlap(bounds[index], bounds[next]);
      if (ratio > 0.35 && (element.strength ?? 1) > 1.3 && (other.strength ?? 1) > 1.3) {
        if (highStrengthIssues < MAX_OVERLAP_ISSUES) {
          add('high-strength-overlap', element.id, other.id);
          highStrengthIssues++;
        }
      } else if (ratio > 0.6 && element.kind !== 'region' && other.kind !== 'region') {
        if (heavySubjectIssues < MAX_OVERLAP_ISSUES) {
          add('heavy-subject-overlap', element.id, other.id);
          heavySubjectIssues++;
        }
      }
      if (highStrengthIssues >= MAX_OVERLAP_ISSUES && heavySubjectIssues >= MAX_OVERLAP_ISSUES) return issues;
    }
  }
  return issues;
}
