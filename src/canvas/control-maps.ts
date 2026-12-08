import { collectMaskGeometry, collectSketchStrokes, type CleanMaskOptions, type CleanSketchOptions } from '../core/control-maps';
import { canvasSizeError, isValidCanvasSize, normalizeRotation, resolveBoardLocale, type AtelierBoardDocument, type BoardLocale } from '../core/schema';
import { annotationBadgeUnit, boxCenter, sketchCurves, type Point } from './geometry';

function createMapCanvas({ width, height }: AtelierBoardDocument['canvas'], maxPixels: number | undefined, locale: BoardLocale) {
  const canvas = document.createElement('canvas');
  const scale = maxPixels ? Math.min(1, Math.sqrt(maxPixels / (width * height))) : 1;
  let w = Math.max(1, Math.floor(width * scale));
  let h = Math.max(1, Math.floor(height * scale));
  if (maxPixels && w * h > maxPixels) {
    if (w >= h) w = Math.max(1, Math.floor(maxPixels / h));
    else h = Math.max(1, Math.floor(maxPixels / w));
  }
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(locale === 'en' ? 'Could not create a 2D canvas.' : '无法创建 Canvas 2D');
  const scaleX = w / width;
  const scaleY = h / height;
  if (scaleX !== 1 || scaleY !== 1) ctx.scale(scaleX, scaleY);
  return { canvas, ctx, scaleX, scaleY };
}

function traceSketchPath(ctx: CanvasRenderingContext2D, points: Point[]) {
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  if (points.length === 2) ctx.lineTo(...points[1]);
  for (const [control, end] of sketchCurves(points)) ctx.quadraticCurveTo(...control, ...end);
}

async function exportMapPng(canvas: HTMLCanvasElement, locale: BoardLocale) {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(result => result ? resolve(result)
      : reject(new Error(locale === 'en' ? 'Could not export the control map PNG.' : '无法生成控制图 PNG')), 'image/png');
  });
  return { blob, dataUrl: canvas.toDataURL('image/png') };
}

export async function renderCleanSketchMap(
  doc: AtelierBoardDocument, options: CleanSketchOptions & { locale?: BoardLocale } = {},
): Promise<{ blob: Blob; dataUrl: string } | null> {
  const locale = resolveBoardLocale(options.locale ?? doc.locale);
  const { width, height } = doc.canvas;
  if (!isValidCanvasSize(width, height)) throw new Error(canvasSizeError(locale));
  const strokes = collectSketchStrokes(doc, options);
  if (!strokes.length) return null;

  const { canvas, ctx } = createMapCanvas(doc.canvas, options.maxPixels, locale);
  const whiteBackground = options.background === 'white';
  ctx.fillStyle = whiteBackground ? '#ffffff' : '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = whiteBackground ? '#000000' : '#ffffff';
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = options.strokeWidth ?? Math.max(3, Math.round(annotationBadgeUnit(doc.canvas) * 3));
  for (const { points } of strokes) {
    traceSketchPath(ctx, points);
    ctx.stroke();
  }
  return exportMapPng(canvas, locale);
}

export async function renderCleanMaskMap(
  doc: AtelierBoardDocument, options: CleanMaskOptions & { locale?: BoardLocale } = {},
): Promise<{ blob: Blob; dataUrl: string } | null> {
  const locale = resolveBoardLocale(options.locale ?? doc.locale);
  const { width, height } = doc.canvas;
  if (!isValidCanvasSize(width, height)) throw new Error(canvasSizeError(locale));
  const { rects, closedLoops, totalCount } = collectMaskGeometry(doc, options);
  if (totalCount === 0) return null;

  const { canvas, ctx, scaleX, scaleY } = createMapCanvas(doc.canvas, options.maxPixels, locale);
  ctx.fillStyle = options.invert ? '#ffffff' : '#000000';
  ctx.fillRect(0, 0, width, height);
  function drawGeometry(target: CanvasRenderingContext2D) {
    target.fillStyle = options.invert ? '#000000' : '#ffffff';
    for (const { bbox, rotation } of rects) {
      const angle = normalizeRotation(rotation);
      if (angle) {
        const [cx, cy] = boxCenter(bbox);
        target.save();
        target.translate(cx, cy);
        target.rotate(angle * Math.PI / 180);
        target.translate(-cx, -cy);
      }
      const [left, top, right, bottom] = bbox;
      target.fillRect(left, top, right - left, bottom - top);
      if (angle) target.restore();
    }
    for (const { points } of closedLoops) {
      traceSketchPath(target, points);
      target.closePath();
      target.fill();
    }
  }

  const feather = Math.min(64, Math.max(0, options.featherPx ?? 0));
  if (feather > 0) {
    const unionCanvas = document.createElement('canvas');
    unionCanvas.width = canvas.width;
    unionCanvas.height = canvas.height;
    const unionCtx = unionCanvas.getContext('2d');
    const canComposite = unionCtx && typeof ctx.drawImage === 'function';
    if (canComposite) {
      if (scaleX !== 1 || scaleY !== 1) unionCtx.scale(scaleX, scaleY);
      drawGeometry(unionCtx);
    }
    const effectiveScale = Math.min(scaleX, scaleY);
    const scaledFeather = Math.max(0.1, Math.round(feather * effectiveScale * 100) / 100);
    ctx.save();
    if (canComposite) ctx.setTransform?.(1, 0, 0, 1, 0, 0);
    try { ctx.filter = `blur(${scaledFeather}px)`; }
    catch {
      // 上下文不支持滤镜时仍可输出清晰边缘的遮罩。
    }
    if (canComposite) ctx.drawImage(unionCanvas, 0, 0);
    else drawGeometry(ctx);
    ctx.restore();
  } else {
    drawGeometry(ctx);
  }
  return exportMapPng(canvas, locale);
}
