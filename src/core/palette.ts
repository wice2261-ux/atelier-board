import {
  isValidHexColor, MAX_PALETTE_SWATCHES, type BoardLocale, type BoardPalette, type PaletteSwatch,
} from './schema';

type RGB = [number, number, number];
type Localized = Record<BoardLocale, string>;

export function normalizeHexColor(hex: string): string | undefined {
  return isValidHexColor(hex) ? hex.toUpperCase() : undefined;
}

export function hexToRgb(hex: string): RGB | undefined {
  if (!normalizeHexColor(hex)) return undefined;
  return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)) as RGB;
}

const hues: Localized[] = [
  { zh: '红', en: 'red' }, { zh: '橙', en: 'orange' }, { zh: '黄', en: 'yellow' },
  { zh: '黄绿', en: 'yellow-green' }, { zh: '绿', en: 'green' }, { zh: '青绿', en: 'teal' },
  { zh: '青', en: 'cyan' }, { zh: '天蓝', en: 'sky blue' }, { zh: '靛蓝', en: 'indigo' },
  { zh: '紫', en: 'violet' }, { zh: '品红', en: 'magenta' }, { zh: '玫红', en: 'rose' },
];
const neutralTones: Localized[] = [
  { zh: '纯黑', en: 'pure black' }, { zh: '炭灰', en: 'charcoal gray' }, { zh: '中灰', en: 'medium gray' },
  { zh: '浅灰', en: 'light gray' }, { zh: '纯白', en: 'pure white' },
];

export function describeHexColor(hex: string, locale: BoardLocale): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const [r, g, b] = rgb.map(channel => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (min + max) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  const hue = delta === 0 ? 0 : (60 * (max === r ? (g - b) / delta
    : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta) + 360) % 360;
  if (lightness > 0.88 && hue >= 25 && hue <= 70 && delta > 0 && delta <= 0.16) {
    return locale === 'zh' ? '米白' : 'off-white';
  }
  if (lightness <= 0.025 || lightness >= 0.98 || saturation < 0.12) {
    const index = lightness <= 0.025 ? 0 : lightness < 0.3 ? 1 : lightness < 0.67 ? 2 : lightness < 0.98 ? 3 : 4;
    return neutralTones[index][locale];
  }
  const hueIndex = [16, 46, 76, 106, 151, 176, 196, 211, 256, 286, 316, 346].findIndex(end => hue < end);
  const color = hues[Math.max(0, hueIndex)][locale];
  const modifier = lightness < 0.32 ? { zh: '深', en: 'deep' }
    : lightness > 0.74 ? { zh: '浅', en: 'light' }
    : saturation < 0.38 ? { zh: '灰调', en: 'muted' }
    : hue >= 16 && hue < 46 && saturation >= 0.65 ? { zh: '暖', en: 'warm' }
    : saturation > 0.78 ? { zh: '鲜', en: 'vivid' } : { zh: '', en: '' };
  if (locale === 'en') return [modifier.en, color].filter(Boolean).join(' ');
  return modifier.zh + color + (color.endsWith('蓝') || (color === '橙' && modifier.zh === '暖') ? '' : '色');
}

function swatchRole(index: number, count: number): PaletteSwatch['role'] {
  if (index === 0) return 'dominant';
  return count > 2 && index <= 2 ? 'secondary' : 'accent';
}

function preset(id: string, zh: string, en: string, key: BoardPalette['key'],
  saturation: BoardPalette['saturation'], colors: [string, number][]) {
  const swatches = colors.map(([hex, weight], index) => ({
    hex, weight, role: index === colors.length - 1 ? 'accent' as const : swatchRole(index, colors.length),
  }));
  return { id, name: { zh, en }, palette: { key, saturation, swatches } };
}

export const PALETTE_PRESETS = [
  preset('teal-orange', '青橙电影感', 'Cinematic Teal & Orange', 'low-key', 'natural',
    [['#164A54', 55], ['#437983', 25], ['#ED8A4A', 20]]),
  preset('morandi', '莫兰迪低饱和', 'Muted Morandi', 'mid-key', 'muted',
    [['#B7AA9F', 50], ['#8B9A90', 35], ['#A87979', 15]]),
  preset('cyber-neon', '赛博霓虹', 'Cyber Neon', 'low-key', 'vibrant',
    [['#19152F', 60], ['#00E5F2', 25], ['#F72BA1', 15]]),
  preset('golden-dusk', '暖金黄昏', 'Golden Dusk', 'chiaroscuro', 'natural',
    [['#353A59', 45], ['#C37B59', 35], ['#F7CC81', 20]]),
  preset('ink-vermilion', '水墨朱砂', 'Ink & Vermilion', 'chiaroscuro', 'muted',
    [['#EEE7DA', 60], ['#292929', 33], ['#B83D32', 7]]),
  preset('airy-high-key', '清透高调', 'Airy High Key', 'high-key', 'natural',
    [['#F9F6EF', 60], ['#CADDE6', 30], ['#EABFAF', 10]]),
];

interface ColorSample { rgb: RGB; count: number }

function channelRange(samples: ColorSample[]): { channel: number; range: number } {
  const low = [255, 255, 255];
  const high = [0, 0, 0];
  for (const { rgb } of samples) {
    rgb.forEach((value, index) => {
      low[index] = Math.min(low[index], value);
      high[index] = Math.max(high[index], value);
    });
  }
  const ranges = high.map((value, index) => value - low[index]);
  const range = Math.max(...ranges);
  return { channel: ranges.indexOf(range), range };
}

function combine(samples: ColorSample[]): ColorSample {
  const count = samples.reduce((sum, sample) => sum + sample.count, 0);
  const rgb = [0, 1, 2].map(channel =>
    samples.reduce((sum, sample) => sum + sample.rgb[channel] * sample.count, 0) / count) as RGB;
  return { rgb, count };
}

function normalizePercentages(values: number[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  const quotas = values.map(value => 100 * value / total);
  const percentages = quotas.map(quota => Math.max(1, Math.floor(quota)));
  let remainder = 100 - percentages.reduce((sum, value) => sum + value, 0);
  while (remainder !== 0) {
    const step = Math.sign(remainder);
    const errors = percentages.map((value, index) => step < 0 && value === 1 ? -Infinity : step * (quotas[index] - value));
    percentages[errors.indexOf(Math.max(...errors))] += step;
    remainder -= step;
  }
  return percentages;
}

export function resolveSwatchPercentages(swatches: PaletteSwatch[]): number[] {
  if (!swatches.length) return [];
  const defaultWeight = 100 / swatches.length;
  return normalizePercentages(swatches.map(swatch => swatch.weight ?? defaultWeight));
}

export function extractPaletteFromRgba(pixels: Uint8ClampedArray, width: number, height: number,
  maxColors = MAX_PALETTE_SWATCHES): PaletteSwatch[] {
  const length = width * height * 4;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0
    || !Number.isSafeInteger(length) || pixels.length !== length
    || !Number.isFinite(maxColors) || maxColors < 1) return [];
  const limit = Math.min(Math.floor(maxColors), MAX_PALETTE_SWATCHES);
  const histogram = new Map<number, ColorSample>();
  for (let offset = 0; offset < length; offset += 4) {
    if (pixels[offset + 3] < 128) continue;
    const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const sample = histogram.get(key);
    if (!sample) histogram.set(key, { rgb: [r, g, b], count: 1 });
    else {
      sample.count++;
      sample.rgb[0] += (r - sample.rgb[0]) / sample.count;
      sample.rgb[1] += (g - sample.rgb[1]) / sample.count;
      sample.rgb[2] += (b - sample.rgb[2]) / sample.count;
    }
  }
  if (!histogram.size) return [];
  const bins = [[...histogram.values()]];
  while (bins.length < limit) {
    const ranges = bins.map(channelRange);
    const widest = Math.max(...ranges.map(entry => entry.range));
    if (widest === 0) break;
    const index = ranges.findIndex(entry => entry.range === widest);
    const channel = ranges[index].channel;
    const sorted = bins[index].sort((a, b) => a.rgb[channel] - b.rgb[channel]);
    const median = sorted.reduce((sum, sample) => sum + sample.count, 0) / 2;
    let split = 1;
    let count = sorted[0].count;
    while (count < median && split < sorted.length - 1) count += sorted[split++].count;
    bins.splice(index, 1, sorted.slice(0, split), sorted.slice(split));
  }
  const colors: ColorSample[] = [];
  for (const sample of bins.map(combine).sort((a, b) => b.count - a.count)) {
    const index = colors.findIndex(color => Math.hypot(...color.rgb.map((value, i) => value - sample.rgb[i])) <= 32);
    if (index < 0) colors.push(sample);
    else colors[index] = combine([colors[index], sample]);
  }
  colors.sort((a, b) => b.count - a.count);
  const weights = normalizePercentages(colors.map(({ count }) => count));
  return colors.map(({ rgb }, index) => ({
    hex: '#' + rgb.map(value => Math.round(value).toString(16).padStart(2, '0')).join('').toUpperCase(),
    weight: weights[index], role: swatchRole(index, colors.length),
  }));
}
