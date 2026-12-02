import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { facingYawShortLabel, createInitialDocument, type AtelierBoardDocument } from '../../core/schema';
import { colors, GRID, vectorColors, horizonColor, sketchColors } from '../geometry';
import { renderAnnotatedSnapshot, renderReferenceSheet } from '../snapshot';
import { buildSemanticContext } from '../../core/semantic-lens';
import { Stage } from '../Stage';

afterEach(() => vi.unstubAllGlobals());

it('实时快照按像素预算缩小输出，且沿用画板逻辑坐标', async () => {
  const doc = createInitialDocument();
  doc.mode = 'critique';
  doc.canvas = { width: 4096, height: 4096, gridMultiple: 16 };
  const { ctx, createElement } = stubReferenceCanvas();
  await renderAnnotatedSnapshot(doc, { maxPixels: 4 * 1024 * 1024 });
  expect(createElement.mock.results[0].value).toMatchObject({ width: 2048, height: 2048 });
  expect(ctx.scale).toHaveBeenNthCalledWith(1, 0.5, 0.5);
  expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 4096, 4096);
});

it('标注 PNG 和语义稿使用相同的整数色板占比', async () => {
  const doc = createInitialDocument();
  doc.canvas = { width: 600, height: 300, gridMultiple: 16 };
  doc.palette = { swatches: [
    { hex: '#FFFFFF', role: 'dominant', weight: 10 },
    { hex: '#888888', role: 'secondary', weight: 10 },
    { hex: '#111111', role: 'accent', weight: 10 },
  ] };
  const { ctx } = stubReferenceCanvas();
  await renderAnnotatedSnapshot(doc, { showGrid: false });
  const semantic = buildSemanticContext(doc);
  expect(ctx.fillRect.mock.calls.filter(([, y]) => y === 300)).toEqual([
    [0, 300, 204, 28], [204, 300, 198, 28], [402, 300, 198, 28],
  ]);
  for (const [hex, percent] of [['#FFFFFF', 34], ['#888888', 33], ['#111111', 33]]) {
    expect(semantic).toContain('(' + hex + ', ' + percent + '%)');
    expect(ctx.fillText).toHaveBeenCalledWith(hex + ' · ' + percent + '%', expect.any(Number), expect.any(Number));
  }
});

it.each([2, 8])('宽度为 %d 的窄画布仍绘制每个色块', async width => {
  const doc = createInitialDocument();
  doc.canvas = { width, height: 50, gridMultiple: 16 };
  doc.palette = { swatches: [
    { hex: '#FFFFFF', role: 'dominant', weight: 100 },
    { hex: '#888888', role: 'secondary', weight: 1 },
    { hex: '#111111', role: 'accent', weight: 1 },
  ] };
  const { ctx, createElement } = stubReferenceCanvas();
  await renderAnnotatedSnapshot(doc, { showGrid: false });
  const stripWidth = Math.max(3, width);
  expect(createElement.mock.results[0].value.width).toBe(stripWidth);
  expect(ctx.fillRect.mock.calls.filter(([, y]) => y === 50)).toEqual([
    [0, 50, stripWidth - 2, 28], [stripWidth - 2, 50, 1, 28], [stripWidth - 1, 50, 1, 28],
  ]);
});


it.each([
  { swatches: undefined },
  { swatches: [] },
  { swatches: [{ hex: '#FFFFFF', role: 'dominant' }, { hex: '#111111', role: 'accent' }] },
] as const)('仅在存在色块时追加色条（%j）', async ({ swatches }) => {
    const doc = createInitialDocument();
    doc.mode = 'critique';
    doc.canvas = { width: 400, height: 800, gridMultiple: 16 };
    doc.critique.suggestions = [{ id: 'pending', op: 'fix', label: '待审核', comment: '', actualBbox: [0, 0, 100, 100] }];
    if (swatches) doc.palette = { swatches: [...swatches] };
    const { ctx, createElement } = stubReferenceCanvas();
    await renderAnnotatedSnapshot(doc, { showGrid: false });
    expect(createElement.mock.results[0].value).toMatchObject({ width: 400, height: swatches?.length ? 836 : 800 });
    expect(ctx.fillRect.mock.calls.filter(([, y]) => y === 800)).toEqual(swatches?.length
      ? [[0, 800, 200, 36], [200, 800, 200, 36]] : []);
    expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual(swatches?.length
      ? ['#FFFFFF · 50%', '#111111 · 50%'] : []);
  },
);

it('舞台与标注 PNG 的草图徽章使用相同尺寸和避让位置', async () => {
  const doc = createInitialDocument(undefined, 'zh');
  doc.canvas = { ...doc.canvas, width: 1440, height: 1440 };
  doc.vectors = [{ id: 'direction', kind: 'direction', label: '', comment: '', from: [50, 100], to: [150, 100] }];
  doc.sketches = [
    { id: 's1', kind: 'flow', points: [[100, 100], [110, 120]], label: '', comment: '' },
    { id: 's2', kind: 'contour', points: [[100, 100], [120, 110]], label: '', comment: '' },
  ];
  const { ctx } = stubReferenceCanvas();
  await renderAnnotatedSnapshot(doc, { locale: 'zh', showGrid: false });
  const svg = renderToStaticMarkup(createElement(Stage, {
    doc, tool: 'select', selected: null, snap: false, showGrid: false, ghostOpacity: 0,
    onSelect() {}, onCreate() {}, onEdit() {}, onCreateVector() {}, onEditVector() {}, onImage() {},
  }));
  const positions = ctx.translate.mock.calls.slice(-2);
  const scales = ctx.scale.mock.calls.slice(-2);
  expect(positions[0]).not.toEqual(positions[1]);
  positions.forEach(([x, y], index) => {
    const [scale] = scales[index];
    expect(svg).toContain(`<rect x="${x}" y="${y}" width="${28 * scale}" height="${22 * scale}"`);
    expect(svg).toContain(`<text x="${x + 6 * scale}" y="${y + 15 * scale}" font-size="${12 * scale}" font-weight="700" fill="#171821">S${index + 1}</text>`);
  });
});

it.each(['draft', 'critique'] as const)('在 %s 标注图中烘焙三种箭头和独立编号', async mode => {
  const doc: AtelierBoardDocument = {
    ...createInitialDocument(),
    mode,
    canvas: { width: 320, height: 240, gridMultiple: 16 },
    draftElements: [{ id: 'subject', kind: 'subject', label: '主体', caption: '', bbox: [150, 100, 210, 140], zIndex: 0, locked: false }],
    vectors: [
      { id: 'light', kind: 'light', label: '', comment: '', from: [90, 80], to: [210, 120] },
      { id: 'gaze', kind: 'gaze', label: '', comment: '', from: [30, 130], to: [90, 190] },
      { id: 'direction', kind: 'direction', label: '', comment: '', from: [90, 205], to: [230, 170], depthHint: 'toward-camera' },
    ],
    critique: { round: 1, globalNote: '', items: [
      { id: 'fix', op: 'fix', status: 'open', label: '主体', comment: '', actualBbox: [150, 100, 210, 140] },
    ] },
  };
  const ctx = {
    strokeStyle: '', lineWidth: 0, dash: [] as number[],
    fillRect: vi.fn(), createPattern: vi.fn(), strokeRect: vi.fn(),
    save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(),
    beginPath: vi.fn(), closePath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(), rotate: vi.fn(),
    arc: vi.fn(), fill: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillText: vi.fn(),
    setLineDash(dash: number[]) { this.dash = dash; },
    stroke: vi.fn(function (this: { strokeStyle: string; lineWidth: number; dash: number[] }) {
      return { color: this.strokeStyle, width: this.lineWidth, dash: this.dash };
    }),
  };
  const blob = new Blob([], { type: 'image/png' });
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ctx, toBlob: (callback: BlobCallback) => callback(blob), toDataURL: () => 'data:image/png;base64,',
  }) });

  expect((await renderAnnotatedSnapshot(doc, { showGrid: false })).blob).toBe(blob);
  const strokes = ctx.stroke.mock.results.map(result => result.value);
  expect(strokes.map(stroke => stroke.color)).toEqual([
    vectorColors.light, vectorColors.light, vectorColors.gaze, vectorColors.gaze,
    vectorColors.direction, vectorColors.direction, vectorColors.direction,
  ]);
  expect(strokes[0].width).toBeGreaterThan(strokes[1].width);
  expect(strokes[2].dash).toHaveLength(2);
  expect(strokes[4].width).toBeGreaterThan(strokes[2].width);
  expect(ctx.arc.mock.calls.map(([x, y]) => [x, y])).toEqual([[90, 80], [230, 170], [230, 170]]);
  expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual([
    mode === 'draft' ? '#1' : '#1 FIX', '主体', 'V1', '主光', 'V2', '视线', 'V3', '指向',
  ]);
  const [[boxX, boxY], [arrowX, arrowY]] = ctx.translate.mock.calls;
  const [boxWidth, , arrowWidth] = ctx.fillRect.mock.calls
    .filter(([, , , height]) => height === 22).map(([, , width]) => width);
  expect(arrowX >= boxX + boxWidth || arrowX + arrowWidth <= boxX || Math.abs(arrowY - boxY) >= 22).toBe(true);
});

function referenceFixture(): AtelierBoardDocument {
  const doc = createInitialDocument();
  const references = ['A', 'B', 'C'].map(code => ({
    id: code, code, name: `${code}.png`, imageDataUrl: `data:image/png;base64,${code}`, naturalWidth: 400, naturalHeight: 200,
  }));
  return {
    ...doc, references,
    draftElements: references.map((asset, index) => ({
      id: `layer-${asset.id}`, kind: 'subject', label: asset.name, caption: '', locked: false,
      zIndex: index, bbox: [index * 200, 0, index * 200 + 180, 90],
      reference: {
        assetId: asset.id, role: (['background', 'character', 'lighting'] as const)[index],
        cropBbox: [50, 20, 250, 120], opacity: index === 1 ? 0.5 : 1, visible: index !== 2,
        sourceVector: index === 2 ? { kind: 'light', from: [40, 20], to: [180, 100] } : undefined,
      },
    })),
  };
}

function stubReferenceCanvas() {
  const png = new Blob([], { type: 'image/png' });
  const ctx = {
    globalAlpha: 1,
    fillRect: vi.fn(), createPattern: vi.fn(), strokeStyle: '',
    strokeRect: vi.fn(function (this: { strokeStyle: string }) { return this.strokeStyle; }),
    save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(),
    beginPath: vi.fn(), closePath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(), rotate: vi.fn(),
    arc: vi.fn(), fill: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillText: vi.fn(), stroke: vi.fn(function (this: { strokeStyle: string; lineWidth: number; globalAlpha: number }) { return [this.strokeStyle, this.lineWidth, this.globalAlpha]; }), setLineDash: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 12 }),
    drawImage: vi.fn(function (this: { globalAlpha: number }, image: { src: string }, ...coordinates: number[]) {
      return { src: image.src, coordinates, alpha: this.globalAlpha };
    }),
  };
  const createElement = vi.fn(() => ({
    width: 0, height: 0,
    getContext: () => ctx, toBlob: (callback: BlobCallback) => callback(png), toDataURL: () => 'data:image/png;base64,AA==',
  }));
  vi.stubGlobal('document', { createElement });
  vi.stubGlobal('Image', class {
    src = '';
    naturalWidth = 320;
    naturalHeight = 240;
    async decode() {}
  });
  return { ctx, createElement, png };
}

it('主画布按坐标、栈顺序和透明度绘制贴片，隐藏层不占编号徽章位置', async () => {
  const doc = referenceFixture();
  const { ctx } = stubReferenceCanvas();
  await renderAnnotatedSnapshot(doc, { showGrid: false });
  expect(ctx.drawImage.mock.results.map(({ value }) => value)).toEqual([
    { src: doc.references?.[0].imageDataUrl, coordinates: [50, 20, 200, 100, 0, 0, 180, 90], alpha: 1 },
    { src: doc.references?.[1].imageDataUrl, coordinates: [50, 20, 200, 100, 200, 0, 180, 90], alpha: 0.5 },
  ]);
  expect(ctx.strokeRect).toHaveBeenCalledTimes(2);
  expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual(['#1', '[Ref A] A.png', '#2', '[Ref B] B.png']);
});


function critiqueReferenceFixture(): AtelierBoardDocument {
  const doc = referenceFixture();
  doc.mode = 'critique';
  doc.canvas = { width: 320, height: 240, gridMultiple: 16 };
  doc.critique.imageDataUrl = 'data:image/png;base64,base';
  doc.critique.items = [
    { id: 'visible', op: 'fix', status: 'open', label: '取用主体', comment: '', actualBbox: [60, 32, 180, 92],
      reference: { assetId: 'A', role: 'none', visible: true, opacity: 0.65, cropBbox: [20, 10, 140, 70] } },
    { id: 'hidden', op: 'add', status: 'open', label: '隐藏参考', comment: '', actualBbox: [190, 110, 290, 160],
      reference: { assetId: 'C', role: 'lighting', visible: false, opacity: 1, cropBbox: [10, 20, 210, 120] }, referenceAssetId: 'C' },
    { id: 'resolved', op: 'lock', status: 'resolved', label: '已解决参考', comment: '', actualBbox: [120, 128, 160, 188],
      reference: { assetId: 'B', role: 'pose', visible: true, opacity: 0.5, cropBbox: [0, 0, 50, 75] }, referenceAssetId: 'B' },
  ];
  return doc;
}

it('评审标注图只在底图上绘制可见的待解决贴片并保留隐藏贴片的标注框', async () => {
  const doc = critiqueReferenceFixture();
  const { ctx } = stubReferenceCanvas();
  await renderAnnotatedSnapshot(doc, { showGrid: false });
  expect(ctx.drawImage.mock.results.map(({ value }) => value)).toEqual([
    { src: doc.critique.imageDataUrl, coordinates: [0, 0, 320, 240], alpha: 1 },
    { src: doc.references?.[0].imageDataUrl, coordinates: [20, 10, 120, 60, 60, 32, 120, 60], alpha: 0.65 },
  ]);
  expect(ctx.strokeRect.mock.calls).toEqual([[60, 32, 120, 60], [190, 110, 100, 50]]);
  expect(ctx.fillRect).not.toHaveBeenCalledWith(60, 32, 120, 60);
  expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual([
    '#1 FIX', '[Ref A] 取用主体', '#2 ADD', '[Ref C] 隐藏参考',
  ]);
});

it.each(['draft', 'critique'] as const)('在 %s 导出中旋转贴片与框线并保持徽章水平', async mode => {
  const doc = mode === 'draft' ? referenceFixture() : critiqueReferenceFixture();
  const { ctx } = stubReferenceCanvas();
  let angle = 0;
  const savedAngles: number[] = [];
  ctx.save.mockImplementation(() => { savedAngles.push(angle); });
  ctx.restore.mockImplementation(() => { angle = savedAngles.pop() ?? 0; });
  const rotate = vi.fn((radians: number) => { angle += radians; });
  Object.assign(ctx, { rotate });
  const drawnAngles: number[] = [];
  const badgeAngles: number[] = [];
  ctx.drawImage.mockImplementation(function (image: { src: string }, ...coordinates: number[]) {
    drawnAngles.push(angle);
    return { src: image.src, coordinates, alpha: 1 };
  });
  ctx.strokeRect.mockImplementation(() => String(angle));
  ctx.fillText.mockImplementation(() => { badgeAngles.push(angle); });

  if (mode === 'draft') {
    doc.draftElements[0].rotation = 45;
    doc.draftElements[0].kind = 'text';
    doc.draftElements[0].text = 'Tilt';
  } else {
    Object.assign(doc.critique.items[0], { actualRotation: 45, op: 'move', targetBbox: [80, 40, 200, 100], targetRotation: -30 });
  }
  await renderAnnotatedSnapshot(doc, { showGrid: false });

  expect(rotate.mock.calls.map(([radians]) => radians)).toEqual(mode === 'draft'
    ? [Math.PI / 4, Math.PI / 4, Math.PI / 4]
    : [Math.PI / 4, Math.PI / 4, -Math.PI / 6]);
  expect(drawnAngles).toContain(Math.PI / 4);
  expect(ctx.strokeRect.mock.results.map(result => Number(result.value))).toContain(Math.PI / 4);
  expect(badgeAngles).toEqual(mode === 'draft' ? [Math.PI / 4, 0, 0, 0, 0] : [0, 0, 0, 0]);
});

it('评审舞台在框线下绘制贴片，按选中状态提示隐藏参考或淡化已解决贴片', () => {
  const doc = critiqueReferenceFixture();
  const onAction = vi.fn();
  const render = (id: string) => renderToStaticMarkup(createElement(Stage, {
    doc, selected: { kind: 'item', id }, tool: 'select', snap: false, showGrid: false, ghostOpacity: 0,
    onSelect: onAction, onCreate: onAction, onEdit: onAction, onCreateVector: onAction, onEditVector: onAction, onImage: onAction,
  }));

  const refHref = (index: number) => 'href="' + doc.references?.[index].imageDataUrl + '"';
  const selectedHidden = render('hidden');
  const patch = 'opacity="0.65" pointer-events="none"><image ' + refHref(0);
  expect(selectedHidden).toContain(patch);
  expect(selectedHidden.indexOf('href="' + doc.critique.imageDataUrl + '"')).toBeLessThan(selectedHidden.indexOf(patch));
  expect(selectedHidden.indexOf(patch)).toBeLessThan(selectedHidden.indexOf('fill="' + colors.fix + '" fill-opacity="0"'));
  expect(selectedHidden).not.toContain(refHref(2));
  expect(selectedHidden).toMatch(/<rect x="190" y="110"[^>]+stroke-dasharray="[^"]+"/);
  expect(selectedHidden).toContain('参考贴片已隐藏');
  expect(selectedHidden).toContain('[Ref A] 取用主体');

  const selectedResolved = render('resolved');
  expect(selectedResolved).toContain('opacity="0.225" pointer-events="none"><image ' + refHref(1));
});

it.each(['draft', 'critique'] as const)('clips the rotated %s reference and leaves the frame and rotation handle outside the clip', mode => {
  const doc = mode === 'draft' ? referenceFixture() : critiqueReferenceFixture();
  const selected = mode === 'draft' ? doc.draftElements[0].id : doc.critique.items[0].id;
  if (mode === 'draft') doc.draftElements[0].rotation = 45;
  else doc.critique.items[0].actualRotation = 45;
  const transform = mode === 'draft' ? 'rotate(45 90 45)' : 'rotate(45 120 62)';
  const onAction = vi.fn();
  const markup = renderToStaticMarkup(createElement(Stage, {
    doc, selected: { kind: mode === 'draft' ? 'layer' : 'item', id: selected }, tool: 'select', snap: false, showGrid: false, ghostOpacity: 0,
    onSelect: onAction, onCreate: onAction, onEdit: onAction,
    onCreateVector: onAction, onEditVector: onAction, onImage: onAction,
  }));

  const clipId = markup.match(/<clipPath id="([^"]+)"><rect/)?.[1];
  expect(clipId).toBeTruthy();
  expect(markup).toContain(`<g clip-path="url(#${clipId})"><g transform="${transform}"><svg`);
  expect(markup).toContain(`<g transform="${transform}"><rect`);
  expect(markup).toMatch(/<circle [^>]+aria-label="[^"]+" style="cursor:grab"/);
  expect(markup).toMatch(/<g transform="translate\([^"]+\) scale\([^"]+\)" font-size="12"/);
});

it('拼版区分两种画布的裁选编号，省略无维度标签并标出同一贴片的所有箭头', async () => {
  const doc = critiqueReferenceFixture();
  doc.references = doc.references?.slice(0, 1);
  doc.draftElements = doc.draftElements.slice(0, 1);
  const draftClip = doc.draftElements[0].reference!;
  draftClip.role = 'none';
  draftClip.sourceVectors = [
    { kind: 'light', from: [26, 18], to: [130, 42] },
    { kind: 'gaze', from: [39, 100], to: [129, 150] },
  ];
  doc.critique.items = doc.critique.items.slice(0, 1);
  doc.critique.items[0].reference!.sourceVector = { kind: 'direction', from: [200, 60], to: [310, 170], depthHint: 'toward-camera' };
  const { ctx } = stubReferenceCanvas();

  await renderReferenceSheet(doc);
  expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual([
    'Ref A · A.png', '#1', '主光', '视线', 'C#1', '指向',
  ]);
  const cropStrokes = ctx.strokeRect.mock.results.map(({ value }) => value);
  expect(cropStrokes).toHaveLength(4);
  expect(cropStrokes[1]).not.toBe(cropStrokes[3]);
  expect(ctx.stroke).toHaveBeenCalledTimes(7);
});

it.each([[1, 480, 420], [2, 960, 420], [3, 960, 840], [4, 960, 840], [5, 1440, 840], [6, 1440, 840]])(
  '为 %i 张素材生成指定拼版尺寸，并保留隐藏裁区与源图箭头', async (count, width, height) => {
    const doc = referenceFixture();
    const assets = doc.references!;
    const { ctx, createElement, png } = stubReferenceCanvas();
    doc.references = Array.from({ length: count }, (_, index) => assets[index] ?? {
      ...assets[0], id: String(index), code: String.fromCharCode(65 + index),
    });
    expect(await renderReferenceSheet(doc)).toMatchObject({ blob: png, dataUrl: 'data:image/png;base64,AA==' });
    expect(createElement.mock.results[0].value).toMatchObject({ width, height });
    expect(ctx.drawImage).toHaveBeenCalledTimes(count);
    if (count >= 3) {
      expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual(expect.arrayContaining([
        'Ref C · C.png · 打光 · 画布已隐藏', '#3 打光', '主光',
      ]));
      expect(ctx.arc).toHaveBeenCalled();
    }
  },
);

it('没有素材时不创建参考拼版', async () => {
  expect(await renderReferenceSheet(createInitialDocument())).toBeNull();
});

it('在分配画布前拒绝超大画幅', async () => {
  const createElement = vi.fn();
  vi.stubGlobal('document', { createElement });
  const doc = createInitialDocument();
  doc.canvas.width = 8193;
  await expect(renderAnnotatedSnapshot(doc)).rejects.toThrow('画幅宽高');
  expect(createElement).not.toHaveBeenCalled();
});

it('用 GRID 尺寸的平铺小画布绘制网格，并支持无图案接口的画布', async () => {
  const { ctx, createElement } = stubReferenceCanvas();
  const doc = createInitialDocument();
  const pattern = {};
  ctx.createPattern.mockReturnValue(pattern);
  await renderAnnotatedSnapshot(doc);
  expect(ctx.createPattern).toHaveBeenLastCalledWith(
    expect.objectContaining({ width: GRID, height: GRID }), 'repeat',
  );
  expect(ctx.fillRect).toHaveBeenLastCalledWith(0, 0, doc.canvas.width, doc.canvas.height);
  expect(ctx.stroke).not.toHaveBeenCalled();
  expect(createElement).toHaveBeenCalledTimes(3);
  Reflect.deleteProperty(ctx, 'createPattern');
  await renderAnnotatedSnapshot(doc);
  expect(ctx.stroke).toHaveBeenCalledTimes(1);
});

it('renders English vector badges and reference collage labels', async () => {
  const doc = critiqueReferenceFixture();
  doc.locale = 'en';
  doc.vectors = (['light', 'gaze', 'direction'] as const).map((kind, index) => ({
    id: kind, kind, label: '', comment: '', from: [10, 20 + index * 30], to: [100, 40 + index * 30],
  }));
  doc.critique.items[0].reference!.role = 'character';
  const { ctx } = stubReferenceCanvas();
  await renderAnnotatedSnapshot(doc, { showGrid: false });
  expect(ctx.fillText.mock.calls.map(([label]) => label).slice(-6)).toEqual(['V1', 'Key Light', 'V2', 'Gaze', 'V3', 'Direction']);
  ctx.fillText.mockClear();
  await renderReferenceSheet(doc);
  const labels = ctx.fillText.mock.calls.map(([label]) => label);
  expect(labels).toEqual(expect.arrayContaining(['#2 Character', 'Critique #1 Character', 'Key Light']));
  expect(labels.join(' ')).not.toMatch(/\p{Script=Han}/u);
});

it('lets the export locale override the document when decoding fails', async () => {
  const doc = critiqueReferenceFixture();
  const { ctx } = stubReferenceCanvas();
  vi.stubGlobal('Image', class {
    async decode() { throw new Error('cannot decode'); }
  });
  await renderAnnotatedSnapshot(doc, { locale: 'en', showGrid: false });
  expect(ctx.fillText).toHaveBeenCalledWith('Base image decode failed', 160, 120, 320);
  ctx.fillText.mockClear();
  await renderReferenceSheet(doc, { locale: 'en' });
  expect(ctx.fillText).toHaveBeenCalledWith('Source decode failed', 12, 188);
});

it('导出 DEL 的紫色填充、旋转虚线叉和水平徽章', async () => {
  const doc = critiqueReferenceFixture();
  doc.critique.items = [{
    id: 'delete', op: 'remove', label: 'Lamp', comment: '', status: 'open',
    actualBbox: [20, 30, 160, 130], actualRotation: 45, reference: doc.critique.items[0].reference,
  }];
  const { ctx } = stubReferenceCanvas();
  let angle = 0;
  const rotate = vi.fn((radians: number) => { angle = radians; });
  Object.assign(ctx, { rotate });
  ctx.restore.mockImplementation(() => { angle = 0; });
  const badgeAngles: number[] = [];
  ctx.fillText.mockImplementation(() => { badgeAngles.push(angle); });
  ctx.stroke.mockImplementation(() => {
    expect(angle).toBe(Math.PI / 4);
    expect(ctx.strokeStyle).toBe('#c084fc');
    expect(ctx.setLineDash.mock.lastCall?.[0]).toHaveLength(2);
    return [];
  });
  const fills: string[] = [];
  ctx.fillRect.mockImplementation(function (this: { fillStyle: string }) { fills.push(this.fillStyle); });
  await renderAnnotatedSnapshot(doc, { showGrid: false });
  expect(ctx.drawImage.mock.calls.map(([image]) => image.src)).toEqual([doc.critique.imageDataUrl]);
  expect(fills).toContain('#c084fc20');
  expect(ctx.strokeRect.mock.results[0].value).toBe('#c084fc');
  expect(ctx.moveTo.mock.calls).toEqual([[20, 30], [160, 30]]);
  expect(ctx.lineTo.mock.calls).toEqual([[160, 130], [20, 130]]);
  expect(ctx.stroke).toHaveBeenCalledOnce();
  expect(ctx.fillText.mock.calls.some(([label]) => label === '#1 DEL')).toBe(true);
  expect(badgeAngles).toEqual([0, 0]);
});

it('评审舞台在切换为 DEL 时停用贴片，恢复 FIX 时重新显示贴片', () => {
  const doc = critiqueReferenceFixture();
  const item = doc.critique.items[0];
  const onAction = vi.fn();
  const render = () => renderToStaticMarkup(createElement(Stage, {
    doc, selected: { kind: 'item', id: item.id }, tool: 'select', snap: false, showGrid: false, ghostOpacity: 0,
    onSelect: onAction, onCreate: onAction, onEdit: onAction, onCreateVector: onAction, onEditVector: onAction, onImage: onAction,
  }));
  const href = 'href="' + doc.references?.[0].imageDataUrl + '"';

  item.op = 'remove';
  expect(render()).not.toContain(href);
  if (item.reference) item.reference.visible = false;
  expect(render()).not.toContain('参考贴片已隐藏');
  item.op = 'fix';
  if (item.reference) item.reference.visible = true;
  expect(render()).toContain(href);
});


it('高清标注图同步视平线、镜像、主光、草图及人物标记', async () => {
  const doc = referenceFixture();
  doc.camera = { focusElementId: 'layer-A', horizon: { enabled: true, y: 0.6, rollDeg: 5, vanishingPointX: 0.25 } };
  const [first, second] = doc.draftElements;
  first.rotation = 30;
  first.facingYaw = 90;
  first.reference!.flipX = true;
  second.reference!.flipY = true;
  doc.vectors = [
    { id: 'soft', kind: 'light', from: [20, 20], to: [80, 20], lightColor: '#123456', lightQuality: 'soft', label: '', comment: '' },
    { id: 'hard', kind: 'light', from: [20, 50], to: [80, 50], lightQuality: 'hard', label: '', comment: '' },
    { id: 'rim', kind: 'light', from: [20, 70], to: [80, 70], lightColor: '#abcdef', lightQuality: 'rim', label: '', comment: '' },
  ];
  doc.sketches = [
    { id: 'flow', kind: 'flow', points: [[30, 30], [40, 50], [60, 50]], label: '', comment: '' },
    { id: 'contour', kind: 'contour', points: [[30, 30], [40, 70], [60, 70]], label: '', comment: '' },
  ];
  const { ctx, png } = stubReferenceCanvas();
  expect((await renderAnnotatedSnapshot(doc, { locale: 'en', showGrid: false })).blob).toBe(png);
  expect(ctx.scale).toHaveBeenCalledWith(-1, 1);
  expect(ctx.scale).toHaveBeenCalledWith(1, -1);
  expect(ctx.rotate.mock.invocationCallOrder[0]).toBeLessThan(ctx.scale.mock.invocationCallOrder[0]);
  expect(ctx.quadraticCurveTo.mock.calls).toEqual([[40, 50, 60, 50], [40, 70, 60, 70]]);
  const strokes = ctx.stroke.mock.results.map(result => result.value);
  expect(strokes.filter(([color, , alpha]) => color === horizonColor && alpha === 0.16)).toHaveLength(10);
  const soft = strokes.find(([color, , alpha]) => color === '#123456' && alpha === 0.28);
  expect(soft?.[1]).toBeGreaterThan(8);
  expect(strokes.some(([color]) => color === '#fff')).toBe(true);
  expect(strokes.filter(([color]) => color === '#abcdef')).toHaveLength(4);
  expect(strokes.map(([color]) => color)).toEqual(expect.arrayContaining([sketchColors.flow, sketchColors.contour]));
  expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual(expect.arrayContaining([
    'Horizon 60% · 5°', '◎', facingYawShortLabel(90, 'en'), 'S1', 'S2',
  ]));
});
