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
  const english = resolveBoardLocale(locale ?? doc.locale) === 'en';
  const issues: ValidationIssue[] = [];
  const { width, height } = doc.canvas;

  if (!Number.isInteger(width) || width <= 0 || width % 16 !== 0) {
    issues.push({
      level: 'error',
      message: english ? `Canvas width (${width}) must be a positive multiple of 16 for MOSS.`
        : `画布宽度 (${width}) 必须为正的 16 倍数，否则 MOSS 管线会报错。`,
    });
  }
  if (!Number.isInteger(height) || height <= 0 || height % 16 !== 0) {
    issues.push({
      level: 'error',
      message: english ? `Canvas height (${height}) must be a positive multiple of 16 for MOSS.`
        : `画布高度 (${height}) 必须为正的 16 倍数，否则 MOSS 管线会报错。`,
    });
  }

  if (!doc.summary.caption.trim()) {
    issues.push({
      level: 'warning',
      message: english ? 'Add a summary caption describing the overall scene and style (summary.caption).'
        : '未填写整图摘要 (summary.caption)，建议写清画面整体内容与风格。',
    });
  }

  const visibleElements = doc.draftElements.filter(element => element.reference?.visible !== false);
  if (visibleElements.length === 0) {
    issues.push({
      level: 'warning',
      message: english ? 'The canvas has no layout blocks.' : '画布上还没有任何布局块。',
    });
  }

  const hasNonTextBlock = visibleElements.some((el) => el.kind !== 'text');
  if (visibleElements.length > 0 && !hasNonTextBlock) {
    issues.push({
      level: 'warning',
      message: english ? 'The layout contains only text blocks. Add a subject block so MOSS generates imagery as well.'
        : '当前只有文字块、缺少主图块（image/subject），容易导致模型只出字不出图。',
    });
  }

  for (const el of visibleElements) {
    const { bounds: [x1, y1, x2, y2], rotation } = layoutBounds(el, doc.canvas);

    if (el.bbox[0] >= el.bbox[2] || el.bbox[1] >= el.bbox[3]) {
      issues.push({
        level: 'error',
        elementId: el.id,
        message: english ? `Element "${el.label || el.id}" must have a positive width and height.`
          : `元素「${el.label || el.id}」为退化框（宽或高 <= 0）。`,
      });
    }

    if (rotation ? !(x2 > x1 && y2 > y1) : Math.floor(x1) < 0 || Math.floor(y1) < 0 || Math.ceil(x2) > width || Math.ceil(y2) > height) {
      issues.push({
        level: 'error',
        elementId: el.id,
        message: english ? `Element "${el.label || el.id}" extends outside the canvas [0..${width}, 0..${height}].`
          : `元素「${el.label || el.id}」超出画布边界 [0..${width}, 0..${height}]。`,
      });
    } else if (rotation) {
      issues.push({
        level: 'warning',
        elementId: el.id,
        message: english ? `Element "${el.label || el.id}" is rotated ${rotation}°. MOSS uses its axis-aligned bounding box. The angle is retained in the semantic description.`
          : `元素「${el.label || el.id}」旋转了 ${rotation}°，MOSS 坐标已转为外接矩形，倾斜角度已保留在语义说明中。`,
      });
    }

    if (!el.caption.trim()) {
      issues.push({
        level: 'warning',
        elementId: el.id,
        message: english ? `Element "${el.label || el.id}" is missing a visual description (caption).`
          : `元素「${el.label || el.id}」未填写外观描述 (caption)。`,
      });
    }

    if (el.kind === 'text' && (!el.text || !el.text.trim())) {
      issues.push({
        level: 'warning',
        elementId: el.id,
        message: english ? `Text block "${el.label || el.id}" is missing the text to render (text).`
          : `文字块「${el.label || el.id}」未填写需要渲染的文字 (text)。`,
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
    throw new Error(locale === 'en' ? 'JSON must contain a valid items array.' : 'JSON 缺少有效的 items 数组');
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
      throw new Error(locale === 'en' ? `Item ${idx + 1} has an invalid bbox.` : `第 ${idx + 1} 个元素的 bbox 格式无效`);
    }
    const tuple = rawBbox as [number, number, number, number];
    const bbox: BBoxXYXY = isCentralizedYxyx
      ? centralizedYxyxToXyxy(tuple, width, height)
      : tuple;
    if (!bbox.every(Number.isFinite) || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) {
      throw new Error(locale === 'en' ? `Item ${idx + 1} bbox must have finite coordinates and satisfy x1 < x2 and y1 < y2.`
        : `第 ${idx + 1} 个元素的 bbox 坐标须为有限数字，且满足 x1 < x2 和 y1 < y2`);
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
