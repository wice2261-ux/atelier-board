import { describe, expect, it } from 'vitest';
import { parseDocument } from '../../adapters/clipboard-file';
import { createInitialDocument, scaleCritiqueItems, scaleCritiqueSuggestions, type AtelierBoardDocument, type BoardLocale } from '../schema';
import { applyCompositionTemplate, COMPOSITION_TEMPLATES } from '../templates';

const templateIds = ['thirds-portrait', 'one-point-corridor', 'diagonal-action', 'ots-dialogue',
  'poster-editorial', 'golden-landscape', 'product-studio', 'split-diptych'];
const locales = ['zh', 'en'] satisfies BoardLocale[];

const newIds = (doc: AtelierBoardDocument) => [
  ...doc.draftElements, ...(doc.vectors ?? []), ...(doc.sketches ?? []),
].map(({ id }) => id);

describe('经典构图模板', () => {
  it('提供八套有双语信息及归一化缩略图框的模板', () => {
    expect(COMPOSITION_TEMPLATES.map(({ id }) => id)).toEqual(templateIds);
    for (const meta of COMPOSITION_TEMPLATES) {
      expect(meta.title.zh).not.toBe(meta.title.en);
      expect(meta.description.zh).not.toBe(meta.description.en);
      for (const { bbox: [x1, y1, x2, y2] } of meta.previewBoxes) {
        expect(Math.min(x1, y1)).toBeGreaterThanOrEqual(0);
        expect(Math.max(x2, y2)).toBeLessThanOrEqual(1);
        expect(x1).toBeLessThan(x2);
        expect(y1).toBeLessThan(y2);
      }
    }
    expect(COMPOSITION_TEMPLATES.find(({ id }) => id === 'one-point-corridor')).toMatchObject({ previewHorizonY: 0.5, previewVpX: 0.5 });
  });

  it('画幅比例精确且对齐 8 像素，切换画幅时同步建议坐标', () => {
    const base = createInitialDocument();
    base.canvas = { ...base.canvas, width: 256, height: 256 };
    base.critique.suggestions = [{ id: 'move', op: 'move', label: '移动', comment: '',
      actualBbox: [0, 0, 128, 64], targetBbox: [64, 64, 256, 256] }];
    base.critique.items = [{ ...base.critique.suggestions[0], id: 'accepted', status: 'open' }];
    base.vectors = [{ id: 'anchored', kind: 'gaze', label: '', comment: '', from: [64, 32], to: [200, 200],
      fromAnchor: { elementId: 'accepted', relX: 0.5, relY: 0.5 } }];
    for (const { aspectLabel, recommendedCanvas: { width, height } } of COMPOSITION_TEMPLATES) {
      const [x, y] = aspectLabel.split(':').map(Number);
      expect(width * y).toBe(height * x);
      expect(width % 8 + height % 8).toBe(0);
    }
    const poster = applyCompositionTemplate('poster-editorial', base);
    expect(poster.critique.suggestions?.[0]).toMatchObject({ actualBbox: [0, 0, 384, 256], targetBbox: [192, 256, 768, 1024] });
    expect(poster.critique.items[0]).toMatchObject({ actualBbox: [0, 0, 384, 256], targetBbox: [192, 256, 768, 1024] });
    expect(poster.vectors?.find(vector => vector.id === 'anchored')?.from).toEqual([192, 128]);
    expect(scaleCritiqueItems(base.critique.items, base.canvas, base.canvas)).toBe(base.critique.items);
    const bleed = [{ ...base.critique.items[0], actualBbox: [300, -20, 400, -10] as [number, number, number, number] }];
    expect(scaleCritiqueItems(bleed, base.canvas, { width: 1, height: 1 })[0].actualBbox).toEqual([0, 0, 1, 1]);
  });

  it('同尺寸返回同一建议数组，缩放后裁切并过滤退化源框或目标框', () => {
    const from = { width: 100, height: 100, gridMultiple: 8 };
    const to = { width: 200, height: 50, gridMultiple: 8 };
    const base = { id: 'suggestion', label: '主体', comment: '', op: 'fix', actualBbox: [-10, 10, 120, 80] } as const;
    const suggestion = { ...base, actualBbox: [...base.actualBbox] as [number, number, number, number] };
    const suggestions = [suggestion];
    expect(scaleCritiqueSuggestions(suggestions, from, { ...from })).toBe(suggestions);
    expect(scaleCritiqueSuggestions(suggestions, from, to)?.[0].actualBbox).toEqual([0, 5, 200, 40]);
    expect(scaleCritiqueSuggestions([{ ...suggestion, actualBbox: [120, 0, 140, 10] }], from, to)).toBeUndefined();
    expect(scaleCritiqueSuggestions([{ ...suggestion, op: 'move', targetBbox: [0, 150, 10, 170] }], from, to)).toBeUndefined();
  });

  it.each(COMPOSITION_TEMPLATES)('$id 在两种语言下生成可严格反序列化的完整文档', meta => {
    const base = createInitialDocument(undefined, 'zh');
    base.mode = 'critique';
    base.promptProfile = { targetModel: 'flux', promptLanguage: 'en' };
    base.critique.items = [{ id: 'kept-item', op: 'lock', label: 'Keep', comment: '', status: 'open', actualBbox: [0, 0, 50, 50] }];
    for (const locale of locales) {
      const next = applyCompositionTemplate(meta.id, base, { locale });
      expect(parseDocument(JSON.stringify(next))).toEqual(next);
      expect(next.mode).toBe('draft');
      expect(next.canvas).toMatchObject(meta.recommendedCanvas);
      expect(next.locale).toBe('zh');
      expect(next.summary.caption).toBe(meta.description[locale]);
      expect(next.promptProfile).toBe(base.promptProfile);
      expect(next.references).toBe(base.references);
      expect(next.critique).toEqual({ ...base.critique, items: scaleCritiqueItems(base.critique.items, base.canvas, next.canvas) });
      expect(next.draftElements).toHaveLength(meta.previewBoxes.length);
      expect(next.vectors!.length).toBeGreaterThan(0);
      expect(next.sketches!.length).toBeGreaterThan(0);
      expect(next.palette!.swatches.reduce((sum, swatch) => sum + (swatch.weight ?? 0), 0)).toBe(100);
      expect(next.draftElements.some(({ id }) => id === next.camera?.focusElementId)).toBe(true);
      expect(new Set([...newIds(next), ...newIds(applyCompositionTemplate(meta.id, next)), 'kept-item']).size).toBe(newIds(next).length * 2 + 1);
    }
  });

  it.each(COMPOSITION_TEMPLATES)('$id 在不同画幅中以同一比例缩放框、矢量和草图点', ({ id }) => {
    const base = createInitialDocument();
    const original = applyCompositionTemplate(id, base);
    for (const [width, height] of [[320, 1160], [1600, 260], [1, 1]]) {
      const canvas = { width, height, gridMultiple: 8 };
      const fit = applyCompositionTemplate(id, { ...base, canvas }, { keepCanvasSize: true });
      const scale = Math.min(width / original.canvas.width, height / original.canvas.height);
      const checkPoint = ([x, y]: number[], [originalX, originalY]: number[]) => {
        expect(x).toBeCloseTo((originalX - original.canvas.width / 2) * scale + width / 2);
        expect(y).toBeCloseTo((originalY - original.canvas.height / 2) * scale + height / 2);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(width);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(height);
      };
      expect(fit.canvas).toEqual(canvas);
      fit.draftElements.forEach(({ bbox }, index) => {
        const sourceBbox = original.draftElements[index].bbox;
        checkPoint(bbox.slice(0, 2), sourceBbox.slice(0, 2));
        checkPoint(bbox.slice(2), sourceBbox.slice(2));
      });
      fit.vectors!.forEach(({ from, to }, index) => {
        checkPoint(from, original.vectors![index].from);
        checkPoint(to, original.vectors![index].to);
      });
      fit.sketches!.forEach(({ points }, index) => points.forEach((point, pointIndex) => checkPoint(point, original.sketches![index].points[pointIndex])));
      expect(parseDocument(JSON.stringify(fit))).toEqual(fit);
    }
  });

  it('模板保留对应的透视、对望、文字与布光设定', () => {
    const base = createInitialDocument(undefined, 'en');
    const use = (id: string) => applyCompositionTemplate(id, base);
    expect(use('one-point-corridor').camera?.horizon).toMatchObject({ y: 0.5, vanishingPointX: 0.5 });
    expect(use('diagonal-action').camera?.horizon?.rollDeg).toBe(-8);
    expect(use('diagonal-action').sketches![0].kind).toBe('flow');
    const ots = use('ots-dialogue');
    expect(ots.camera).toMatchObject({ dof: 'shallow', focusElementId: ots.draftElements[0].id });
    expect(ots.draftElements.map(({ facingYaw }) => facingYaw)).toEqual([-38, 140]);
    expect(ots.vectors!.map(({ kind }) => kind)).toEqual(['gaze', 'gaze']);
    expect(ots.vectors![0].from).toEqual(ots.vectors![1].to);
    expect(ots.vectors!.map(({ fromAnchor, toAnchor }) => [fromAnchor?.elementId, toAnchor?.elementId])).toEqual([
      [ots.draftElements[0].id, ots.draftElements[1].id], [ots.draftElements[1].id, ots.draftElements[0].id],
    ]);
    expect(use('poster-editorial').draftElements.filter(({ kind }) => kind === 'text').map(({ text }) => text)).toEqual(['Letters from Afar', 'A story about setting out']);
    expect(use('golden-landscape').vectors!.map(({ lightTemp }) => lightTemp)).toEqual(['warm', 'cool']);
    expect(use('product-studio').vectors!.map(({ lightQuality }) => lightQuality)).toEqual(['soft', 'rim']);
    expect(use('unknown')).toBe(base);
  });
});

it('全部构图模板均产生韩文标题、摘要和图层', () => {
  for (const template of COMPOSITION_TEMPLATES) {
    const doc = applyCompositionTemplate(template.id, createInitialDocument(undefined, 'ko'));
    expect(template.title.ko).toMatch(/[가-힣]/);
    expect(doc.summary.caption).toMatch(/[가-힣]/);
    for (const el of doc.draftElements) expect(el.caption).toMatch(/[가-힣]/);
  }
});
