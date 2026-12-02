import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { historyReducer } from '../../App';
import { Stage } from '../../canvas/Stage';
import { lintBoard } from '../../core/board-linter';
import { compileComfyUiRegionalWorkflow } from '../../core/comfyui-workflow';
import { createInitialDocument } from '../../core/schema';
import { applyCompositionTemplate, COMPOSITION_TEMPLATES } from '../../core/templates';
import { TemplateModal } from '../TemplateModal';
import { visibleLints } from '../LinterDrawer';
import { extractPaletteFromImageDataUrl } from '../palette-extract';
import { reviewSuggestions } from '../suggestion-review';

afterEach(() => vi.unstubAllGlobals());

it('采纳后选中转正条目，清空只移除等待审核的建议', () => {
  const { critique } = createInitialDocument();
  critique.suggestions = ['first', 'second'].map(id => ({
    id, op: 'fix', label: id, comment: '', rationale: '修改主体', actualBbox: [0, 0, 100, 100],
  }));
  const accepted = reviewSuggestions(critique, { type: 'accept', id: 'first' });
  expect(accepted.critique.items[0]).toMatchObject({ status: 'open', label: 'first', comment: '修改主体' });
  expect(accepted.selection).toEqual({ kind: 'item', id: accepted.critique.items[0].id });
  const cleared = reviewSuggestions(accepted.critique, { type: 'clear' });
  expect(cleared.critique.suggestions).toBeUndefined();
  expect(cleared.critique.items).toBe(accepted.critique.items);
  expect(cleared.selection).toBeUndefined();
  const all = reviewSuggestions(critique, { type: 'accept-all' });
  expect(all.selection?.id).toBe(all.critique.items[0].id);
  expect(all.critique.items).toHaveLength(2);
  expect(all.critique.suggestions).toBeUndefined();
});

it('画布只在评审模式显示待审核移动建议及目标箭头', () => {
  const doc = createInitialDocument();
  doc.mode = 'critique';
  doc.critique.suggestions = [{
    id: 'move', op: 'move', label: '移动', comment: '', actualBbox: [24, 32, 120, 96], targetBbox: [200, 40, 320, 120],
  }];
  const props = {
    doc, tool: 'select' as const, selected: { kind: 'suggestion' as const, id: 'move' },
    snap: false, showGrid: false, ghostOpacity: 0,
    onSelect() {}, onCreate() {}, onEdit() {}, onCreateVector() {}, onEditVector() {}, onImage() {},
  };
  const critique = renderToStaticMarkup(createElement(Stage, props));
  expect(critique).toContain('AI MOVE');
  expect(critique).toContain('marker-end=');
  expect(critique).toContain('fill-opacity="0.2"');
  expect(critique).not.toContain('#1 MOVE');
  const draft = renderToStaticMarkup(createElement(Stage, { ...props, doc: { ...doc, mode: 'draft' } }));
  expect(draft).not.toContain('AI MOVE');
});

it('忽略按诊断 ID 过滤，并在恢复后保留原顺序', () => {
  const doc = createInitialDocument();
  doc.mode = 'critique';
  doc.critique.items = [{ id: 'remove', op: 'remove', status: 'open', label: '', comment: '', actualBbox: [0, 0, 100, 100] }];
  const issues = lintBoard(doc);
  expect(issues.length).toBeGreaterThan(0);
  expect(visibleLints(issues, [issues[0].id])).toEqual(issues.slice(1));
  expect(visibleLints(issues, [])).toEqual(issues);
});

it('模板套用可撤销和重做，并支持保留画布尺寸', () => {
  const doc = createInitialDocument();
  doc.canvas = { ...doc.canvas, width: 800, height: 600 };
  const template = COMPOSITION_TEMPLATES[0];
  const changed = historyReducer({ present: doc, past: [], future: [] }, {
    type: 'edit', change: current => applyCompositionTemplate(template.id, current, { locale: 'en' }),
  });
  expect(changed.present.canvas).toMatchObject(template.recommendedCanvas);
  expect(changed.present.draftElements.length).toBeGreaterThan(0);
  const undone = historyReducer(changed, { type: 'undo' });
  expect(undone.present).toBe(doc);
  expect(historyReducer(undone, { type: 'redo' }).present).toBe(changed.present);
  expect(applyCompositionTemplate(template.id, doc, { keepCanvasSize: true }).canvas).toBe(doc.canvas);
});

it('模板缩略图的 viewBox 保留横版、方版和竖版比例', () => {
  const markup = renderToStaticMarkup(createElement(TemplateModal, { occupied: false, onClose() {}, onApply() {} }));
  const ratios = [...markup.matchAll(/viewBox="0 0 ([\d.]+) ([\d.]+)"/g)].map(([, width, height]) => Number(width) / Number(height));
  expect(ratios).toHaveLength(COMPOSITION_TEMPLATES.length);
  expect(ratios.some(ratio => Math.abs(ratio - 16 / 9) < 0.0001)).toBe(true);
  expect(ratios).toContain(1);
  expect(ratios).toContain(3 / 4);
});

it('切换 ComfyUI 区域坐标模式后生成对应节点', () => {
  const doc = createInitialDocument();
  doc.outputIntent = 'regional-area';
  doc.draftElements = [
    { id: 'region', kind: 'region', label: 'Region', caption: 'clouds', bbox: [0, 0, 256, 256], locked: false, zIndex: 0 },
  ];
  for (const [mode, type] of [['pixel', 'ConditioningSetArea'], ['percentage', 'ConditioningSetAreaPercentage']] as const) {
    const result = compileComfyUiRegionalWorkflow(doc, { mode });
    expect(result.valid).toBe(true);
    expect(JSON.parse(result.formattedJson).nodes).toContainEqual(expect.objectContaining({ type }));
  }
});

it('取色时等比缩小像素图并提取主色', async () => {
  const ctx = { drawImage: vi.fn(), getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(64 * 16 * 4).fill(255) })) };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  vi.stubGlobal('Image', class {
    naturalWidth = 512;
    naturalHeight = 128;
    onload?: () => void;
    set src(_url: string) { this.onload?.(); }
  });
  await expect(extractPaletteFromImageDataUrl('data:image/png;base64,AA==')).resolves.toMatchObject([{ hex: '#FFFFFF', weight: 100 }]);
  expect(ctx.getImageData).toHaveBeenCalledWith(0, 0, 64, 16);
});
