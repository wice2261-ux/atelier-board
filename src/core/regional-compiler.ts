import type { ValidationIssue } from './moss-compiler';
import { layoutBounds } from './layout-bounds';
import { draftOrder, isValidRegionStrength, resolveBoardLocale, type AtelierBoardDocument, type BBoxXYXY, type BoardLocale, type DraftElementKind } from './schema';
import { compileVectorPromptCues } from './vector-prompts';

const LATENT_ALIGNMENT = 8;

interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RegionalLayoutPayload {
  format: 'atelier-regional-area/v1';
  canvas: { width: number; height: number };
  base_prompt: string;
  meta: string[];
  vector_cues?: string[];
  regions: Array<{
    index: number;
    label: string;
    kind: DraftElementKind;
    prompt: string;
    text?: string;
    vector_cues?: string[];
    locked: boolean;
    strength: number;
    area_px_8: Area;
    bbox_xyxy_norm: BBoxXYXY;
    area_pct: Area;
    rotation_deg?: number;
  }>;
}

type RegionalCompileResult =
  | { valid: true; issues: ValidationIssue[]; payload: RegionalLayoutPayload; formattedJson: string; injectedVectorCueCount?: number }
  | { valid: false; issues: ValidationIssue[]; payload: null; formattedJson: '' };

export interface RegionalCompileOptions {
  locale?: BoardLocale;
  includeVectors?: boolean;
}

export function validateForRegionalLayout(doc: AtelierBoardDocument, locale?: BoardLocale): ValidationIssue[] {
  const english = resolveBoardLocale(locale ?? doc.locale) === 'en';
  const issues: ValidationIssue[] = [];
  const { width, height } = doc.canvas;
  const dimensions = [[english ? 'width' : '宽度', width], [english ? 'height' : '高度', height]] as const;
  for (const [axis, size] of dimensions) {
    if (!Number.isSafeInteger(size) || size <= 0) {
      issues.push({ level: 'error', message: english ? `Canvas ${axis} (${size}) must be a positive integer.`
        : `画布${axis}（${size}）必须为正整数。` });
    } else if (size % LATENT_ALIGNMENT !== 0) {
      issues.push({
        level: 'warning',
        message: english ? `ComfyUI latent areas align to 8 pixels. Canvas ${axis} (${size}) leaves unused edge pixels.`
          : `ComfyUI latent 区域通常按 8 像素对齐，当前画布${axis}（${size}）会剩余边缘像素。`,
      });
    }
  }

  for (const element of doc.draftElements) {
    const elementId = element.id;
    const label = element.label.trim() || elementId;
    if (element.strength !== undefined && !isValidRegionStrength(element.strength)) {
      issues.push({ level: 'error', elementId, message: english ? `Region "${label}" strength must be between 0.1 and 2.0.`
        : `区域「${label}」的权重须在 0.1 ~ 2.0 范围内。` });
    }
    if (element.reference?.visible === false) continue;
    const { bounds: [x1, y1, x2, y2], rotation } = layoutBounds(element, doc.canvas);
    if (!element.bbox.every(Number.isFinite) || element.bbox[2] <= element.bbox[0] || element.bbox[3] <= element.bbox[1]) {
      issues.push({ level: 'error', elementId, message: english ? `Region "${label}" needs finite coordinates and a positive width and height.`
        : `区域「${label}」为退化框，须使用有限坐标且宽高大于 0。` });
    }
    if (rotation ? !(x2 > x1 && y2 > y1) : Math.min(x1, x2) < 0 || Math.min(y1, y2) < 0 || Math.max(x1, x2) > width || Math.max(y1, y2) > height) {
      issues.push({ level: 'error', elementId, message: english ? `Region "${label}" extends outside the canvas [0..${width}, 0..${height}].`
        : `区域「${label}」超出画布边界 [0..${width}, 0..${height}]。` });
    } else if (rotation) {
      issues.push({ level: 'warning', elementId, message: english ? `Region "${label}" is rotated ${rotation}°. Regional coordinates use its axis-aligned bounding box. The angle is retained in the semantic description.`
        : `区域「${label}」旋转了 ${rotation}°，区域坐标已转为外接矩形，倾斜角度已保留在语义说明中。` });
    }
    if (Math.min(width, height) > 0 && Math.min(width, height) < LATENT_ALIGNMENT) {
      issues.push({ level: 'error', elementId, message: english ? `Region "${label}" requires a canvas of at least 8 × 8 pixels for alignment.`
        : `区域「${label}」需要至少 8 × 8 像素的画布以生成对齐坐标。` });
    }
    if (!element.caption.trim() && !element.text?.trim()) {
      issues.push({ level: 'warning', elementId, message: english ? `Region "${label}" has neither a visual description nor text to render.`
        : `区域「${label}」缺少外观描述与画面文字。` });
    }
  }
  return issues;
}

function alignAxis(start: number, end: number, limit: number) {
  const alignedLimit = Math.floor(limit / LATENT_ALIGNMENT) * LATENT_ALIGNMENT;
  // 最后一格不足 8 像素时，将起点移回画布内的最后一个完整格。
  const origin = Math.min(Math.floor(start / LATENT_ALIGNMENT) * LATENT_ALIGNMENT, alignedLimit - LATENT_ALIGNMENT);
  const boundary = Math.min(Math.ceil(end / LATENT_ALIGNMENT) * LATENT_ALIGNMENT, alignedLimit);
  return { origin, size: Math.max(LATENT_ALIGNMENT, boundary - origin) };
}

function roundRatio(value: number) {
  return Math.round(value * 10_000) / 10_000;
}

export function compileRegionalLayout(doc: AtelierBoardDocument, localeOrOptions?: BoardLocale | RegionalCompileOptions): RegionalCompileResult {
  const options = typeof localeOrOptions === 'string' ? { locale: localeOrOptions } : localeOrOptions;
  const locale = resolveBoardLocale(options?.locale ?? doc.locale);
  const issues = validateForRegionalLayout(doc, locale);
  if (issues.some(issue => issue.level === 'error')) return { valid: false, issues, payload: null, formattedJson: '' };

  const includeVectors = options?.includeVectors ?? doc.regionalOptions?.includeVectors ?? true;
  const vectors = includeVectors ? compileVectorPromptCues(doc, locale) : undefined;
  const { width, height } = doc.canvas;
  const regions = draftOrder(doc).flatMap((element, index): RegionalLayoutPayload['regions'] => {
    if (element.reference?.visible === false) return [];
    const { bounds: [x1, y1, x2, y2], rotation } = layoutBounds(element, doc.canvas);
    const horizontal = alignAxis(x1, x2, width);
    const vertical = alignAxis(y1, y2, height);
    const bbox: BBoxXYXY = [roundRatio(x1 / width), roundRatio(y1 / height), roundRatio(x2 / width), roundRatio(y2 / height)];
    const [left, top, right, bottom] = bbox;
    const cues = vectors?.byElementId[element.id];
    return [{
      index: index + 1,
      label: element.label.trim() || element.kind,
      kind: element.kind,
      prompt: element.caption.trim(),
      ...(element.text?.trim() ? { text: element.text } : {}),
      ...(cues?.length ? { vector_cues: cues } : {}),
      ...(rotation ? { rotation_deg: Number(rotation.toFixed(1)) || 0 } : {}),
      locked: element.locked,
      strength: element.strength === undefined ? 1 : Math.round(element.strength * 100) / 100,
      area_px_8: { x: horizontal.origin, y: vertical.origin, width: horizontal.size, height: vertical.size },
      bbox_xyxy_norm: bbox,
      area_pct: { x: left, y: top, width: roundRatio(right - left), height: roundRatio(bottom - top) },
    }];
  });
  const payload: RegionalLayoutPayload = {
    format: 'atelier-regional-area/v1',
    canvas: { width, height },
    base_prompt: doc.summary.caption.trim(),
    meta: doc.summary.meta.map(tag => tag.trim()).filter(Boolean),
    ...(vectors?.global.length ? { vector_cues: vectors.global } : {}),
    regions,
  };
  return {
    valid: true, issues, payload, formattedJson: JSON.stringify(payload, null, 2),
    ...(vectors?.injectedCount ? { injectedVectorCueCount: vectors.injectedCount } : {}),
  };
}
