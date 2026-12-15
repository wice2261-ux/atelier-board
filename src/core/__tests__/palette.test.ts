import { describe, expect, it } from 'vitest';
import { describeHexColor, extractPaletteFromRgba, hexToRgb, normalizeHexColor, PALETTE_PRESETS, resolveSwatchPercentages } from '../palette';
import { createInitialDocument, hasActivePalette, isValidSwatchWeight, type DraftOutputIntent } from '../schema';
import { buildSemanticContext } from '../semantic-lens';

describe('色调盘', () => {
  it('校验六位 HEX 并解码 RGB', () => {
    expect(normalizeHexColor('#a12b0f')).toBe('#A12B0F');
    expect(hexToRgb('#a12b0f')).toEqual([161, 43, 15]);
    for (const color of ['a12b0f', '#abc', '#a12b0g', '#a12b0f\n']) {
      expect(normalizeHexColor(color)).toBeUndefined();
      expect(hexToRgb(color)).toBeUndefined();
    }
  });

  it.each([
    ['#1E3A5F', '深靛蓝', 'deep indigo'], ['#E87A3E', '暖橙', 'warm orange'],
    ['#FAF4E6', '米白', 'off-white'], ['#FFFFFF', '纯白', 'pure white'],
    ['#D0D0D0', '浅灰', 'light gray'], ['#808080', '中灰', 'medium gray'],
    ['#333333', '炭灰', 'charcoal gray'], ['#000000', '纯黑', 'pure black'],
  ])('为 %s 生成自然色名', (hex, zh, en) => {
    expect(describeHexColor(hex, 'zh')).toBe(zh);
    expect(describeHexColor(hex, 'en')).toBe(en);
  });

  it('预设均提供有效色值、角色和完整占比', () => {
    expect(PALETTE_PRESETS.length).toBeGreaterThanOrEqual(6);
    expect(new Set(PALETTE_PRESETS.map(({ id }) => id)).size).toBe(PALETTE_PRESETS.length);
    for (const { name, palette } of PALETTE_PRESETS) {
      expect(name.zh && name.en && palette.key && palette.saturation).toBeTruthy();
      expect(hasActivePalette(palette)).toBe(true);
      expect(palette.swatches.length).toBeGreaterThanOrEqual(3);
      expect(palette.swatches.length).toBeLessThanOrEqual(5);
      expect(palette.swatches.reduce((sum, swatch) => sum + swatch.weight, 0)).toBe(100);
      for (const { hex, weight } of palette.swatches) {
        expect(normalizeHexColor(hex)).toBe(hex);
        expect(isValidSwatchWeight(weight)).toBe(true);
      }
    }
    expect(hasActivePalette({ key: 'auto', saturation: 'auto', swatches: [] })).toBe(false);
    expect(hasActivePalette({ key: 'high-key', swatches: [] })).toBe(true);
  });

  it('忽略透明像素并精确保留单色', () => {
    expect(extractPaletteFromRgba(Uint8ClampedArray.of(255, 0, 0, 127), 1, 1)).toEqual([]);
    expect(extractPaletteFromRgba(Uint8ClampedArray.of(100, 23, 83, 128, 255, 0, 0, 127), 2, 1))
      .toEqual([{ hex: '#641753', role: 'dominant', weight: 100 }]);
  });

  it('拒绝缺失、多余和尺寸不安全的 RGBA 数据', () => {
    const pixel = Uint8ClampedArray.of(255, 0, 0, 255);
    expect(extractPaletteFromRgba(pixel, 2, 1)).toEqual([]);
    expect(extractPaletteFromRgba(Uint8ClampedArray.of(...pixel, 255), 1, 1)).toEqual([]);
    expect(extractPaletteFromRgba(pixel, Number.MAX_SAFE_INTEGER, 1)).toEqual([]);
  });

  it('按最大余数分配整数占比并为小权重保留至少百分之一', () => {
    const swatches = [
      { hex: '#101010', role: 'dominant' as const },
      { hex: '#808080', role: 'secondary' as const },
      { hex: '#FF0000', role: 'accent' as const },
    ];
    expect(resolveSwatchPercentages([])).toEqual([]);
    expect(resolveSwatchPercentages(swatches)).toEqual([34, 33, 33]);
    expect(resolveSwatchPercentages(swatches.map((swatch, index) => ({
      ...swatch, weight: index === 0 ? 100 : 1,
    })))).toEqual([98, 1, 1]);
  });

  it('语义稿省略全无权重的色板占比', () => {
    const doc = createInitialDocument();
    doc.palette = { swatches: [{ hex: '#FF0000', role: 'accent' }, { hex: '#FFFFFF', role: 'dominant' }] };
    for (const locale of ['zh', 'en'] as const) {
      expect(buildSemanticContext(doc, locale)).toContain('(#FF0000)');
    }
  });

  it('合并近似色并按覆盖量分配颜色和占比', () => {
    const pixels = Uint8ClampedArray.of(255, 0, 0, 255, 247, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255);
    expect(extractPaletteFromRgba(pixels, 4, 1)).toEqual([
      { hex: '#FC0000', role: 'dominant', weight: 75 }, { hex: '#0000FF', role: 'accent', weight: 25 },
    ]);
    expect(extractPaletteFromRgba(pixels, 4, 1, 1)).toHaveLength(1);
  });

  it('为极少量颜色保留至少百分之一且总和为一百', () => {
    const pixels = new Uint8ClampedArray(403 * 4);
    for (let index = 0; index < 400; index++) pixels.set([255, 0, 0, 255], index * 4);
    pixels.set([0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255], 1600);
    const swatches = extractPaletteFromRgba(pixels, 403, 1);
    expect(swatches.map(({ weight }) => weight)).toEqual([97, 1, 1, 1]);
    expect(swatches.map(({ role }) => role)).toEqual(['dominant', 'secondary', 'secondary', 'accent']);
  });

  it.each<DraftOutputIntent>(['spatial-discussion', 'moss-layout-json', 'regional-area'])(
    '在 %s 语义稿输出双语色调和色样', outputIntent => {
      const doc = createInitialDocument();
      doc.outputIntent = outputIntent;
      doc.palette = { key: 'low-key', saturation: 'muted', swatches: [
        { hex: '#1E3A5F', role: 'dominant', weight: 60, name: '  ' },
        { hex: '#E87A3E', role: 'accent', name: ' Copper ' },
      ] };
      const zh = buildSemanticContext(doc, 'zh');
      const en = buildSemanticContext(doc, 'en');
      expect(zh).toContain('### 色彩与明度基调');
      expect(zh).toContain('明度影调：低调');
      expect(zh).toContain('主色：深靛蓝 (#1E3A5F, 55%)');
      expect(en).toContain('### Color Palette & Value');
      expect(en).toContain('Saturation: Muted');
      expect(en).toContain('Accent: Copper (#E87A3E, 45%)');
    },
  );
});

it('韩语色名与预设', () => {
  expect(describeHexColor('#FF0000', 'ko')).toBe('선명한 빨간색');
  expect(PALETTE_PRESETS.every(p => /[가-힣]/.test(p.name.ko))).toBe(true);
});
