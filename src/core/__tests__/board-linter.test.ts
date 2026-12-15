import { describe, expect, it } from 'vitest';
import { lintBoard, type LintCode } from '../board-linter';
import { createInitialDocument, type AtelierBoardDocument, type CritiqueItem, type DraftElement } from '../schema';

const layer = (id: string, options?: Partial<DraftElement>): DraftElement => ({
  id, kind: 'subject', label: id, caption: 'A subject', bbox: [0, 0, 100, 100], zIndex: 0, locked: false, ...options,
});
const item = (id: string, op: CritiqueItem['op'], options?: Partial<CritiqueItem>): CritiqueItem => ({
  id, op, label: id, comment: 'A revision', actualBbox: [0, 0, 100, 100], status: 'open', ...options,
});

function draft(draftElements: DraftElement[], options?: Partial<AtelierBoardDocument>): AtelierBoardDocument {
  return { ...createInitialDocument(), draftElements, ...options };
}

function critique(items: CritiqueItem[]): AtelierBoardDocument {
  const doc = createInitialDocument();
  return { ...doc, mode: 'critique', canvas: { width: 1000, height: 1000, gridMultiple: 8 }, critique: { ...doc.critique, items } };
}

const has = (doc: AtelierBoardDocument, code: LintCode) => lintBoard(doc).some(issue => issue.code === code);

describe('构图体检', () => {
  it('仅统计可见元素，第九个可见元素触发提示', () => {
    const eight = Array.from({ length: 8 }, (_, index) => layer(String(index)));
    const hidden = layer('hidden', { reference: { assetId: 'A', role: 'none', cropBbox: [0, 0, 100, 100], visible: false, opacity: 1 } });
    expect(has(draft([...eight, hidden]), 'too-many-elements')).toBe(false);
    expect(has(draft([...eight, layer('ninth')]), 'too-many-elements')).toBe(true);
  });

  it('按字号所需面积和最小高度检查文字框，宽字符加权', () => {
    const check = (options: Partial<DraftElement>) => has(draft([layer('copy', { kind: 'text', text: 'AB', bbox: [0, 0, 18, 22], ...options })]), 'text-box-crowded');
    expect(check({})).toBe(false);
    expect(check({ text: '  标题  ' })).toBe(true);
    expect(check({ bbox: [0, 0, 1000, 21] })).toBe(true);
    expect(check({ text: '  ' })).toBe(false);
    expect(check({ kind: 'subject', text: '标题' })).toBe(false);
  });

  it('仅当外观描述和画面文字均为空时提示缺少文案', () => {
    expect(has(draft([layer('copy', { caption: ' ', text: '\n' })]), 'empty-element-copy')).toBe(true);
    expect(has(draft([layer('copy', { caption: ' ', text: 'Title' })]), 'empty-element-copy')).toBe(false);
    expect(has(draft([layer('copy')]), 'empty-element-copy')).toBe(false);
  });

  it('区域意图检查两个轴的 8 像素对齐，并仅提示可见旋转框', () => {
    const rotated = layer('rotated', { rotation: 25 });
    const hidden = layer('hidden', { rotation: 25, reference: { assetId: 'A', role: 'none', cropBbox: [0, 0, 100, 100], visible: false, opacity: 1 } });
    const canvas = { width: 512, height: 513, gridMultiple: 8 };
    const regional = draft([rotated, hidden], { outputIntent: 'regional-area', canvas });
    expect(lintBoard(regional).filter(({ code }) => code.startsWith('regional-')).map(({ id }) => id)).toEqual([
      'regional-alignment:board', 'regional-rotated-box:rotated',
    ]);
    expect(has(draft([rotated], { canvas }), 'regional-alignment')).toBe(false);
    expect(has(draft([rotated], { canvas }), 'regional-rotated-box')).toBe(false);
    expect(lintBoard({ ...regional, canvas: { ...canvas, height: 512 }, draftElements: [hidden] })).toEqual([]);
    expect(has({ ...regional, canvas: { ...canvas, width: 513, height: 512 } }, 'regional-alignment')).toBe(true);
  });

  it('高权重重叠使用旋转外接框和严格的 35% 阈值，避免同对元素重复报警', () => {
    const a = layer('a', { strength: 1.4 });
    const b = layer('b', { strength: 1.4, bbox: [65, 0, 165, 100] });
    expect(has(draft([a, b]), 'high-strength-overlap')).toBe(false);
    expect(has(draft([a, { ...b, rotation: 45 }]), 'high-strength-overlap')).toBe(true);
    expect(has(draft([a, { ...b, bbox: a.bbox, strength: 1.3 }]), 'high-strength-overlap')).toBe(false);
    const two = draft([a, { ...b, bbox: a.bbox }]);
    expect(lintBoard(two)).toMatchObject([{ id: 'high-strength-overlap:a:b', level: 'warning' }]);
    expect(lintBoard({ ...two, draftElements: two.draftElements.slice().reverse() }, 'en')[0].id).toBe(lintBoard(two)[0].id);
    expect(lintBoard(two, 'en')[0].message).not.toBe(lintBoard(two, 'zh')[0].message);
  });

  it('大幅重叠仅检查非容器元素，且重叠比例须超过 60%', () => {
    const a = layer('a');
    const b = layer('b', { bbox: [40, 0, 140, 100] });
    expect(has(draft([a, b]), 'heavy-subject-overlap')).toBe(false);
    expect(has(draft([a, { ...b, bbox: a.bbox }]), 'heavy-subject-overlap')).toBe(true);
    expect(has(draft([a, { ...b, bbox: a.bbox, kind: 'region' }]), 'heavy-subject-overlap')).toBe(false);
  });

  it('两千个重叠元素的每类成对告警最多十条', () => {
    const doc = draft(Array.from({ length: 2_000 }, (_, index) =>
      layer(String(index), { strength: index % 2 === 0 ? 1.4 : 1 })));
    const start = performance.now();
    const issues = lintBoard(doc);
    expect(performance.now() - start).toBeLessThan(100);
    expect(issues).toHaveLength(21);
    expect(issues.filter(issue => issue.code === 'high-strength-overlap')).toHaveLength(10);
    expect(issues.filter(issue => issue.code === 'heavy-subject-overlap')).toHaveLength(10);
  });

  it('草案成对扫描到第 2000 次即停止，仍检查后续元素的文案', () => {
    const distant = Array.from({ length: 2_000 }, (_, index) => layer(String(index), { bbox: [200, 0, 300, 100] }));
    const doc = draft([layer('first'), ...distant, layer('last', { caption: '' })]);
    expect(lintBoard(doc).map(({ code }) => code)).toEqual(['too-many-elements', 'empty-element-copy']);
  });
});

describe('评审体检', () => {
  it.each(['fix', 'remove', 'move'] as const)('检查保留框与 %s 修改框的冲突，30% 边界无告警', op => {
    const lock = item('lock', 'lock');
    expect(has(critique([lock, item('edit', op, { actualBbox: [70, 0, 170, 100] })]), 'critique-lock-conflict')).toBe(false);
    expect(lintBoard(critique([lock, item('edit', op)]))).toMatchObject([
      { id: 'critique-lock-conflict:edit:lock', elementId: 'edit', level: 'warning' },
    ]);
    expect(has(critique([lock, item('edit', 'add')]), 'critique-lock-conflict')).toBe(false);
    expect(has(critique([{ ...lock, status: 'resolved' }, item('edit', op)]), 'critique-lock-conflict')).toBe(false);
  });

  it('移动源框和目标框均参与检查，同对只报告一次', () => {
    const lock = item('lock', 'lock');
    const move = item('edit', 'move', { actualBbox: [200, 0, 300, 100], targetBbox: [0, 0, 100, 100] });
    expect(has(critique([lock, move]), 'critique-lock-conflict')).toBe(true);
    const both = { ...move, actualBbox: [10, 0, 110, 100] as CritiqueItem['actualBbox'] };
    expect(lintBoard(critique([lock, both])).filter(({ code }) => code === 'critique-lock-conflict'))
      .toMatchObject([{ id: 'critique-lock-conflict:edit:lock' }]);
  });

  it('保留框、源框和目标框都使用各自的旋转外接框', () => {
    const lock = item('lock', 'lock', { actualBbox: [0, 90, 100, 110], actualRotation: 90 });
    const edit = item('edit', 'fix', { actualBbox: [0, 130, 100, 150], actualRotation: 90 });
    const move = item('move', 'move', {
      actualBbox: [200, 0, 300, 100], targetBbox: edit.actualBbox, targetRotation: 90,
    });
    expect(has(critique([lock, edit]), 'critique-lock-conflict')).toBe(true);
    expect(has(critique([lock, move]), 'critique-lock-conflict')).toBe(true);
    expect(has(critique([{ ...lock, actualRotation: undefined }, move]), 'critique-lock-conflict')).toBe(false);
    expect(has(critique([lock, { ...edit, actualRotation: undefined }]), 'critique-lock-conflict')).toBe(false);
    expect(has(critique([lock, { ...move, targetRotation: undefined }]), 'critique-lock-conflict')).toBe(false);
  });

  it('评审至多报告十条锁区冲突，到第 2000 次比较即停止', () => {
    const lock = item('lock', 'lock');
    const edits = Array.from({ length: 2_000 }, (_, index) => item(String(index), 'fix'));
    expect(lintBoard(critique([lock, ...edits])).filter(({ code }) => code === 'critique-lock-conflict')).toHaveLength(10);
    const distant = edits.map(edit => ({ ...edit, actualBbox: [200, 0, 300, 100] as CritiqueItem['actualBbox'] }));
    expect(lintBoard(critique([lock, ...distant, item('last', 'fix', { comment: '' })])).map(({ code }) => code))
      .toEqual(['critique-too-many-open', 'critique-empty-comment']);
  });

  it('目标框仅在位移和尺寸差同时低于阈值时被判定为轻微移动', () => {
    const check = (targetBbox?: CritiqueItem['targetBbox']) => has(critique([item('move', 'move', { targetBbox })]), 'critique-move-tiny');
    expect(check([7, 0, 107, 100])).toBe(true);
    expect(check([8, 0, 108, 100])).toBe(false);
    expect(check([0, 0, 104, 100])).toBe(false);
    expect(check([0, 0, 100, 104])).toBe(false);
    expect(check()).toBe(false);
  });

  it('检查移除后的填补说明及修正、新增条目的空备注', () => {
    const missing = [item('remove', 'remove', { comment: ' ' }), item('fix', 'fix', { comment: '' }), item('add', 'add', { comment: '\n' })];
    expect(lintBoard(critique(missing)).map(({ id }) => id)).toEqual([
      'critique-remove-no-fill:remove', 'critique-empty-comment:fix', 'critique-empty-comment:add',
    ]);
    expect(lintBoard(critique(missing.map(entry => ({ ...entry, comment: 'Fill with sky' }))))).toEqual([]);
    expect(lintBoard(critique(missing.map(entry => ({ ...entry, status: 'resolved' }))))).toEqual([]);
  });

  it('仅统计正式的未解决条目，忽略未采纳建议与草案', () => {
    const entries = Array.from({ length: 9 }, (_, index) => item(String(index), 'fix'));
    const doc = critique(entries.slice(0, 8));
    doc.critique.suggestions = [{ id: 'sug', op: 'remove', label: '', comment: '', actualBbox: [0, 0, 100, 100] }];
    doc.draftElements = [layer('draft', { caption: '' })];
    expect(lintBoard(doc)).toEqual([]);
    doc.critique.items.push(entries[8]);
    expect(lintBoard(doc)).toMatchObject([{ id: 'critique-too-many-open:board', level: 'tip' }]);
  });
});

it('韩语诊断说明缺失的画面文案', () => {
  expect(lintBoard(draft([layer('a', { caption: '' })]), 'ko')[0].message).toContain('요소의 외형');
});
