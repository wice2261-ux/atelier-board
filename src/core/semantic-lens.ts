import {
  AtelierBoardDocument,
  CritiqueOp,
  CritiqueSourceContext,
  effectiveCritiqueStrategy,
  hasRestoreComparison,
  DraftElementKind,
  clampBBox,
  describeSpatialPosition,
  describeVectorDirection,
  draftOrder,
  getAreaRatio,
  normalizeBBox,
  normalizeRotation,
  rotatedBBoxBounds,
  openItems,
  referenceSourceVectors,
  type BBoxXYXY,
  type DraftElement,
  type CritiqueItem,
  type ReferenceClipBinding,
  VECTOR_KIND_LABELS,
  resolveBoardLocale,
  draftKindLabel,
  vectorKindLabel,
  referenceRoleLabel,
  referenceRoleShortLabel,
  critiqueStrategyLabel,
  targetModelLabel,
  targetModelSyntaxHint,
  promptLanguageLabel,
  shotSizeLabel,
  cameraAngleLabel,
  lensFeelLabel,
  dofModeLabel,
  describeFacingYaw,
  lightTempLabel,
  lightQualityLabel,
  sketchKindLabel,
  hasActivePalette,
  paletteKeyLabel,
  paletteSaturationLabel,
  paletteRoleLabel,
  type BoardLocale,
} from './schema';
import { parseSourceMossDraft } from './comfy-metadata';
import { compileMossLayout } from './moss-compiler';
import { compileRegionalLayout } from './regional-compiler';
import { describeSketchGeometry } from './sketch';
import { describeHexColor, resolveSwatchPercentages } from './palette';


export function describeRotation(rotation: number | undefined, locale: BoardLocale): string {
  const angle = normalizeRotation(rotation);
  if (!angle) return '';
  const magnitude = Math.abs(angle);
  const diagonal = magnitude >= 25 && magnitude <= 65;
  return locale === 'en'
    ? `tilted ${angle > 0 ? 'clockwise' : 'counter-clockwise'} ${magnitude}°${diagonal ? ' (diagonal tilt)' : ''}`
    : `${angle > 0 ? '顺时针' : '逆时针'}倾斜 ${magnitude}°${diagonal ? '（对角斜构图）' : ''}`;
}

function describePlacement(box: BBoxXYXY, rotation: number | undefined, width: number, height: number, locale: BoardLocale): string {
  const bounds = rotatedBBoxBounds(box, rotation);
  const [x1, y1, x2, y2] = bounds;
  const overflow = x1 < 0 || y1 < 0 || x2 > width || y2 > height;
  const visible = overflow ? clampBBox(bounds, width, height) : bounds;
  return [
    describeSpatialPosition(visible, width, height, locale),
    describeRotation(rotation, locale),
    overflow ? (locale === 'en' ? 'extends past canvas edge' : '部分延伸出画幅') : '',
  ].filter(Boolean).join(locale === 'en' ? ', ' : '，');
}

function signedDegrees(angle: number): string {
  return `${angle > 0 ? '+' : ''}${angle}°`;
}

const KIND_LABELS: Record<DraftElementKind, string> = {
  subject: '主体',
  text: '文字块',
  region: '背景/区域',
  foreground: '前景遮挡',
};

const DRAFT_MODE_LABELS: Record<AtelierBoardDocument['outputIntent'], string> = {
  'spatial-discussion': '前期构图草案',
  'moss-layout-json': 'MOSS JSON 布局草案',
  'regional-area': '通用区域布局（ComfyUI Area）',
};

const CRITIQUE_OP_LABELS: Record<CritiqueOp, string> = {
  fix: 'FIX 修正问题',
  move: 'MOVE 位移/缩放',
  lock: 'LOCK 保持不变',
  add: 'ADD 新增/替换',
  remove: 'DEL 移除物体',
};

const SOURCE_LABELS: Record<CritiqueSourceContext['source'], string> = {
  'comfyui-png': 'ComfyUI PNG 自动提取',
  'a1111-png': 'A1111 / Forge PNG 自动提取',
  'novelai-png': 'NovelAI PNG 自动提取',
  'image-exif': '图像 EXIF / XMP 自动提取',
  manual: '手动填入',
  'atelier-ai': 'AI 回写',
};

const HIDDEN_REFERENCE = '画布已隐藏';

function hiddenReferenceText({ role }: ReferenceClipBinding, locale: BoardLocale) {
  const styleOnly = role === 'lighting' || role === 'style';
  if (locale === 'en') return styleOnly ? 'Hidden on canvas. Use only as a lighting or style reference.' : 'Hidden on canvas';
  return styleOnly ? `${HIDDEN_REFERENCE}，仅作光影/风格等非构图参考` : HIDDEN_REFERENCE;
}

function orderedReferences(doc: AtelierBoardDocument) {
  return [...(doc.references ?? [])].sort((a, b) => a.code.localeCompare(b.code));
}

function referenceFlipLabels(reference: ReferenceClipBinding | undefined, locale: BoardLocale): string[] {
  const labels: string[] = [];
  if (reference?.flipX) labels.push(locale === 'en' ? 'Flipped H' : '水平镜像');
  if (reference?.flipY) labels.push(locale === 'en' ? 'Flipped V' : '垂直翻转');
  return labels;
}

function referenceTag(doc: AtelierBoardDocument, assetId: string | undefined, reference?: ReferenceClipBinding) {
  const asset = doc.references?.find(asset => asset.id === assetId);
  if (!asset) return '';
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const dimension = reference && reference.role !== 'none' ? ` · ${referenceRoleShortLabel(reference.role, locale)}` : '';
  const hidden = reference?.visible === false ? ` · ${english ? 'Hidden on canvas' : HIDDEN_REFERENCE}` : '';
  const flips = referenceFlipLabels(reference, locale).map(label => ` · ${label}`).join('');
  return ` [${english ? 'Ref' : '参考 Ref'} ${asset.code}${dimension}${hidden}${flips}]`;
}

const DRAFT_MODE_EN: Record<AtelierBoardDocument['outputIntent'], string> = {
  'spatial-discussion': 'Draft Layout',
  'moss-layout-json': 'MOSS JSON Layout Draft',
  'regional-area': 'Regional Area / ComfyUI',
};
const CRITIQUE_OP_EN: Record<CritiqueOp, string> = {
  fix: 'FIX Correct an issue', move: 'MOVE Reposition or scale',
  lock: 'LOCK Keep unchanged', add: 'ADD Add or replace', remove: 'DEL Remove element',
};
const SOURCE_EN: Record<CritiqueSourceContext['source'], string> = {
  'a1111-png': 'Extracted from A1111 / Forge PNG',
  'novelai-png': 'Extracted from NovelAI PNG',
  'image-exif': 'Extracted from image EXIF / XMP',
  'comfyui-png': 'Extracted from ComfyUI PNG', manual: 'Manually entered', 'atelier-ai': 'Synced by AI',
};

function draftReferenceTag(doc: AtelierBoardDocument, { reference }: DraftElement) {
  return referenceTag(doc, reference?.assetId, reference);
}

function critiqueReferenceTag(doc: AtelierBoardDocument, { reference, referenceAssetId }: CritiqueItem) {
  return referenceTag(doc, reference?.assetId ?? referenceAssetId, reference);
}

function numberedLabel(element: Pick<DraftElement, 'label'>, index: number, fallback: string): string {
  return `#${index + 1} ${element.label.trim() || fallback}`;
}

function appendCameraSection(lines: string[], doc: AtelierBoardDocument, locale: BoardLocale) {
  const camera = doc.camera;
  if (!camera) return;
  const english = locale === 'en';
  const { shotSize, angle, lens, dof, focusElementId, horizon } = camera;
  const fields: string[] = [];
  const add = (label: string, value: string) => fields.push(label + (english ? ': ' : '：') + value);
  if (shotSize && shotSize !== 'auto') add(english ? 'Shot size' : '景别', shotSizeLabel(shotSize, locale));
  if (angle && angle !== 'auto') add(english ? 'Camera angle' : '机位俯仰', cameraAngleLabel(angle, locale));
  if (lens && lens !== 'auto') add(english ? 'Lens feel' : '焦段感', lensFeelLabel(lens, locale));
  if (dof && dof !== 'auto') add(english ? 'Depth of field' : '景深', dofModeLabel(dof, locale));
  if (focusElementId) {
    const layers = draftOrder(doc);
    const index = layers.findIndex(element => element.id === focusElementId);
    if (index >= 0) add(english ? 'Focus' : '对焦', numberedLabel(layers[index], index, english ? 'Untitled' : '未命名'));
  }
  if (horizon?.enabled) {
    const percent = (ratio: number) => `${Math.round(ratio * 1000) / 10}%`;
    const pitch = horizon.y < 0.45 ? (english ? 'downward tilt' : '俯拍倾向')
      : horizon.y > 0.55 ? (english ? 'upward tilt' : '仰拍倾向')
        : (english ? 'near-level tilt' : '接近平视');
    add(english ? 'Horizon' : '视平线', english ? `${percent(horizon.y)} down from the top (${pitch})`
      : `距画幅顶部 ${percent(horizon.y)}（${pitch}）`);
    if (horizon.rollDeg !== undefined) add(english ? 'Dutch angle' : '荷兰角', signedDegrees(horizon.rollDeg));
    if (horizon.vanishingPointX !== undefined) {
      const x = percent(horizon.vanishingPointX);
      add(english ? 'One-point vanishing point' : '单点灭点',
        english ? `${x} from the left along the horizon` : `沿视平线在距画幅左缘 ${x} 处汇聚`);
    }
  }
  if (fields.length) {
    lines.push('', english ? '### Camera and Perspective' : '### 摄影与透视', ...fields.map(field => `- ${field}`));
  }
}

function appendPaletteSection(lines: string[], { palette }: AtelierBoardDocument, locale: BoardLocale) {
  if (!palette || !hasActivePalette(palette)) return;
  const en = locale === 'en';
  lines.push('', en ? '### Color Palette & Value' : '### 色彩与明度基调');
  if (palette.key && palette.key !== 'auto') {
    lines.push(en ? `- Value: ${paletteKeyLabel(palette.key, locale)}` : `- 明度影调：${paletteKeyLabel(palette.key, locale)}`);
  }
  if (palette.saturation && palette.saturation !== 'auto') {
    lines.push(en ? `- Saturation: ${paletteSaturationLabel(palette.saturation, locale)}`
      : `- 饱和度倾向：${paletteSaturationLabel(palette.saturation, locale)}`);
  }
  const percentages = palette.swatches.some(({ weight }) => weight !== undefined)
    ? resolveSwatchPercentages(palette.swatches) : undefined;
  for (const [index, { role, name, hex }] of palette.swatches.entries()) {
    const color = name?.trim() || describeHexColor(hex, locale);
    lines.push(`- ${paletteRoleLabel(role, locale)}${en ? ': ' : '：'}${color} (${hex}${percentages ? `, ${percentages[index]}%` : ''})`);
  }
}

function appendDraftFacing(lines: string[], element: DraftElement, locale: BoardLocale) {
  if (element.facingYaw !== undefined) {
    lines.push(`${locale === 'en' ? '   - Subject facing: ' : '   - 主体水平朝向：'}${describeFacingYaw(element.facingYaw, locale)}`);
  }
}

/**
 * 语义透镜（Semantic Lens）：
 * 将画板内部状态提纯为面向 prompt-atelier 的高信噪比 Markdown 上下文，
 * 避免将 UI 状态噪音塞给 LLM，并与烘焙标注图（annotated.png）的编号一一对应。
 */
export function buildSemanticContext(doc: AtelierBoardDocument, locale?: BoardLocale): string {
  if (locale !== undefined) doc = { ...doc, locale: resolveBoardLocale(locale) };
  if (doc.mode === 'critique') {
    return buildCritiqueMarkdown(doc);
  }
  if (doc.outputIntent === 'moss-layout-json') {
    return buildMossDraftMarkdown(doc);
  }
  if (doc.outputIntent === 'regional-area') {
    return buildRegionalDraftMarkdown(doc);
  }
  return buildSpatialDiscussionMarkdown(doc);
}

export function buildCompactSubmissionSummary(doc: AtelierBoardDocument, override?: BoardLocale): string {
  if (override !== undefined) doc = { ...doc, locale: resolveBoardLocale(override) };
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const { critique } = doc;
  const source = readSourceContext(doc);
  const lines = [english ? '## Atelier Board · Submitted to Studio' : '## Atelier Board · 提交给画室'];
  const oneLine = (value: string) => {
    const text = value.trim().replace(/\s+/g, ' ');
    return text.length > 160 ? text.slice(0, 160) + '…' : text;
  };
  if (doc.mode === 'critique') {
    lines.push(
      english ? `- Mode: Critique & Diff · Round ${critique.round}` : `- 模式：出图差异反馈 · 第 ${critique.round} 轮`,
      `${english ? '- Edit strategy: ' : '- 改稿策略：'}${critiqueStrategyLabel(effectiveCritiqueStrategy(critique), locale)}`,
      `${english ? '- Base image: ' : '- 底图：'}${oneLine(critique.imageName || (english ? 'Untitled render' : '未命名产出图'))}`,
      `${english ? '- Source: ' : '- 来源：'}${source ? (english ? SOURCE_EN : SOURCE_LABELS)[source.context.source] : english ? 'Unavailable' : '未提供'}`,
    );
    openItems(doc).forEach((item, index) => {
      lines.push(`- #${index + 1} [${(english ? CRITIQUE_OP_EN : CRITIQUE_OP_LABELS)[item.op]}] ${oneLine(item.label || (english ? 'Local area' : '局部区域'))}${critiqueReferenceTag(doc, item)} · ${oneLine(item.comment) || (english ? 'See annotation' : '请查看标注')}`);
    });
  } else {
    lines.push(`${english ? '- Mode: ' : '- 模式：'}${(english ? DRAFT_MODE_EN : DRAFT_MODE_LABELS)[doc.outputIntent]}`);
    if (source) lines.push(`${english ? '- Linked base prompt: ' : '- 关联基底：'}${(english ? SOURCE_EN : SOURCE_LABELS)[source.context.source]}`);
    draftOrder(doc).forEach((element, index) => {
      const kind = english ? draftKindLabel(element.kind, locale) : KIND_LABELS[element.kind];
      const description = oneLine(element.caption) || oneLine(element.text ?? '') || (english ? 'See annotation' : '请查看标注');
      lines.push(`- #${index + 1} [${kind}] ${oneLine(element.label || (english ? 'Untitled' : '未命名'))}${element.locked ? ' [LOCK]' : ''}${draftReferenceTag(doc, element)} · ${description}`);
    });
  }
  const { width, height } = doc.canvas;
  doc.vectors?.forEach((vector, index) => {
    const direction = describeVectorDirection(vector, width, height, locale);
    const kind = english ? vectorKindLabel(vector.kind, locale) : VECTOR_KIND_LABELS[vector.kind];
    lines.push(`- V${index + 1} [${kind}] ${oneLine(vector.label) || (english ? 'Untitled' : '未命名')} · ${direction}`);
  });
  doc.sketches?.forEach((stroke, index) => {
    const label = oneLine(stroke.label) || (english ? 'Untitled' : '未命名');
    lines.push(`- S${index + 1} [${sketchKindLabel(stroke.kind, locale)}] ${label} · ${describeSketchGeometry(stroke, width, height, locale)}`);
  });
  const references = orderedReferences(doc);
  if (references.length) {
    const items = openItems(doc);
    const entries = [...draftOrder(doc), ...items];
    const referenceLabels = references.map(asset => {
      const roles = new Set(entries.flatMap(({ reference }) => reference?.assetId === asset.id ? [reference.role] : []));
      const custom = roles.delete('none');
      const wholeImage = items.some(item => !item.reference && item.referenceAssetId === asset.id);
      const fallback = english ? (custom ? 'In use' : wholeImage ? 'Critique reference' : 'Unused')
        : (custom ? '已取用' : wholeImage ? '挑刺参考' : '未取用');
      const uses = [...roles].map(role => referenceRoleShortLabel(role, locale)).join('/') || fallback;
      return `Ref ${asset.code}(${uses})`;
    });
    lines.push(`${english ? '- Reference assets: ' : '- 参考素材：'}${referenceLabels.join(', ')}`);
  }
  const details = [english ? 'full semantic context' : '完整语义稿'];
  if (source?.hasPrompt) details.push(english ? 'base prompt' : '基底提示词');
  if (source?.parameters.length) details.push(english ? 'generation settings' : '基底生成参数');
  details.push(english ? 'annotated image' : '高清标注图');
  if (doc.mode === 'critique' && critique.targetImageName) details.push(english ? 'pinned restoration target' : '已钉住的复原目标图');
  if (references.length) details.push(english ? 'reference collage (reference-sheet.png)' : '多图参考拼版 reference-sheet.png');
  lines.push('', english ? `Call get_board_state to read the ${details.join(', ')}.` : `请调用 get_board_state 读取${details.join('、')}。`);
  return lines.join('\n');
}

export const buildCompactBoardSummary = buildCompactSubmissionSummary;

function appendVectorsSection(lines: string[], doc: AtelierBoardDocument) {
  if (!doc.vectors?.length) return;
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const { width, height } = doc.canvas;
  const entries = doc.mode === 'draft' ? draftOrder(doc) : openItems(doc);
  const entryIndex = new Map(entries.map((entry, index) => [entry.id, index]));
  const anchorLabel = (id: string | undefined) => {
    const index = id === undefined ? undefined : entryIndex.get(id);
    const fallback = doc.mode === 'draft' ? (english ? 'Untitled' : '未命名') : (english ? 'Local area' : '局部区域');
    return index === undefined ? undefined : numberedLabel(entries[index], index, fallback);
  };
  lines.push('', english ? '### Lighting, Gaze, and Direction (Vector Arrows V1, V2, …)' : '### 光影、视线与物体指向（矢量箭头，对应标注图 V1/V2…）');
  doc.vectors.forEach((vector, index) => {
    const kind = english ? vectorKindLabel(vector.kind, locale) : VECTOR_KIND_LABELS[vector.kind];
    lines.push(
      `- **V${index + 1} [${kind}] ${vector.label.trim() || (english ? 'Untitled' : '未命名')}**`,
      `${english ? '  - Direction: ' : '  - 方向：'}${describeVectorDirection(vector, width, height, locale)}`,
      `${english ? '  - Endpoints: ' : '  - 起止坐标：'}\`[${vector.from.join(', ')}]\` → \`[${vector.to.join(', ')}]\``,
      `${english ? '  - Note: ' : '  - 说明：'}${vector.comment.trim() || (english ? '(none)' : '（未填写）')}`,
    );
    const from = anchorLabel(vector.fromAnchor?.elementId);
    const to = anchorLabel(vector.toAnchor?.elementId);
    if (from || to) {
      lines.push(`${english ? '  - Anchored: ' : '  - 绑定关系：'}${from ?? (english ? 'Start' : '起点')} → ${to ?? (english ? 'End' : '终点')}`);
    }
    if (doc.mode === 'draft' && vector.kind === 'gaze' && vector.fromAnchor) {
      const subject = doc.draftElements.find(element => element.id === vector.fromAnchor?.elementId);
      if (subject?.facingYaw !== undefined) {
        lines.push(english ? '  - Treat body orientation and gaze direction separately (e.g. looking back or turning the head).'
          : '  - 分别处理身体朝向与视线指向（如回眸或转头）。');
      }
    }
    if (vector.kind === 'light') {
      const { lightTemp, lightQuality, lightColor } = vector;
      const character = [
        lightTemp && lightTemp !== 'auto' ? lightTempLabel(lightTemp, locale) : '',
        lightQuality && lightQuality !== 'auto' ? lightQualityLabel(lightQuality, locale) : '',
        lightColor,
      ].filter(Boolean);
      if (character.length) lines.push(`${english ? '  - Light character: ' : '  - 光色与光质：'}${character.join(' · ')}`);
    }
  });
}

function appendSketchesSection(lines: string[], doc: AtelierBoardDocument) {
  if (!doc.sketches?.length) return;
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const { width, height } = doc.canvas;
  lines.push('', english ? '### Freehand Sketches & Flow Curves (S1, S2, … on Annotated Image)' : '### 构图草图与动线（对应标注图 S1/S2…）');
  doc.sketches.forEach((stroke, index) => {
    lines.push(`- **S${index + 1} [${sketchKindLabel(stroke.kind, locale)}] ${stroke.label.trim() || (english ? 'Untitled' : '未命名')}**`,
      `  - ${describeSketchGeometry(stroke, width, height, locale)}`);
    if (stroke.comment.trim()) lines.push(`${english ? '  - Note: ' : '  - 说明：'}${stroke.comment.trim()}`);
  });
}

function appendReferencesSection(lines: string[], doc: AtelierBoardDocument) {
  const assets = orderedReferences(doc);
  if (!assets.length) return;
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const layers = draftOrder(doc);
  const items = openItems(doc);
  const { width, height } = doc.canvas;
  lines.push('', english ? '### Reference Collage and Asset Usage (reference-sheet.png)' : '### 多图参考取用清单（对应参考拼版 reference-sheet.png）');
  for (const { id, code, name, naturalWidth, naturalHeight } of assets) {
    lines.push(`- **Ref ${code} · ${name || (english ? 'Untitled asset' : '未命名素材')}**`);
    let used = false;
    function appendClip(title: string, reference: ReferenceClipBinding, box: BBoxXYXY, rotation?: number, note?: string) {
      used = true;
      const { cropBbox, role, visible } = reference;
      const isFull = cropBbox[0] === 0 && cropBbox[1] === 0 && cropBbox[2] === naturalWidth && cropBbox[3] === naturalHeight;
      const crop = isFull ? (english ? 'Full image' : '整图')
        : `${english ? 'Partial crop' : '局部区'} · ${describeSpatialPosition(cropBbox, naturalWidth, naturalHeight, locale)}`;
      const position = visible ? describePlacement(box, rotation, width, height, locale) : hiddenReferenceText(reference, locale);
      const dimension = role === 'none' ? '' : ` · ${referenceRoleLabel(role, locale)}`;
      const flips = referenceFlipLabels(reference, locale).map(label => ` · ${label}`).join('');
      lines.push(english ? `  - ${title}${dimension} · Crop: ${crop} · Canvas placement: ${position}${flips}`
        : `  - ${title}${dimension} · 裁剪区：${crop} · 主画布落位：${position}${flips}`);
      const sourceVectors = referenceSourceVectors(reference);
      if (flips) {
        const axes = [
          reference.flipX && (english ? 'left/right' : '左右'),
          reference.flipY && (english ? 'top/bottom' : '上下'),
        ].filter(Boolean).join(english ? ' and ' : '及');
        const sourceNote = english ? ' Source image arrows follow the original image direction.' : '源图箭头按原图方向计。';
        lines.push((english
          ? `    - On the main canvas, ${axes} are reversed relative to the original in reference-sheet.png.`
          : `    - 主画布贴片与 reference-sheet.png 中的原图${axes}相反。`) + (sourceVectors.length ? sourceNote : ''));
      }
      if (note?.trim()) lines.push(`${english ? '    - Reference note: ' : '    - 参考说明：'}${note.trim()}`);
      for (const vector of sourceVectors) {
        const direction = describeVectorDirection(vector, naturalWidth, naturalHeight, locale);
        lines.push(english ? `    - Source image arrow (${vectorKindLabel(vector.kind, locale)}): ${direction}`
          : `    - 源图箭头（${VECTOR_KIND_LABELS[vector.kind]}）：${direction}`);
      }
    }
    layers.forEach(({ reference, label, bbox, rotation, caption }, index) => {
      if (reference?.assetId === id) {
        appendClip(`${english ? 'Layer' : '图层'} #${index + 1} ${label || (english ? 'Untitled' : '未命名')}`, reference, bbox, rotation, doc.mode === 'critique' ? caption : undefined);
      }
    });
    items.forEach(({ reference, referenceAssetId, label, op, actualBbox, actualRotation, comment }, index) => {
      const title = `${english ? 'Critique' : '挑刺项'} #${index + 1} ${label || (english ? 'Local area' : '局部区域')}`;
      if (reference?.assetId === id) {
        appendClip(`${title} [${op.toUpperCase()}]`, reference, actualBbox, actualRotation, doc.mode === 'draft' ? comment : undefined);
      } else if (!reference && referenceAssetId === id) {
        used = true;
        lines.push(`  - ${title} · ${english ? 'Full-image reference' : '整图参考'}`);
      }
    });
    if (!used) lines.push(english ? '  - No linked layers or critique items' : '  - 尚未关联图层或挑刺项');
  }
}

function appendPromptProfile(lines: string[], doc: AtelierBoardDocument, locale: BoardLocale) {
  const profile = doc.promptProfile;
  if (!profile || (profile.targetModel === 'auto' && profile.promptLanguage === 'auto')) return;
  const { targetModel, customModel, promptLanguage } = profile;
  const english = locale === 'en';
  lines.push(
    (english ? '- **Target model**: ' : '- **目标模型**：') + targetModelLabel(targetModel, locale, customModel),
    (english ? '- **Prompt syntax**: ' : '- **提示词语法**：') + targetModelSyntaxHint(targetModel, locale),
    (english ? '- **Prompt language preference**: ' : '- **提示词语言偏好**：') + promptLanguageLabel(promptLanguage, locale),
  );
}

/** 1. 前期画面讨论（纯画面空间参考，不强走 JSON） */
function buildSpatialDiscussionMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const { canvas, summary } = doc;
  const sorted = draftOrder(doc);
  const lines: string[] = [
    english ? '## [Atelier Board · Draft Layout]' : '## [Atelier Board · 前期构图草案]',
    english ? '- **Mode**: Spatial and composition review. Use natural-language paragraphs or tags in prompt-atelier.'
      : '- **模式**：空间关系与构图讨论（纯画面，请按 prompt-atelier 走自然语言段落/标签，勿强转 JSON）',
    english ? `- **Target canvas**: ${canvas.width} × ${canvas.height}${summary.meta.length ? ` (tags: ${summary.meta.join(', ')})` : ''}`
      : `- **目标画幅**：${canvas.width} × ${canvas.height}${summary.meta.length ? `（标签：${summary.meta.join(', ')}）` : ''}`,
  ];

  appendPromptProfile(lines, doc, locale);

  if (summary.visualFocus.trim()) {
    lines.push(`${english ? '- **Visual focus**: ' : '- **视觉重点**：'}${summary.visualFocus.trim()}`);
  }
  if (summary.feeling.trim()) {
    lines.push(`${english ? '- **Mood**: ' : '- **体验感受**：'}${summary.feeling.trim()}`);
  }
  if (summary.caption.trim()) {
    lines.push(`${english ? '- **Scene summary**: ' : '- **画面概述**：'}${summary.caption.trim()}`);
  }

  appendPaletteSection(lines, doc, locale);
  appendCameraSection(lines, doc, locale);
  lines.push('', english ? '### Layout Elements (Back to Front, Numbered on the Annotated Image)' : '### 画面元素分布（按由后到前层级排列，对应标注图编号）');

  if (sorted.length === 0) {
    lines.push(english ? '(No layout boxes drawn)' : '（当前未绘制元素框）');
  } else {
    sorted.forEach((el, idx) => {
      const posDesc = el.reference?.visible === false ? hiddenReferenceText(el.reference, locale)
        : `${describePlacement(el.bbox, el.rotation, canvas.width, canvas.height, locale)}${english ? ', coordinates ' : '，坐标 '}\`[${el.bbox.map(Math.round).join(', ')}]\``;
      const lockTag = el.locked ? ' [LOCK]' : '';
      const textPart = el.text?.trim() ? `${english ? ' | On-image text: ' : ' ｜ 画面文字：'}"${el.text.trim()}"` : '';
      const kind = english ? draftKindLabel(el.kind, locale) : KIND_LABELS[el.kind];
      lines.push(
        `${idx + 1}. **#${idx + 1} [${kind}] ${el.label || (english ? 'Untitled' : '未命名')}${lockTag}${draftReferenceTag(doc, el)}**`,
        `${english ? '   - Position and coverage: ' : '   - 位置与占比：'}${posDesc}`,
        `${english ? '   - Appearance/content: ' : '   - 外观/内容：'}${el.caption.trim() || (english ? '(To refine in Studio)' : '（待与画室共同补充）')}${textPart}`,
      );
      appendDraftFacing(lines, el, locale);
    });
  }

  const locked = sorted.filter((e) => e.locked);
  if (locked.length > 0) {
    lines.push('', english ? '### Locked Elements (LOCK)' : '### 用户锁定项 (LOCK)');
    lines.push(locked.map((e) => `- ${e.label || e.id}`).join('\n'));
  }

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  appendSourceContextSection(lines, doc);
  lines.push(
    '',
    english ? '> Use the attached composition sketch and layout details to continue discussing or drafting in `prompt-atelier`.'
      : '> 提示：请结合附带的构图草图与以上空间分布，按 `prompt-atelier` 流程继续讨论或成稿。',
  );

  return lines.join('\n');
}

/** 2. 前期版式稿（MOSS JSON 布局模式） */
function buildMossDraftMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const compiled = compileMossLayout(doc);
  const lines: string[] = [
    english ? '## [Atelier Board · MOSS JSON Layout Draft]' : '## [Atelier Board · MOSS JSON 布局草案]',
    english ? '- **Mode**: Structured layout following `prompt-atelier/references/json-layout.md`.'
      : '- **模式**：结构化版式稿（对齐 `prompt-atelier/references/json-layout.md`）',
    `${english ? '- **Workflow canvas**: ' : '- **工作流画幅**：'}${doc.canvas.width} × ${doc.canvas.height}`,
    validationStatus(compiled.valid, locale),
  ];
  appendPromptProfile(lines, doc, locale);
  appendPaletteSection(lines, doc, locale);
  appendCameraSection(lines, doc, locale);

  if (compiled.issues.length > 0) {
    lines.push('', english ? '### Validation Issues' : '### 校验提示');
    for (const issue of compiled.issues) {
      lines.push(`- [${issue.level.toUpperCase()}] ${issue.message}`);
    }
  }

  lines.push('', english ? '### Layout Blocks (Numbered on the Annotated Image)' : '### 各块说明（与标注图编号对应）');
  const sorted = draftOrder(doc);
  sorted.forEach((el, idx) => {
    const posDesc = el.reference?.visible === false ? hiddenReferenceText(el.reference, locale)
      : describePlacement(el.bbox, el.rotation, doc.canvas.width, doc.canvas.height, locale);
    const textPart = el.text?.trim() ? `${english ? ' | Text to render: ' : ' ｜ 渲染文字：'}\`${el.text}\`` : '';
    lines.push(
      `${idx + 1}. **#${idx + 1} ${el.label || el.kind}${el.locked ? ' [LOCK]' : ''}${draftReferenceTag(doc, el)}**${english ? ': ' : '：'}${posDesc} — ${el.caption.trim() || (english ? '(English caption needed)' : '（待补英文 caption）')}${textPart}`,
    );
    appendDraftFacing(lines, el, locale);
  });

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  lines.push(
    '',
    english ? '### Compiled Single-Line MOSS JSON (abs_centralized / yxyx)' : '### 当前编译出的 MOSS 模型单行 JSON（abs_centralized / yxyx）',
    '```json',
    compiled.finalSingleLineJson,
    '```',
  );
  appendSourceContextSection(lines, doc);
  lines.push(
    '',
    english ? '> Refine the English `caption`, preserve the original `text`, and keep the coordinates aligned with this layout.'
      : '> 提示：请协助润色英文 `caption`（保留 `text` 原文），并保持坐标符合上述版式布局。',
  );

  return lines.join('\n');
}

function validationStatus(valid: boolean, locale: BoardLocale): string {
  if (locale === 'en') return `- **Validation**: ${valid ? 'Passed' : 'Fix the errors before using this layout'}`;
  return `- **校验状态**：${valid ? '通过' : '存在错误，需修正后使用'}`;
}

/** 通用区域布局及其在标注图上的位置。 */
function buildRegionalDraftMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const { width, height } = doc.canvas;
  const compiled = compileRegionalLayout(doc);
  const lines = [
    english ? '## [Atelier Board · Regional Area / ComfyUI]' : '## [Atelier Board · 通用区域布局（ComfyUI Area）]',
    `${english ? '- **Workflow canvas**: ' : '- **工作流画幅**：'}${width} × ${height}`,
    validationStatus(compiled.valid, locale),
  ];
  appendPromptProfile(lines, doc, locale);
  appendPaletteSection(lines, doc, locale);
  appendCameraSection(lines, doc, locale);

  if (compiled.issues.length) {
    lines.push('', english ? '### Validation Issues' : '### 校验提示');
    for (const issue of compiled.issues) {
      lines.push(`- [${issue.level.toUpperCase()}] ${issue.message}`);
    }
  }

  lines.push('', english ? '### Regions (Numbered on the Annotated Image)' : '### 区域说明（与标注图编号对应）');
  const regionsByNumber = new Map(compiled.payload?.regions.map(region => [region.index, region]));
  const sorted = draftOrder(doc);
  if (!sorted.length) lines.push(english ? '(No region boxes drawn)' : '（当前未绘制区域框）');
  sorted.forEach((element, index) => {
    const position = element.reference?.visible === false ? hiddenReferenceText(element.reference, locale)
      : describePlacement(element.bbox, element.rotation, width, height, locale);
    const label = element.label.trim() || (english ? draftKindLabel(element.kind, locale) : KIND_LABELS[element.kind]);
    const lockTag = element.locked ? ' [LOCK]' : '';
    const text = element.text?.trim() ? `${english ? ' | Text to render: ' : ' ｜ 渲染文字：'}${element.text}` : '';
    lines.push(
      `${index + 1}. **#${index + 1} ${label}${lockTag}${draftReferenceTag(doc, element)}**${english ? ': ' : '：'}${position}`,
      `${english ? '   - Appearance/content: ' : '   - 外观/内容：'}${element.caption.trim() || (english ? '(none)' : '（未填写）')}${text}`,
    );
    appendDraftFacing(lines, element, locale);
    const region = regionsByNumber.get(index + 1);
    if (region) {
      const { area_px_8: px, bbox_xyxy_norm: bbox } = region;
      lines.push(
        `${english ? '   - ConditioningSetArea (8-pixel alignment): ' : '   - ConditioningSetArea（8 像素对齐）：'}x=${px.x}, y=${px.y}, width=${px.width}, height=${px.height}${region.strength !== 1 ? `, strength=${region.strength}` : ''}`,
        `${english ? '   - Normalized [x1, y1, x2, y2]: ' : '   - 归一化 [x1, y1, x2, y2]：'}\`[${bbox.join(', ')}]\``,
      );
    }
  });

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  if (compiled.valid) {
    lines.push('', english ? '### Regional Area JSON (atelier-regional-area/v1)' : '### 通用区域 JSON（atelier-regional-area/v1）', '```json', compiled.formattedJson, '```');
  }
  appendSourceContextSection(lines, doc);
  if (english) lines.push('', '> Use the annotated image and region coordinates to refine the regional prompts and retain locked elements.');
  return lines.join('\n');
}

export function sourceParameterLabels(context: CritiqueSourceContext, locale: BoardLocale = 'zh'): string[] {
  const english = locale === 'en';
  const loras = context.loras?.filter(lora => lora.name.trim()).map(lora => {
    const weights = [
      lora.strengthModel !== undefined && ((english ? 'Model ' : '模型 ') + lora.strengthModel),
      lora.strengthClip !== undefined && ('CLIP ' + lora.strengthClip),
    ].filter(Boolean);
    if (!weights.length) return lora.name;
    return lora.name + (english ? ' (' + weights.join(', ') + ')' : '（' + weights.join('，') + '）');
  });
  const size = context.width !== undefined && context.height !== undefined
    ? context.width + ' × ' + context.height
    : context.width !== undefined ? (english ? 'width ' : '宽 ') + context.width
      : context.height !== undefined ? (english ? 'height ' : '高 ') + context.height : undefined;
  const fields: [string, string | number | undefined][] = [
    [english ? 'Model' : '模型', context.model], ['LoRA', loras?.join(english ? ', ' : '、')], ['Sampler', context.sampler],
    ['Scheduler', context.scheduler], ['Steps', context.steps], ['CFG', context.cfg],
    ['Guidance', context.guidance], ['Shift', context.shift], ['Seed', context.seed], [english ? 'Size' : '尺寸', size],
  ];
  return fields.filter(([, value]) => typeof value === 'number' || value?.trim())
    .map(([label, value]) => label + ' ' + value);
}

function promptBlock(label: string, prompt: string, language = ''): string[] {
  let fenceLength = 3;
  for (const match of prompt.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, match[0].length + 1);
  const fence = '`'.repeat(fenceLength);
  return ['', '**' + label + '**', '', fence + language, prompt, fence];
}

function readSourceContext(doc: AtelierBoardDocument) {
  const context = doc.critique.sourceContext;
  if (!context) return;
  const parameters = sourceParameterLabels(context, resolveBoardLocale(doc.locale));
  const hasPrompt = Boolean(context.positivePrompt.trim() || context.negativePrompt?.trim());
  if (hasPrompt || parameters.length) return { context, parameters, hasPrompt };
}

function appendSourceContextSection(lines: string[], doc: AtelierBoardDocument) {
  const source = readSourceContext(doc);
  if (!source) return false;

  const english = resolveBoardLocale(doc.locale) === 'en';
  const { context, parameters } = source;
  const label = (english ? SOURCE_EN : SOURCE_LABELS)[context.source];
  lines.push('', doc.mode === 'draft'
    ? (english ? `### Linked Base Prompt Context (Source: ${label})` : `### 关联基底上下文（来源：${label}，供延续原图设定参考）`)
    : (english ? `### Original Image Context (Source: ${label})` : `### 原图基底上下文（来源：${label}）`));
  if (doc.mode === 'draft' && doc.critique.imageName?.trim()) {
    lines.push(`${english ? '- **Linked base image**: ' : '- **关联底图**：'}${doc.critique.imageName.trim()}`);
  }
  if (parameters.length) lines.push((english ? '- **Generation settings**: ' : '- **生成参数**：') + parameters.join(english ? ' | ' : ' ｜ '));
  if (context.positivePrompt.trim()) {
    const isMoss = context.hasMossLayout ?? Boolean(parseSourceMossDraft(context, doc.canvas));
    lines.push(...promptBlock(english ? 'Original Positive Prompt' : '原正向提示词', context.positivePrompt, isMoss ? 'json' : ''));
  }
  if (context.negativePrompt?.trim()) lines.push(...promptBlock(english ? 'Original Negative Prompt' : '原反向提示词', context.negativePrompt));
  return true;
}

/** 出图后差异反馈（Critique / Diff 模式）。 */
function buildCritiqueMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const english = locale === 'en';
  const { canvas, critique } = doc;
  const { width, height } = canvas;
  const imgW = critique.imageNaturalWidth || width;
  const imgH = critique.imageNaturalHeight || height;
  const items = openItems(doc);
  const resolvedCount = critique.items.length - items.length;
  const suggestionCount = critique.suggestions?.length ?? 0;
  const strategy = effectiveCritiqueStrategy(critique);

  const lines: string[] = [
    english ? `## [Atelier Board · Critique & Diff · Round ${critique.round}]` : `## [Atelier Board · 第 ${critique.round} 轮出图差异反馈]`,
    `${english ? '- **Edit strategy**: ' : '- **改稿策略**：'}${critiqueStrategyLabel(strategy, locale)}`,
    english ? `- **Base image**: ${critique.imageName || 'Untitled render'} (${imgW} × ${imgH})`
      : `- **底图信息**：${critique.imageName || '未命名产出图'}（${imgW} × ${imgH}）`,
    english ? `- **Feedback**: ${items.length} open${resolvedCount > 0 ? ` (${resolvedCount} resolved)` : ''}`
      : `- **反馈统计**：待处理 ${items.length} 项${resolvedCount > 0 ? `（已解决 ${resolvedCount} 项）` : ''}`,
  ];
  appendPromptProfile(lines, doc, locale);
  if (suggestionCount > 0) {
    lines.push(english ? `- ${suggestionCount} AI diagnostic suggestion(s) pending user review (do not apply until accepted).`
      : `- 另有 ${suggestionCount} 条 AI 诊断建议待用户审核（未采纳前暂不作为修改指令）`);
  }
  if (strategy === 'iterative-restore' && critique.targetImageName) {
    lines.push(`${english ? '- **Restoration target**: ' : '- **复原目标图**：'}${critique.targetImageName}`);
  }
  if (imgW !== width || imgH !== height) {
    lines.push(english ? `- **Annotation coordinates**: ${width} × ${height} board (base image centered and scaled proportionally)`
      : `- **标注坐标参考**：${width} × ${height} 的画板（底图等比居中）`);
  }

  if (critique.globalNote.trim()) {
    lines.push(`${english ? '- **Overall feedback**: ' : '- **整体感受与偏差**：'}${critique.globalNote.trim()}`);
  }

  appendCameraSection(lines, doc, locale);
  const context = critique.sourceContext;
  if (!appendSourceContextSection(lines, doc)) {
    lines.push(english ? '- **Original prompt**: Unavailable (no PNG metadata or manual entry)' : '- **原图基底稿**：未提供（无 PNG 元数据且未手动填入）');
  }

  appendPaletteSection(lines, doc, locale);
  lines.push('', english ? '### Local Edits (Numbered on `annotated.png`)' : '### 局部差异清单（与附带标注图 `annotated.png` 上的编号徽章一一对应）');

  if (items.length === 0) {
    lines.push(english ? '(No local edits marked)' : '（当前未标注局部差异框）');
  } else {
    items.forEach((item, idx) => {
      const actualDesc = describePlacement(item.actualBbox, item.actualRotation, width, height, locale);
      const opLabel = (english ? CRITIQUE_OP_EN : CRITIQUE_OP_LABELS)[item.op];
      const header = `${idx + 1}. **#${idx + 1} [${opLabel}] ${item.label || (english ? 'Local area' : '局部区域')}${critiqueReferenceTag(doc, item)}**`;
      lines.push(header);
      lines.push(`${english ? '   - Actual position: ' : '   - 当前位置：'}${actualDesc}${english ? ', coordinates ' : '，坐标 '}\`[${item.actualBbox.map(Math.round).join(', ')}]\``);

      if (item.op === 'move' && item.targetBbox) {
        const targetDesc = describePlacement(item.targetBbox, item.targetRotation, width, height, locale);
        const a = normalizeBBox(item.actualBbox);
        const t = normalizeBBox(item.targetBbox);
        const dx = Math.round((t[0] + t[2]) / 2 - (a[0] + a[2]) / 2);
        const dy = Math.round((t[1] + t[3]) / 2 - (a[1] + a[3]) / 2);
        const oldArea = getAreaRatio(a, width, height);
        const newArea = getAreaRatio(t, width, height);
        const scaleRatio = oldArea > 0 ? (newArea / oldArea).toFixed(2) : '1.00';

        lines.push(
          `${english ? '   - Target position: ' : '   - 期望目标：'}${targetDesc}${english ? ', coordinates ' : '，坐标 '}\`[${t.map(Math.round).join(', ')}]\``,
          describeDisplacement(dx, dy, scaleRatio, locale),
        );
        const actualAngle = normalizeRotation(item.actualRotation);
        const targetAngle = normalizeRotation(item.targetRotation);
        if (actualAngle !== targetAngle) {
          const change = `${signedDegrees(actualAngle)} → ${signedDegrees(targetAngle)}`;
          lines.push(english ? `   - Rotation: ${change}${targetAngle ? '' : ' (straightened)'}`
            : `   - 旋转调整：${change}${targetAngle ? '' : '（摆正）'}`);
        }
      }

      if (item.comment.trim()) {
        lines.push(`${english ? '   - Intended edit: ' : '   - 修改意图：'}${item.comment.trim()}`);
      }
      if (item.targetFacingYaw !== undefined) {
        lines.push(`${english ? '   - Target facing: ' : '   - 期望朝向：'}${describeFacingYaw(item.targetFacingYaw, locale)}`);
      }
    });
  }

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  if (english) {
    appendEnglishCritiqueGuidance(lines, critique, strategy);
    return lines.join('\n');
  }
  lines.push('', '### prompt-atelier 行动指引');
  if (items.some(item => item.op === 'remove')) {
    lines.push('> 对于 `DEL` 区域，彻底移除该物体的描述并自然补全背景。若模型支持负向提示词，按需加入抑制该物体的词。');
  }
  if (strategy === 'reference-remix') {
    lines.push(context?.positivePrompt.trim() ? '> 用户选择以当前图片作为**构图与氛围参考**。'
      : '> 当前图片无原始提示词，用户将其作为**构图与氛围参考**。');
    lines.push('> 保留整体构图和 `LOCK` 区域特征，直接融合 `FIX / MOVE / ADD / DEL` 差异清单交付完整新稿，不在乎未锁定区域的细节变化。成稿后可调用 `sync_prompt_to_board` 回写最新完整稿，供下一轮迭代。');
  } else if (strategy === 'iterative-restore') {
    lines.push(`> 用户正在进行**目标图迭代复原**（当前第 ${critique.round} 轮）。`);
    if (hasRestoreComparison(critique)) {
      lines.push('> 请用 `get_board_state` 获取**目标原图**与**本轮带框标注图**进行双图对比，逐项定位构图、光影、色调、质感和局部细节的残留差距。');
    }
    if (!context?.positivePrompt.trim()) {
      lines.push('> 高保真拆解目标图的构图、主体、动作、光位、色彩与材质，融合差异清单交付首版复原基底稿。');
    } else {
      lines.push('> 结合差异清单修正上一轮基底提示词，保留 `LOCK` 区域并交付完整新稿。');
    }
    lines.push('> 完成后调用 `sync_prompt_to_board` 回写新一轮提示词。');
  } else {
    lines.push('> 请结合标注图与差异清单基于以上基底稿做增量改稿，先定位可见偏差，只改指定项及必要联动，保留 `LOCK` 区域与原有未提及设定，交付更新后的完整稿。改稿完成后可调用 `sync_prompt_to_board` 回写最新完整稿供下一轮延续。');
  }

  return lines.join('\n');
}

function describeDisplacement(dx: number, dy: number, scaleRatio: string, locale: BoardLocale): string {
  if (locale === 'en') {
    const horizontal = dx === 0 ? 'no horizontal shift' : `${Math.abs(dx)} px ${dx > 0 ? 'right' : 'left'}`;
    const vertical = dy === 0 ? 'no vertical shift' : `${Math.abs(dy)} px ${dy > 0 ? 'down' : 'up'}`;
    return `   - Geometry change: ${horizontal}, ${vertical}, area ratio ~${scaleRatio}×`;
  }
  const horizontal = dx === 0 ? '水平不动' : dx > 0 ? `向右移 ${dx}px` : `向左移 ${Math.abs(dx)}px`;
  const vertical = dy === 0 ? '垂直不动' : dy > 0 ? `向下移 ${dy}px` : `向上移 ${Math.abs(dy)}px`;
  return `   - 几何变化：${horizontal}、${vertical}，面积比例约 ${scaleRatio}×`;
}

function appendEnglishCritiqueGuidance(
  lines: string[], critique: AtelierBoardDocument['critique'], strategy: ReturnType<typeof effectiveCritiqueStrategy>,
) {
  const hasPrompt = Boolean(critique.sourceContext?.positivePrompt.trim());
  lines.push('', '### Next Steps in prompt-atelier');
  if (critique.items.some(item => item.status === 'open' && item.op === 'remove')) {
    lines.push('> For each `DEL` region, remove all descriptions of the object and fill in the background naturally. If the model supports negative prompts, add terms to suppress the object as needed.');
  }
  if (strategy === 'reference-remix') {
    lines.push(hasPrompt
      ? '> Use the current image as a **composition and mood reference**.'
      : '> The original prompt is unavailable. Use the current image as a **composition and mood reference**.');
    lines.push('> Preserve the overall composition and all `LOCK` regions. Apply the `FIX / MOVE / ADD / DEL` notes in a complete new prompt. Details in unlocked areas may vary. Use `sync_prompt_to_board` to save the complete prompt for the next round.');
  } else if (strategy === 'iterative-restore') {
    lines.push(`> The user is **iteratively restoring a target image** (round ${critique.round}).`);
    if (hasRestoreComparison(critique)) {
      lines.push('> Call `get_board_state` to compare the **original target** with **this round’s annotated render**. Check the remaining differences in composition, lighting, color, texture, and local detail.');
    }
    lines.push(hasPrompt
      ? '> Revise the previous base prompt using the edit list, preserve all `LOCK` regions, and deliver a complete new prompt.'
      : '> Analyze the target’s composition, subjects, poses, lighting, color, and materials. Apply the edit list to produce the first restoration prompt.');
    lines.push('> Call `sync_prompt_to_board` to save the new prompt for the next round.');
  } else {
    lines.push('> Use the annotated image and edit list to revise the base prompt. Identify the visible differences, apply the requested edits and any adjustments they require, and preserve all `LOCK` regions and other settings. Deliver the complete revised prompt and use `sync_prompt_to_board` to save it for the next round.');
  }
}
