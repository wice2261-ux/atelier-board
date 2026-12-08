import { afterEach, expect, it, vi } from 'vitest';
import { canvasSizeError, createInitialDocument, type AtelierBoardDocument } from '../../core/schema';
import { renderCleanMaskMap, renderCleanSketchMap } from '../control-maps';

afterEach(() => vi.unstubAllGlobals());

function stubCanvas() {
  const png = new Blob([], { type: 'image/png' });
  const dataUrl = 'data:image/png;base64,AA==';
  const ctx = {
    fillStyle: '', strokeStyle: '', lineWidth: 0, lineCap: '', lineJoin: '', filter: 'none',
    fillRect: vi.fn(function (this: { fillStyle: string; filter: string }, ..._rect: number[]) {
      return { color: this.fillStyle, filter: this.filter };
    }),
    stroke: vi.fn(function (this: { strokeStyle: string; lineWidth: number; lineCap: string; lineJoin: string }) {
      return [this.strokeStyle, this.lineWidth, this.lineCap, this.lineJoin];
    }),
    save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), rotate: vi.fn(),
    beginPath: vi.fn(), closePath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(), fill: vi.fn(),
    setTransform: vi.fn(),
    drawImage: vi.fn(function (this: { filter: string }, ..._args: unknown[]) { return this.filter; }), createPattern: vi.fn(), fillText: vi.fn(), strokeRect: vi.fn(),
  };
  const canvas = {
    width: 0, height: 0,
    getContext: vi.fn(() => ctx),
    toBlob: vi.fn((callback: BlobCallback, _type: string) => callback(png)),
    toDataURL: vi.fn((_type: string) => dataUrl),
  };
  const createElement = vi.fn(() => canvas);
  vi.stubGlobal('document', { createElement });
  return { ctx, canvas, createElement, png, dataUrl };
}

function sketchDocument(): AtelierBoardDocument {
  const doc = createInitialDocument();
  doc.canvas = { width: 640, height: 480, gridMultiple: 16 };
  doc.sketches = [
    { id: 'flow', kind: 'flow', label: '动态线', comment: '', color: '#ff00ff', points: [[10, 20], [30, 40]] },
    { id: 'contour', kind: 'contour', label: '轮廓', comment: '', points: [[50, 60], [70, 80], [90, 60]] },
  ];
  return doc;
}

it.each(['draft', 'critique'] as const)('在 %s 模式默认输出黑底白线草图，省略网格、底图、色板、框位、徽章和箭头', async mode => {
  const doc = sketchDocument();
  doc.mode = mode;
  doc.draftElements = [{ id: 'shape', kind: 'subject', label: '', caption: '', bbox: [10, 20, 50, 60], locked: false, zIndex: 1 }];
  doc.critique.imageDataUrl = 'data:image/png;base64,AA==';
  doc.critique.items = [{ id: 'fix', op: 'fix', status: 'open', label: '主体', comment: '', actualBbox: [0, 0, 100, 100] }];
  doc.palette = { swatches: [{ hex: '#ff00ff', role: 'accent' }] };
  const { ctx, canvas, createElement, png, dataUrl } = stubCanvas();

  expect(await renderCleanSketchMap(doc)).toEqual({ blob: png, dataUrl });
  expect(createElement.mock.calls).toEqual([['canvas']]);
  expect(canvas).toMatchObject({ width: 640, height: 480 });
  expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png');
  expect(canvas.toDataURL).toHaveBeenCalledWith('image/png');
  expect(ctx.fillRect.mock.calls).toEqual([[0, 0, 640, 480]]);
  expect(ctx.fillRect.mock.results[0].value.color).toBe('#000000');
  expect(ctx.moveTo.mock.calls).toEqual([[10, 20], [50, 60]]);
  expect(ctx.lineTo.mock.calls).toEqual([[30, 40]]);
  expect(ctx.quadraticCurveTo.mock.calls).toEqual([[70, 80, 90, 60]]);
  expect(ctx.stroke.mock.results.map(({ value }) => value)).toEqual([
    ['#ffffff', 3, 'round', 'round'], ['#ffffff', 3, 'round', 'round'],
  ]);
  for (const omitted of [ctx.createPattern, ctx.drawImage, ctx.strokeRect, ctx.fillText, ctx.closePath, ctx.fill]) {
    expect(omitted).not.toHaveBeenCalled();
  }
});

it('可输出白底黑线、仅保留轮廓，并按像素预算缩小', async () => {
  const doc = sketchDocument();
  const { ctx, canvas } = stubCanvas();

  await renderCleanSketchMap(doc, { background: 'white', includeFlow: false, strokeWidth: 7, maxPixels: 320 * 240 });
  expect(canvas).toMatchObject({ width: 320, height: 240 });
  expect(ctx.scale.mock.calls).toEqual([[0.5, 0.5]]);
  expect(ctx.fillRect.mock.calls).toEqual([[0, 0, 640, 480]]);
  expect(ctx.fillRect.mock.results[0].value.color).toBe('#ffffff');
  expect(ctx.moveTo.mock.calls).toEqual([[50, 60]]);
  expect(ctx.stroke.mock.results.map(({ value }) => value)).toEqual([['#000000', 7, 'round', 'round']]);
});

it.each([[8192, 1], [1, 8192]])('窄画布 %i × %i 仍满足像素预算并按实际尺寸缩放', async (width, height) => {
  const doc = sketchDocument();
  doc.canvas = { ...doc.canvas, width, height };
  const { ctx, canvas } = stubCanvas();

  await renderCleanSketchMap(doc, { maxPixels: 128 });
  expect(canvas.width * canvas.height).toBe(128);
  expect(ctx.scale).toHaveBeenCalledExactlyOnceWith(canvas.width / width, canvas.height / height);
});

it('没有可导出的草图或遮罩时不创建画布', async () => {
  const doc = createInitialDocument();
  const { createElement } = stubCanvas();
  expect(await renderCleanSketchMap(doc)).toBeNull();
  expect(await renderCleanMaskMap(doc)).toBeNull();
  doc.sketches = sketchDocument().sketches!.slice(0, 1);
  expect(await renderCleanSketchMap(doc, { includeFlow: false })).toBeNull();
  expect(createElement).not.toHaveBeenCalled();
});

it('在分配画布前检查画幅，并按文档或显式语种报告错误', async () => {
  const doc = sketchDocument();
  doc.canvas.width = 8193;
  doc.locale = 'zh';
  const { createElement } = stubCanvas();
  await expect(renderCleanSketchMap(doc)).rejects.toThrow(canvasSizeError('zh'));
  await expect(renderCleanMaskMap(doc, { locale: 'en' })).rejects.toThrow(canvasSizeError('en'));
  expect(createElement).not.toHaveBeenCalled();
});

it('遮罩以框中心绘制旋转的移动前后区域，并保留锁定区域', async () => {
  const doc = sketchDocument();
  doc.mode = 'critique';
  doc.critique.items = [
    { id: 'move', op: 'move', status: 'open', label: '移动', comment: '',
      actualBbox: [20, 30, 60, 90], actualRotation: 450, targetBbox: [100, 120, 180, 160], targetRotation: -45 },
    { id: 'keep', op: 'lock', status: 'open', label: '保留', comment: '', actualBbox: [0, 0, 100, 100] },
  ];
  const { ctx, canvas, png, dataUrl } = stubCanvas();

  expect(await renderCleanMaskMap(doc, { maxPixels: 320 * 240 })).toEqual({ blob: png, dataUrl });
  expect(canvas).toMatchObject({ width: 320, height: 240 });
  expect(ctx.scale.mock.calls).toEqual([[0.5, 0.5]]);
  expect(ctx.fillRect.mock.calls).toEqual([[0, 0, 640, 480], [20, 30, 40, 60], [100, 120, 80, 40]]);
  expect(ctx.fillRect.mock.results.map(({ value }) => value.color)).toEqual(['#000000', '#ffffff', '#ffffff']);
  expect(ctx.translate.mock.calls).toEqual([[40, 60], [-40, -60], [140, 140], [-140, -140]]);
  expect(ctx.rotate.mock.calls).toEqual([[Math.PI / 2], [-Math.PI / 4]]);
  expect(ctx.fill).not.toHaveBeenCalled();
});

it('将相交的框位和轮廓先画成实心并集，再按输出比例只羽化一次', async () => {
  const doc = sketchDocument();
  doc.draftElements = [{ id: 'shape', kind: 'subject', label: '', caption: '', bbox: [80, 80, 130, 130], locked: false, zIndex: 1 }];
  doc.sketches!.push({ id: 'loop', kind: 'contour', label: '', comment: '', points: [[100, 100], [160, 100], [160, 160], [100, 160], [100, 100]] });
  const main = stubCanvas();
  const union = stubCanvas();
  const { ctx } = main;
  vi.stubGlobal('document', { createElement: vi.fn().mockReturnValueOnce(main.canvas).mockReturnValueOnce(union.canvas) });
  union.ctx.fill.mockImplementation(() => ({ color: union.ctx.fillStyle, filter: union.ctx.filter }));

  await renderCleanMaskMap(doc, { invert: true, featherPx: 100, includeClosedContours: true, maxPixels: 320 * 240 });
  expect(main.canvas).toMatchObject({ width: 320, height: 240 });
  expect(union.canvas).toMatchObject({ width: 320, height: 240 });
  expect(union.ctx.scale).toHaveBeenCalledExactlyOnceWith(0.5, 0.5);
  expect(ctx.fillRect.mock.results.map(({ value }) => value)).toEqual([{ color: '#ffffff', filter: 'none' }]);
  expect(union.ctx.fillRect.mock.results.map(({ value }) => value)).toEqual([{ color: '#000000', filter: 'none' }]);
  expect(union.ctx.moveTo.mock.calls).toEqual([[100, 100]]);
  expect(union.ctx.closePath).toHaveBeenCalledOnce();
  expect(union.ctx.fill.mock.results[0].value).toEqual({ color: '#000000', filter: 'none' });
  expect(ctx.setTransform).toHaveBeenCalledExactlyOnceWith(1, 0, 0, 1, 0, 0);
  expect(ctx.drawImage).toHaveBeenCalledExactlyOnceWith(union.canvas, 0, 0);
  expect(ctx.drawImage.mock.results[0].value).toBe('blur(32px)');
  expect(ctx.drawImage.mock.invocationCallOrder[0]).toBeGreaterThan(union.ctx.fill.mock.invocationCallOrder[0]);
  expect(ctx.restore.mock.invocationCallOrder[0]).toBeGreaterThan(ctx.drawImage.mock.invocationCallOrder[0]);
});

it('缺少合成接口时直接使用按输出比例换算的羽化半径', async () => {
  const doc = sketchDocument();
  doc.draftElements = [{ id: 'shape', kind: 'subject', label: '', caption: '', bbox: [10, 20, 50, 60], locked: false, zIndex: 1 }];
  const { ctx } = stubCanvas();
  Object.defineProperty(ctx, 'drawImage', { value: undefined });

  await renderCleanMaskMap(doc, { featherPx: 16, maxPixels: 320 * 240 });
  expect(ctx.fillRect.mock.results[1].value).toEqual({ color: '#ffffff', filter: 'blur(8px)' });
});

it('滤镜属性不可写时仍可导出遮罩', async () => {
  const doc = sketchDocument();
  doc.mode = 'critique';
  doc.critique.items = [{ id: 'fix', op: 'fix', status: 'open', label: '主体', comment: '', actualBbox: [10, 20, 50, 60] }];
  const { ctx, png, dataUrl } = stubCanvas();
  Object.defineProperty(ctx, 'drawImage', { value: undefined });
  Object.defineProperty(ctx, 'filter', { writable: false });

  expect(await renderCleanMaskMap(doc, { featherPx: 16 })).toEqual({ blob: png, dataUrl });
  expect(ctx.fillRect.mock.results.map(({ value }) => value)).toEqual([
    { color: '#000000', filter: 'none' }, { color: '#ffffff', filter: 'none' },
  ]);
  expect(ctx.save).toHaveBeenCalledOnce();
  expect(ctx.restore).toHaveBeenCalledOnce();
});
