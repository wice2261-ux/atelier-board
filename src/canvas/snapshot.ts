import { hexToRgb, resolveSwatchPercentages } from '../core/palette';
import { validateForMossLayout } from '../core/moss-compiler';
import { validateForRegionalLayout } from '../core/regional-compiler';
import { translator } from '../i18n';
import { referenceSheetInputs } from '../core/reference-sheet';
import { facingYawShortLabel, draftOrder, openItems, draftKindLabel, referenceRoleShortLabel, resolveBoardLocale, vectorKindLabel,
  clampBBox, normalizeRotation, rotatedBBoxBounds, type AtelierBoardDocument, type BBoxXYXY, type BoardLocale, canvasSizeError, isValidCanvasSize, type ReferenceAsset, type ReferenceSourceVector } from '../core/schema';
import { boxCenter, facingIndicatorGeometry, horizonColor, horizonLabel, horizonLineGeometry,
  sketchColors, sketchCurves, sketchTipHead, annotationBadgeUnit, badgeMetrics, boxRect, colors, critiqueOpShortLabel, draftKinds, GRID, moveArrow, placeBadge,
  vectorAppearance, vectorBadgeAnchor, vectorColors, vectorKinds, type Point } from './geometry';

export interface SnapshotOptions {
  maxPixels?: number;
  locale?: BoardLocale;
  viewScale?: number;
  showGrid?: boolean;
  ghostOpacity?: number;
  underlayOpacity?: number;
}

function drawVector(ctx: CanvasRenderingContext2D, vector: ReferenceSourceVector, unit: number) {
  const style = vectorAppearance(vector, unit);
  const { from, to } = vector;
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.fillStyle = style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(...from);
  ctx.lineTo(...style.shaftEnd);
  if (style.glowWidth > 0) {
    ctx.lineWidth = style.glowWidth;
    ctx.globalAlpha = style.glowOpacity;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.lineWidth = style.shaftWidth;
  ctx.setLineDash(style.dash);
  ctx.stroke();
  ctx.setLineDash([]);
  for (const [x, y] of style.railOffsets) {
    ctx.lineWidth = unit;
    ctx.beginPath();
    ctx.moveTo(from[0] + x, from[1] + y);
    ctx.lineTo(style.shaftEnd[0] + x, style.shaftEnd[1] + y);
    ctx.stroke();
  }
  if (style.hardAccent) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = unit;
    ctx.stroke();
    ctx.strokeStyle = style.color;
    ctx.lineWidth = style.shaftWidth;
  }

  ctx.beginPath();
  ctx.moveTo(...style.head[0]);
  ctx.lineTo(...style.head[1]);
  ctx.lineTo(...style.head[2]);
  if (style.openHead) {
    ctx.stroke();
  } else {
    ctx.closePath();
    ctx.fill();
  }

  function circle(center: Point, radius: number) {
    ctx.beginPath();
    ctx.arc(...center, radius, 0, Math.PI * 2);
  }

  if (style.sourceDotRadius > 0) {
    circle(from, style.sourceDotRadius);
    ctx.fill();
  }
  if (style.sourceRingRadius > 0) {
    ctx.lineWidth = 1.4 * unit;
    circle(from, style.sourceRingRadius);
    ctx.stroke();
  }
  ctx.lineWidth = 1.7 * unit;
  for (const radius of style.tipRingRadii) {
    circle(to, radius);
    ctx.stroke();
  }
  ctx.restore();
}

function rotateAroundBox(ctx: CanvasRenderingContext2D, box: BBoxXYXY, rotation?: number) {
  const angle = normalizeRotation(rotation);
  if (!angle) return;
  const cx = (box[0] + box[2]) / 2;
  const cy = (box[1] + box[3]) / 2;
  ctx.translate(cx, cy);
  ctx.rotate(angle * Math.PI / 180);
  ctx.translate(-cx, -cy);
}

function strokeSegment(ctx: CanvasRenderingContext2D, a: Point, b: Point) {
  ctx.beginPath();
  ctx.moveTo(...a);
  ctx.lineTo(...b);
  ctx.stroke();
}

async function decodeReference(asset: ReferenceAsset): Promise<HTMLImageElement | undefined> {
  try {
    const image = new Image();
    image.src = asset.imageDataUrl;
    await image.decode();
    return image;
  } catch {
    return undefined;
  }
}

async function exportPng(canvas: HTMLCanvasElement, locale: BoardLocale) {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(result => result ? resolve(result) : reject(new Error(locale === 'en' ? 'Could not export the annotated PNG.' : '无法生成标注 PNG')), 'image/png');
  });
  return { blob, dataUrl: canvas.toDataURL('image/png') };
}

export async function renderAnnotatedSnapshot(doc: AtelierBoardDocument, options: SnapshotOptions = {}): Promise<{ blob: Blob; dataUrl: string }> {
  const locale = resolveBoardLocale(options.locale ?? doc.locale);
  const english = locale === 'en';
  const { width, height } = doc.canvas;
  if (!isValidCanvasSize(width, height)) throw new Error(canvasSizeError(locale));
  const exportUnit = annotationBadgeUnit(doc.canvas);
  const canvas = document.createElement('canvas');
  const swatches = doc.palette?.swatches ?? [];
  const stripWidth = Math.max(width, swatches.length);
  const stripHeight = swatches.length ? Math.min(52, Math.max(28, Math.round(height * 0.045))) : 0;
  const fullHeight = height + stripHeight;
  const scale = options.maxPixels ? Math.min(1, Math.sqrt(options.maxPixels / (stripWidth * fullHeight))) : 1;
  canvas.width = Math.max(1, Math.floor(stripWidth * scale));
  canvas.height = Math.max(1, Math.floor(fullHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(english ? 'Could not create a 2D canvas.' : '无法创建 Canvas 2D');
  if (scale < 1) ctx.scale(canvas.width / stripWidth, canvas.height / fullHeight);
  if (stripHeight) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
  }
  const size = Math.max(14, Math.round(Math.min(width, height) / 44));
  const draft = doc.mode === 'draft';
  ctx.fillStyle = '#171820';
  ctx.fillRect(0, 0, width, height);
  if (draft && typeof ctx.createPattern === 'function') {
    const tile = document.createElement('canvas');
    tile.width = tile.height = GRID * 4;
    const pattern = tile.getContext('2d')!;
    pattern.fillStyle = '#20212a';
    pattern.fillRect(0, 0, GRID * 2, GRID * 2);
    pattern.fillRect(GRID * 2, GRID * 2, GRID * 2, GRID * 2);
    ctx.fillStyle = ctx.createPattern(tile, 'repeat')!;
    ctx.fillRect(0, 0, width, height);
  }
  const imageOpacity = draft ? Math.max(0, Math.min(1, options.underlayOpacity ?? 0)) : 1;
  if (imageOpacity > 0 && doc.critique.imageDataUrl) {
    const image = new Image();
    image.src = doc.critique.imageDataUrl;
    ctx.save();
    try {
      await image.decode();
      const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
      const imageWidth = image.naturalWidth * scale;
      const imageHeight = image.naturalHeight * scale;
      ctx.globalAlpha = imageOpacity;
      ctx.drawImage(image, (width - imageWidth) / 2, (height - imageHeight) / 2, imageWidth, imageHeight);
    } catch {
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#171820';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#b8bac8';
      ctx.font = `${size}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(english ? 'Base image decode failed' : '底图解码失败', width / 2, height / 2, width);
    } finally {
      ctx.restore();
    }
  }
  const layers = draftOrder(doc).map((layer, index) => ({ layer, number: index + 1 }))
    .filter(({ layer }) => layer.reference?.visible !== false);
  const items = draft ? [] : openItems(doc);
  const assetMap = new Map((doc.references ?? []).map(asset => [asset.id, asset]));
  const clips = (draft
    ? layers.map(({ layer }) => ({ box: layer.bbox, rotation: layer.rotation, reference: layer.reference }))
    : items.filter(item => item.op !== 'remove').map(item => ({ box: item.actualBbox, rotation: item.actualRotation, reference: item.reference })))
    .flatMap(({ box, rotation, reference }) => reference?.visible ? [{ box, rotation, reference }] : []);
  const assetIds = new Set(clips.map(({ reference }) => reference.assetId));
  const images = new Map(await Promise.all([...assetIds].map(async id => {
    const asset = assetMap.get(id);
    return [id, asset && await decodeReference(asset)] as const;
  })));
  for (const { box, rotation, reference } of clips) {
    const image = images.get(reference.assetId);
    if (!image) continue;
    const [x1, y1, x2, y2] = reference.cropBbox;
    const rect = boxRect(box);
    ctx.save();
    rotateAroundBox(ctx, box, rotation);
    if (reference.flipX || reference.flipY) {
      const [cx, cy] = boxCenter(box);
      ctx.translate(cx, cy);
      ctx.scale(reference.flipX ? -1 : 1, reference.flipY ? -1 : 1);
      ctx.translate(-cx, -cy);
    }
    ctx.globalAlpha = reference.opacity;
    ctx.drawImage(image, x1, y1, x2 - x1, y2 - y1, rect.x, rect.y, rect.width, rect.height);
    ctx.restore();
  }
  if (draft && (options.showGrid ?? true)) {
    const tile = typeof ctx.createPattern === 'function' ? document.createElement('canvas') : undefined;
    if (tile) tile.width = tile.height = GRID;
    const grid = tile?.getContext('2d');
    if (grid) {
      grid.fillStyle = '#ffffff19';
      grid.fillRect(GRID - 1, 0, 1, GRID);
      grid.fillRect(0, GRID - 1, GRID - 1, 1);
    }
    const pattern = tile && grid && ctx.createPattern(tile, 'repeat');
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
    } else {
      ctx.strokeStyle = '#ffffff19';
      ctx.beginPath();
      for (let x = GRID; x < width; x += GRID) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
      for (let y = GRID; y < height; y += GRID) { ctx.moveTo(0, y); ctx.lineTo(width, y); }
      ctx.stroke();
    }
  }

  const horizon = doc.camera?.horizon;
  if (horizon?.enabled) {
    const { start, end, vp, rays } = horizonLineGeometry(horizon, width, height);
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = horizonColor;
    ctx.lineWidth = exportUnit;
    ctx.globalAlpha = 0.16;
    for (const [a, b] of rays) strokeSegment(ctx, a, b);
    ctx.globalAlpha = 0.8;
    ctx.setLineDash([8 * exportUnit, 5 * exportUnit]);
    strokeSegment(ctx, start, end);
    ctx.setLineDash([]);
    if (vp) {
      ctx.beginPath();
      ctx.arc(...vp, 5 * exportUnit, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.font = `${12 * exportUnit}px system-ui, sans-serif`;
    ctx.fillText(horizonLabel(horizon, translator(locale)('horizon')), 6 * exportUnit, Math.max(14 * exportUnit, Math.min(height - 4 * exportUnit, start[1] - 5 * exportUnit)));
    ctx.restore();
  }

  function frameMarks(box: BBoxXYXY, rotation: number | undefined, focused: boolean, yaw?: number) {
    if (!focused && yaw === undefined) return;
    const { x, y, width, height } = boxRect(box);
    const unit = Math.min(exportUnit, width / 58, height / 40);
    ctx!.save();
    rotateAroundBox(ctx!, box, rotation);
    ctx!.fillStyle = '#f8fafc';
    ctx!.textBaseline = 'alphabetic';
    if (focused) {
      ctx!.textAlign = 'right';
      ctx!.font = `${15 * unit}px system-ui, sans-serif`;
      ctx!.fillText('◎', x + width - 4 * unit, y + 15 * unit);
    }
    if (yaw !== undefined) {
      ctx!.translate(x + 12 * unit, y + height - 12 * unit);
      const { shoulders, tip } = facingIndicatorGeometry(yaw, 8 * unit);
      ctx!.beginPath();
      ctx!.arc(0, 0, 8 * unit, 0, Math.PI * 2);
      ctx!.fillStyle = '#181921';
      ctx!.fill();
      ctx!.strokeStyle = '#f8fafc';
      ctx!.lineWidth = unit;
      ctx!.stroke();
      strokeSegment(ctx!, ...shoulders);
      ctx!.strokeStyle = horizonColor;
      ctx!.lineWidth = 2 * unit;
      strokeSegment(ctx!, [0, 0], tip);
      ctx!.fillStyle = '#f8fafc';
      ctx!.textAlign = 'left';
      ctx!.font = `${11 * unit}px system-ui, sans-serif`;
      ctx!.fillText(facingYawShortLabel(yaw, locale), 11 * unit, 4 * unit);
    }
    ctx!.restore();
  }

  function frame(box: BBoxXYXY, color: string, dashed = false, fill = true, rotation?: number, crossed = false) {
    if (normalizeRotation(rotation)) {
      ctx!.save();
      rotateAroundBox(ctx!, box, rotation);
    }
    const { x, y, width, height } = boxRect(box);
    if (fill) {
      ctx!.fillStyle = color + '20';
      ctx!.fillRect(x, y, width, height);
    }
    ctx!.strokeStyle = color;
    ctx!.lineWidth = Math.max(2, size / 7);
    ctx!.setLineDash(dashed ? [size / 2, size / 3] : []);
    ctx!.strokeRect(x, y, width, height);
    if (crossed) {
      ctx!.lineWidth = exportUnit;
      ctx!.setLineDash([4 * exportUnit, 3 * exportUnit]);
      ctx!.beginPath();
      ctx!.moveTo(x, y);
      ctx!.lineTo(x + width, y + height);
      ctx!.moveTo(x + width, y);
      ctx!.lineTo(x, y + height);
      ctx!.stroke();
    }
    ctx!.setLineDash([]);
    if (normalizeRotation(rotation)) ctx!.restore();
  }

  const placedBadges: ReturnType<typeof placeBadge>[] = [];
  function badge(box: BBoxXYXY, number: string, label: string, color: string) {
    if (!ctx) return;
    const { numberWidth, labelWidth, scale } = badgeMetrics(number, label, exportUnit, doc.canvas);
    const { x, y } = placeBadge(box, (numberWidth + labelWidth) * scale, 22 * scale, placedBadges, doc.canvas, 4 * exportUnit);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.font = '700 12px system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#181921';
    ctx.fillRect(0, 0, numberWidth + labelWidth, 22);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, numberWidth, 22);
    ctx.fillStyle = '#171821';
    ctx.fillText(number, 6, 15);
    if (labelWidth) {
      ctx.beginPath();
      ctx.rect(numberWidth, 0, labelWidth, 22);
      ctx.clip();
      ctx.fillStyle = '#f5f5f8';
      ctx.fillText(label, numberWidth + 6, 15);
    }
    ctx.restore();
  }

  const issues = draft && doc.outputIntent === 'regional-area' ? validateForRegionalLayout(doc, locale)
    : draft && doc.outputIntent === 'moss-layout-json' ? validateForMossLayout(doc, locale) : [];
  const errors = new Set(issues.filter(issue => issue.level === 'error').map(issue => issue.elementId));
  if (draft) {
    layers.forEach(({ layer }) => frame(layer.bbox, errors.has(layer.id) ? colors.fix : colors[layer.kind], errors.has(layer.id), !layer.reference, layer.rotation));
    layers.forEach(({ layer }) => {
      frameMarks(layer.bbox, layer.rotation, doc.camera?.focusElementId === layer.id, layer.facingYaw);
      if (layer.kind === 'text' && layer.text) {
        const rect = boxRect(layer.bbox);
        ctx.save();
        rotateAroundBox(ctx, layer.bbox, layer.rotation);
        ctx.beginPath();
        ctx.rect(rect.x, rect.y, rect.width, rect.height);
        ctx.clip();
        ctx.font = `${14 * exportUnit}px system-ui, sans-serif`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#ffffff';
        layer.text.split('\n').forEach((line, row) => {
          ctx.fillText(line, rect.x + 6 * exportUnit, rect.y + (18 + row * 16) * exportUnit);
        });
        ctx.restore();
      }
    });
  } else {
    const ghostOpacity = Math.max(0, Math.min(1, options.ghostOpacity ?? 0));
    if (ghostOpacity > 0) {
      layers.forEach(({ layer, number }) => {
        ctx.save();
        ctx.globalAlpha = ghostOpacity;
        frame(layer.bbox, colors[layer.kind], true, true, layer.rotation);
        const { x, y, width, height } = boxRect(clampBBox(rotatedBBoxBounds(layer.bbox, layer.rotation), doc.canvas.width, doc.canvas.height));
        ctx.beginPath();
        ctx.rect(x, y, width, height);
        ctx.clip();
        ctx.font = `${12 * exportUnit}px system-ui, sans-serif`;
        ctx.lineWidth = 2 * exportUnit;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#181921';
        ctx.fillStyle = '#f5f5f8';
        const label = `#${number} ${layer.label || (english ? draftKindLabel(layer.kind, locale) : draftKinds[layer.kind])}`;
        ctx.strokeText(label, x + 4 * exportUnit, y + 14 * exportUnit);
        ctx.fillText(label, x + 4 * exportUnit, y + 14 * exportUnit);
        ctx.restore();
      });
    }
    items.forEach(item => {
      const color = colors[item.op];
      frame(item.actualBbox, color, item.op === 'move', item.op === 'remove' || !item.reference?.visible, item.actualRotation, item.op === 'remove');
      if (item.op !== 'move' || !item.targetBbox) {
        frameMarks(item.actualBbox, item.actualRotation, false, item.targetFacingYaw);
        return;
      }
      frame(item.targetBbox, color, false, !item.reference?.visible, item.targetRotation);
      frameMarks(item.targetBbox, item.targetRotation, false, item.targetFacingYaw);
      const { start, end, angle } = moveArrow(item.actualBbox, item.targetBbox);
      if (start[0] === end[0] && start[1] === end[1]) return;
      ctx.beginPath();
      ctx.moveTo(...start);
      ctx.lineTo(...end);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, size / 7);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(...end);
      for (const direction of [-0.55, 0.55]) {
        ctx.lineTo(end[0] - size * Math.cos(angle + direction), end[1] - size * Math.sin(angle + direction));
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    });
  }
  const vectors = doc.vectors ?? [];
  vectors.forEach(vector => drawVector(ctx, vector, exportUnit));
  for (const { kind, points, color } of doc.sketches ?? []) {
    if (points.length < 2) continue;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = color ?? sketchColors[kind];
    ctx.lineWidth = 2.5 * exportUnit;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    if (points.length === 2) ctx.lineTo(...points[1]);
    for (const [control, end] of sketchCurves(points)) ctx.quadraticCurveTo(...control, ...end);
    ctx.stroke();
    const head = kind === 'flow' ? sketchTipHead(points, exportUnit) : undefined;
    if (head) {
      ctx.beginPath();
      ctx.moveTo(...head[0]);
      ctx.lineTo(...head[1]);
      ctx.lineTo(...head[2]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
  if (draft) {
    layers.forEach(({ layer, number }) => {
      const color = errors.has(layer.id) ? colors.fix : colors[layer.kind];
      const asset = layer.reference && assetMap.get(layer.reference.assetId);
      const label = `${asset ? `[Ref ${asset.code}] ` : ''}${layer.label || (english ? draftKindLabel(layer.kind, locale) : draftKinds[layer.kind])}${layer.locked ? ' · LOCK' : ''}`;
      badge(clampBBox(rotatedBBoxBounds(layer.bbox, layer.rotation), width, height), `#${number}`, label, color);
    });
  } else {
    items.forEach((item, index) => {
      const assetId = item.reference?.assetId ?? item.referenceAssetId;
      const asset = assetId && assetMap.get(assetId);
      const label = asset ? `[Ref ${asset.code}] ${item.label}` : item.label;
      badge(clampBBox(rotatedBBoxBounds(item.actualBbox, item.actualRotation), width, height), `#${index + 1} ${critiqueOpShortLabel(item.op)}`, label, colors[item.op]);
    });
  }
  vectors.forEach((vector, index) => badge(vectorBadgeAnchor(vector), `V${index + 1}`, english ? vectorKindLabel(vector.kind, locale) : vectorKinds[vector.kind], vectorColors[vector.kind]));
  (doc.sketches ?? []).forEach(({ kind, points, color }, index) => {
    if (!points.length) return;
    const [x, y] = points[0];
    badge([x, y, x, y], `S${index + 1}`, '', color ?? sketchColors[kind]);
  });
  if (stripHeight) {
    ctx.restore();
    const percentages = resolveSwatchPercentages(swatches);
    let cumulative = 0;
    let left = 0;
    ctx.font = '600 11px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    swatches.forEach(({ hex }, index) => {
      cumulative += percentages[index];
      const remaining = swatches.length - index - 1;
      const right = Math.min(stripWidth - remaining, Math.max(left + 1, Math.round(stripWidth * cumulative / 100)));
      const blockWidth = right - left;
      ctx.fillStyle = hex;
      ctx.fillRect(left, height, blockWidth, stripHeight);
      const label = `${hex} · ${percentages[index]}%`;
      const available = blockWidth - 8;
      const text = ctx.measureText(label).width <= available ? label : hex;
      if (ctx.measureText(text).width <= available) {
        const linear = (hexToRgb(hex) ?? [0, 0, 0]).map(channel => {
          const value = channel / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        ctx.fillStyle = luminance > 0.18 ? '#111827' : '#F8FAFC';
        ctx.fillText(text, left + blockWidth / 2, height + stripHeight / 2);
      }
      left = right;
    });
  }
  return exportPng(canvas, locale);
}

export const renderBoardSnapshot = renderAnnotatedSnapshot;

export async function renderReferenceSheet(doc: AtelierBoardDocument, options: Pick<SnapshotOptions, 'locale'> = {}): Promise<{ blob: Blob; dataUrl: string } | null> {
  if (!doc.references?.length) return null;
  const locale = resolveBoardLocale(options.locale ?? doc.locale);
  const english = locale === 'en';
  const { assets, clips, critiqueAssetIds } = referenceSheetInputs(doc);
  const columns = assets.length === 1 ? 1 : assets.length <= 4 ? 2 : 3;
  const cellWidth = 480;
  const cellHeight = 420;
  const headerHeight = 44;
  const padding = 12;
  const bodyHeight = cellHeight - headerHeight;
  const canvas = document.createElement('canvas');
  canvas.width = columns * cellWidth;
  canvas.height = Math.ceil(assets.length / columns) * cellHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(english ? 'Could not create the reference collage.' : '无法创建参考拼版');
  ctx.fillStyle = '#171820';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const images = await Promise.all(assets.map(decodeReference));

  assets.forEach((asset, index) => {
    const bindings = clips.filter(clip => clip.reference.assetId === asset.id);
    const usedRoles = new Set(bindings.flatMap(({ reference }) =>
      reference.role === 'none' ? [] : [referenceRoleShortLabel(reference.role, locale)]));
    if (critiqueAssetIds.includes(asset.id)) usedRoles.add(english ? 'Critique reference' : '挑刺参考');
    const hidden = bindings.length > 0 && bindings.every(({ reference }) => !reference.visible);
    const prefix = `Ref ${asset.code} · `;
    const details = [...usedRoles].join(' / ') || (bindings.length === 0 ? (english ? 'Asset' : '素材') : '');
    const suffix = `${details ? ` · ${details}` : ''}${hidden ? (english ? ' · Hidden on canvas' : ' · 画布已隐藏') : ''}`;

    ctx.save();
    ctx.translate(index % columns * cellWidth, Math.floor(index / columns) * cellHeight);
    ctx.fillStyle = '#242631';
    ctx.fillRect(1, 1, cellWidth - 2, headerHeight - 1);
    ctx.font = '700 15px system-ui, sans-serif';
    ctx.fillStyle = '#f5f5f8';
    ctx.textBaseline = 'middle';
    const titleWidth = cellWidth - padding * 2;
    let name = [...asset.name].slice(0, 60).join('');
    if (name.length < asset.name.length) name += '…';
    if (ctx.measureText(prefix + name + suffix).width > titleWidth) {
      const chars = [...name];
      do { chars.pop(); } while (chars.length && ctx.measureText(prefix + chars.join('') + '…' + suffix).width > titleWidth);
      name = chars.join('') + '…';
    }
    ctx.fillText(prefix + name + suffix, padding, headerHeight / 2, titleWidth);
    ctx.translate(0, headerHeight);
    const image = images[index];
    if (!image) {
      ctx.fillStyle = '#b8bac8';
      ctx.fillText(english ? 'Source decode failed' : '源图解码失败', padding, bodyHeight / 2);
      ctx.restore();
      return;
    }

    const scale = Math.min((cellWidth - 2 * padding) / asset.naturalWidth, (bodyHeight - 2 * padding) / asset.naturalHeight);
    const width = asset.naturalWidth * scale;
    const height = asset.naturalHeight * scale;
    const x = (cellWidth - width) / 2;
    const y = (bodyHeight - height) / 2;
    ctx.fillStyle = '#30323d';
    ctx.fillRect(x, y, width, height);
    ctx.drawImage(image, x, y, width, height);
    const project = ([px, py]: Point): Point => [x + px * scale, y + py * scale];

    const placedLabels: ReturnType<typeof placeBadge>[] = [];
    function label(text: string, anchor: BBoxXYXY, color: string) {
      const rect = placeBadge(anchor, ctx!.measureText(text).width + 12, 22, placedLabels, { width: cellWidth, height: bodyHeight });
      ctx!.fillStyle = '#171820';
      ctx!.fillRect(rect.x, rect.y, rect.width, rect.height);
      ctx!.fillStyle = color;
      ctx!.fillText(text, rect.x + 6, rect.y + rect.height / 2);
    }

    const annotations = bindings.map(({ number, scope, reference }) => {
      const [x1, y1, x2, y2] = reference.cropBbox;
      const box: BBoxXYXY = [...project([x1, y1]), ...project([x2, y2])];
      const vectors = reference.sourceVectors.map(vector => ({ ...vector, from: project(vector.from), to: project(vector.to) }));
      const prefix = scope === 'draft' ? '#' : english ? 'Critique #' : 'C#';
      const dimension = reference.role === 'none' ? '' : ` ${referenceRoleShortLabel(reference.role, locale)}`;
      const cropColor = scope === 'draft' ? '#71ead0' : '#ffac83';
      return { box, vectors, cropColor, title: `${prefix}${number}${dimension}` };
    });
    for (const { box, cropColor } of annotations) {
      const [left, top, right, bottom] = box;
      ctx.strokeStyle = '#171820';
      ctx.lineWidth = 5;
      ctx.strokeRect(left, top, right - left, bottom - top);
      ctx.strokeStyle = cropColor;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(left, top, right - left, bottom - top);
    }
    for (const { vectors } of annotations) {
      for (const vector of vectors) drawVector(ctx, vector, 1.25);
    }
    for (const { title, box, cropColor, vectors } of annotations) {
      label(title, box, cropColor);
      for (const vector of vectors) label(english ? vectorKindLabel(vector.kind, locale) : vectorKinds[vector.kind], vectorBadgeAnchor(vector), vectorColors[vector.kind]);
    }
    ctx.restore();
  });
  return exportPng(canvas, locale);
}

