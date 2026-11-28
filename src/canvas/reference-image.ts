import type { ReferenceAsset } from '../core/schema';

const MAX_REFERENCE_EDGE = 1024;

export async function loadCompressedReferenceFile(file: File): Promise<Omit<ReferenceAsset, 'id' | 'code'>> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, MAX_REFERENCE_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const naturalWidth = Math.max(1, Math.round(image.naturalWidth * scale));
    const naturalHeight = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = naturalWidth;
    canvas.height = naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法处理参考图');
    context.drawImage(image, 0, 0, naturalWidth, naturalHeight);

    // 保留抠图的透明区域，不透明图片使用 JPEG 控制存档体积。
    const pixels = file.type === 'image/jpeg' ? undefined : context.getImageData(0, 0, naturalWidth, naturalHeight).data;
    const transparent = pixels?.some((value, index) => index % 4 === 3 && value < 255);
    const imageDataUrl = transparent ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85);
    return { name: file.name || '参考图', imageDataUrl, naturalWidth, naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}
