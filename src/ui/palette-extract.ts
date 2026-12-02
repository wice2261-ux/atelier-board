import { extractPaletteFromRgba } from '../core/palette';
import type { PaletteSwatch } from '../core/schema';

export async function extractPaletteFromImageDataUrl(dataUrl: string, maxColors = 5): Promise<PaletteSwatch[]> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const source = new Image();
    const finish = (loaded: boolean) => {
      clearTimeout(timeout);
      source.onload = source.onerror = null;
      if (loaded) resolve(source);
      else reject(new Error());
    };
    const timeout = setTimeout(() => finish(false), 8000);
    source.onload = () => finish(true);
    source.onerror = () => finish(false);
    source.src = dataUrl;
  });
  if (image.naturalWidth <= 0 || image.naturalHeight <= 0) throw new Error();
  const scale = Math.min(1, 64 / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error();
  ctx.drawImage(image, 0, 0, width, height);
  return extractPaletteFromRgba(ctx.getImageData(0, 0, width, height).data, width, height, maxColors);
}
