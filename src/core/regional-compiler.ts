import { translateCore } from '../i18n/registry';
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
  locale = resolveBoardLocale(locale ?? doc.locale);
  const issues: ValidationIssue[] = [];
  const { width, height } = doc.canvas;
  const dimensions = [[translateCore(locale, 'regional.width'), width], [translateCore(locale, 'regional.height'), height]] as const;
  for (const [axis, size] of dimensions) {
    if (!Number.isSafeInteger(size) || size <= 0) {
      issues.push({ level: 'error', message: translateCore(locale, 'regional.dimension', axis, size) });
    } else if (size % LATENT_ALIGNMENT !== 0) {
      issues.push({
        level: 'warning',
        message: translateCore(locale, 'regional.alignment', axis, size),
      });
    }
  }

  for (const element of doc.draftElements) {
    const elementId = element.id;
    const label = element.label.trim() || elementId;
    if (element.strength !== undefined && !isValidRegionStrength(element.strength)) {
      issues.push({ level: 'error', elementId, message: translateCore(locale, 'regional.strength', label) });
    }
    if (element.reference?.visible === false) continue;
    const { bounds: [x1, y1, x2, y2], rotation } = layoutBounds(element, doc.canvas);
    if (!element.bbox.every(Number.isFinite) || element.bbox[2] <= element.bbox[0] || element.bbox[3] <= element.bbox[1]) {
      issues.push({ level: 'error', elementId, message: translateCore(locale, 'regional.coords', label) });
    }
    if (rotation ? !(x2 > x1 && y2 > y1) : Math.min(x1, x2) < 0 || Math.min(y1, y2) < 0 || Math.max(x1, x2) > width || Math.max(y1, y2) > height) {
      issues.push({ level: 'error', elementId, message: translateCore(locale, 'regional.bounds', label, width, height) });
    } else if (rotation) {
      issues.push({ level: 'warning', elementId, message: translateCore(locale, 'regional.rotation', label, rotation) });
    }
    if (Math.min(width, height) > 0 && Math.min(width, height) < LATENT_ALIGNMENT) {
      issues.push({ level: 'error', elementId, message: translateCore(locale, 'regional.size', label) });
    }
    if (!element.caption.trim() && !element.text?.trim()) {
      issues.push({ level: 'warning', elementId, message: translateCore(locale, 'regional.empty', label) });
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
