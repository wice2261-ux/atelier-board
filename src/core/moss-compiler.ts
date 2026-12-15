import { translateCore } from '../i18n/registry';
import {
  AtelierBoardDocument,
  BBoxXYXY,
  BBoxYXYX,
  CanvasSpec,
  DraftElement,
  createId,
  draftOrder,
  resolveBoardLocale,
  type BoardLocale,
} from './schema';
import { layoutBounds } from './layout-bounds';

/** MOSS 校验诊断信息 */
export interface ValidationIssue {
  level: 'error' | 'warning';
  elementId?: string;
  message: string;
}

/** MOSS 可编辑草稿 JSON 格式（对齐 prompt-atelier/references/json-layout.md） */
export interface MossDraftPayload {
  bbox_format: 'xyxy';
  bbox_coord_space: 'abs';
  width: number;
  height: number;
  summary: {
    meta: string[];
    caption: string;
  };
  items: Array<{
    label: string;
    caption: string;
    text?: string;
    bbox: BBoxXYXY;
  }>;
}

/** MOSS 模型最终输入 JSON 格式 */
export interface MossFinalPayload {
  bbox_format: 'yxyx';
  bbox_coord_space: 'abs_centralized';
  summary: {
    meta: string[];
    caption: string;
  };
  items: Array<{
    label: string;
    caption: string;
    text?: string;
    bbox: BBoxYXYX;
  }>;
}

export interface MossCompileResult {
  valid: boolean;
  issues: ValidationIssue[];
  draftPayload: MossDraftPayload;
  finalPayload: MossFinalPayload;
  /** 最终模型单行复制稿 */
  finalSingleLineJson: string;
}

/**
 * 将左上角原点绝对坐标 [x1, y1, x2, y2] 转换为 MOSS 居中坐标 [y1, x1, y2, x2]。
 * 遵循 json-layout.md 规则：小数边界先向外取整（左、上 floor；右、下 ceil）。
 */
export function xyxyToCentralizedYxyx(bbox: BBoxXYXY, width: number, height: number): BBoxYXYX {
  const x1 = Math.floor(bbox[0]);
  const y1 = Math.floor(bbox[1]);
  const x2 = Math.ceil(bbox[2]);
  const y2 = Math.ceil(bbox[3]);
  const halfW = width / 2;
  const halfH = height / 2;

  return [y1 - halfH, x1 - halfW, y2 - halfH, x2 - halfW];
}

/**
 * 将 MOSS 居中坐标 [y1, x1, y2, x2] 还原为画布绝对坐标 [x1, y1, x2, y2]。
 */
export function centralizedYxyxToXyxy(bbox: BBoxYXYX, width: number, height: number): BBoxXYXY {
  const [cy1, cx1, cy2, cx2] = bbox;
  const halfW = width / 2;
  const halfH = height / 2;

  return [cx1 + halfW, cy1 + halfH, cx2 + halfW, cy2 + halfH];
}

/** 校验画布与元素是否符合 MOSS JSON 布局约束 */
export function validateForMossLayout(doc: AtelierBoardDocument, locale?: BoardLocale): ValidationIssue[] {
  locale = resolveBoardLocale(locale ?? doc.locale);
  const issues: ValidationIssue[] = [];
  const { width, height } = doc.canvas;

  if (!Number.isInteger(width) || width <= 0 || width % 16 !== 0) {
    issues.push({
      level: 'error',
      message: translateCore(locale, 'moss.width', width),
    });
  }
  if (!Number.isInteger(height) || height <= 0 || height % 16 !== 0) {
    issues.push({
      level: 'error',
      message: translateCore(locale, 'moss.height', height),
    });
  }

  if (!doc.summary.caption.trim()) {
    issues.push({
      level: 'warning',
      message: translateCore(locale, 'moss.summary'),
    });
  }

  const visibleElements = doc.draftElements.filter(element => element.reference?.visible !== false);
  if (visibleElements.length === 0) {
    issues.push({
      level: 'warning',
      message: translateCore(locale, 'moss.empty'),
    });
  }

  const hasNonTextBlock = visibleElements.some((el) => el.kind !== 'text');
  if (visibleElements.length > 0 && !hasNonTextBlock) {
    issues.push({
      level: 'warning',
      message: translateCore(locale, 'moss.textOnly'),
    });
  }

  for (const el of visibleElements) {
    const { bounds: [x1, y1, x2, y2], rotation } = layoutBounds(el, doc.canvas);

    if (el.bbox[0] >= el.bbox[2] || el.bbox[1] >= el.bbox[3]) {
      issues.push({
        level: 'error',
        elementId: el.id,
        message: translateCore(locale, 'moss.dimensions', el.label || el.id),
      });
    }

    if (rotation ? !(x2 > x1 && y2 > y1) : Math.floor(x1) < 0 || Math.floor(y1) < 0 || Math.ceil(x2) > width || Math.ceil(y2) > height) {
      issues.push({
        level: 'error',
        elementId: el.id,
        message: translateCore(locale, 'moss.bounds', el.label || el.id, width, height),
      });
    } else if (rotation) {
      issues.push({
        level: 'warning',
        elementId: el.id,
        message: translateCore(locale, 'moss.rotation', el.label || el.id, rotation),
      });
    }

    if (!el.caption.trim()) {
      issues.push({
        level: 'warning',
        elementId: el.id,
        message: translateCore(locale, 'moss.caption', el.label || el.id),
      });
    }

    if (el.kind === 'text' && (!el.text || !el.text.trim())) {
      issues.push({
        level: 'warning',
        elementId: el.id,
        message: translateCore(locale, 'moss.text', el.label || el.id),
      });
    }
  }

  return issues;
}

/** 将统一 IR 编译为 MOSS 草稿 JSON 与模型最终单行 JSON */
export function compileMossLayout(doc: AtelierBoardDocument, locale?: BoardLocale): MossCompileResult {
  const issues = validateForMossLayout(doc, locale);
  const sortedElements = draftOrder(doc).filter(element => element.reference?.visible !== false);

  const draftItems = sortedElements.map((el) => {
    const { bounds } = layoutBounds(el, doc.canvas);
    const bbox: BBoxXYXY = [
      Math.floor(bounds[0]),
      Math.floor(bounds[1]),
      Math.ceil(bounds[2]),
      Math.ceil(bounds[3]),
    ];
    const base: MossDraftPayload['items'][number] = {
      label: el.label.trim() || el.kind,
      caption: el.caption.trim(),
      bbox,
    };
    if (el.text && el.text.trim().length > 0) {
      base.text = el.text;
    }
    return base;
  });

  const finalItems = draftItems.map((item) => {
    const out: MossFinalPayload['items'][number] = {
      label: item.label,
      caption: item.caption,
      bbox: xyxyToCentralizedYxyx(item.bbox, doc.canvas.width, doc.canvas.height),
    };
    if (item.text !== undefined) {
      out.text = item.text;
    }
    return out;
  });

  const summary = {
    meta: doc.summary.meta.map((m) => m.trim()).filter(Boolean),
    caption: doc.summary.caption.trim(),
  };

  const draftPayload: MossDraftPayload = {
    bbox_format: 'xyxy',
    bbox_coord_space: 'abs',
    width: doc.canvas.width,
    height: doc.canvas.height,
    summary,
    items: draftItems,
  };

  const finalPayload: MossFinalPayload = {
    bbox_format: 'yxyx',
    bbox_coord_space: 'abs_centralized',
    summary,
    items: finalItems,
  };

  const hasError = issues.some((i) => i.level === 'error');

  return {
    valid: !hasError,
    issues,
    draftPayload,
    finalPayload,
    finalSingleLineJson: JSON.stringify(finalPayload),
  };
}

/**
 * 从 MOSS 草稿 JSON（abs xyxy）或最终稿 JSON（abs_centralized yxyx）反向导入为画板数据。
 * 支持 AI 先生成初始布局草案，用户再拖进画板微调的双向工作流。
 */
export function parseMossJsonToDraft(
  rawJson: string,
  fallbackCanvas: CanvasSpec,
  locale: BoardLocale = 'zh',
): {
  canvas: CanvasSpec;
  summaryMeta: string[];
  summaryCaption: string;
  elements: DraftElement[];
} {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
    throw new Error(translateCore(locale, 'moss.items'));
  }

  const width =
    typeof parsed.width === 'number' && parsed.width > 0 ? parsed.width : fallbackCanvas.width;
  const height =
    typeof parsed.height === 'number' && parsed.height > 0 ? parsed.height : fallbackCanvas.height;

  const isCentralizedYxyx =
    parsed.bbox_format === 'yxyx' || parsed.bbox_coord_space === 'abs_centralized';

  const summaryObj = (parsed.summary as Record<string, unknown> | undefined) ?? {};
  const summaryMeta = Array.isArray(summaryObj.meta)
    ? summaryObj.meta.filter((x): x is string => typeof x === 'string')
    : [];
  const summaryCaption = typeof summaryObj.caption === 'string' ? summaryObj.caption : '';

  const elements: DraftElement[] = parsed.items.map((rawItem, idx) => {
    const item = rawItem as Record<string, unknown>;
    const rawBbox = item.bbox;
    if (!Array.isArray(rawBbox) || rawBbox.length !== 4 || rawBbox.some((n) => typeof n !== 'number')) {
      throw new Error(translateCore(locale, 'moss.bbox', idx + 1));
    }
    const tuple = rawBbox as [number, number, number, number];
    const bbox: BBoxXYXY = isCentralizedYxyx
      ? centralizedYxyxToXyxy(tuple, width, height)
      : tuple;
    if (!bbox.every(Number.isFinite) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) {
      throw new Error(translateCore(locale, 'moss.coords', idx + 1));
    }

    const text = typeof item.text === 'string' ? item.text : undefined;
    const label = typeof item.label === 'string' ? item.label : `block_${idx + 1}`;
    const caption = typeof item.caption === 'string' ? item.caption : '';

    return {
      id: createId('el'),
      kind: text ? 'text' : label.toLowerCase().includes('fg') ? 'foreground' : 'subject',
      label,
      caption,
      text,
      bbox,
      zIndex: idx + 1,
      locked: false,
    };
  });

  return {
    canvas: {
      width,
      height,
      gridMultiple: fallbackCanvas.gridMultiple,
    },
    summaryMeta,
    summaryCaption,
    elements,
  };
}
