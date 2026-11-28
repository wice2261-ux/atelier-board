import {
  AtelierBoardDocument,
  CritiqueOp,
  CritiqueSourceContext,
  CRITIQUE_STRATEGY_LABELS,
  effectiveCritiqueStrategy,
  hasRestoreComparison,
  DraftElementKind,
  describeSpatialPosition,
  describeVectorDirection,
  draftOrder,
  getAreaRatio,
  normalizeBBox,
  openItems,
  REFERENCE_ROLE_LABELS,
  REFERENCE_ROLE_SHORT_LABELS,
  referenceSourceVectors,
  type BBoxXYXY,
  type DraftElement,
  type CritiqueItem,
  type ReferenceClipBinding,
  VECTOR_KIND_LABELS,
} from './schema';
import { parseSourceMossDraft } from './comfy-metadata';
import { compileMossLayout } from './moss-compiler';
import { compileRegionalLayout } from './regional-compiler';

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
};

const SOURCE_LABELS: Record<CritiqueSourceContext['source'], string> = {
  'comfyui-png': 'ComfyUI PNG 自动提取',
  manual: '手动填入',
  'atelier-ai': 'AI 回写',
};

const HIDDEN_REFERENCE = '画布已隐藏';

function hiddenReferenceText({ role }: ReferenceClipBinding) {
  return role === 'lighting' || role === 'style' ? `${HIDDEN_REFERENCE}，仅作光影/风格等非构图参考` : HIDDEN_REFERENCE;
}

function orderedReferences(doc: AtelierBoardDocument) {
  return [...(doc.references ?? [])].sort((a, b) => a.code.localeCompare(b.code));
}

function referenceTag(doc: AtelierBoardDocument, assetId: string | undefined, reference?: ReferenceClipBinding) {
  const asset = doc.references?.find(asset => asset.id === assetId);
  if (!asset) return '';
  const dimension = reference && reference.role !== 'none' ? ` · ${REFERENCE_ROLE_SHORT_LABELS[reference.role]}` : '';
  const hidden = reference?.visible === false ? ` · ${HIDDEN_REFERENCE}` : '';
  return ` [参考 Ref ${asset.code}${dimension}${hidden}]`;
}

function draftReferenceTag(doc: AtelierBoardDocument, { reference }: DraftElement) {
  return referenceTag(doc, reference?.assetId, reference);
}

function critiqueReferenceTag(doc: AtelierBoardDocument, { reference, referenceAssetId }: CritiqueItem) {
  return referenceTag(doc, reference?.assetId ?? referenceAssetId, reference);
}

/**
 * 语义透镜（Semantic Lens）：
 * 将画板内部状态提纯为面向 prompt-atelier 的高信噪比 Markdown 上下文，
 * 避免将 UI 状态噪音塞给 LLM，并与烘焙标注图（annotated.png）的编号一一对应。
 */
export function buildSemanticContext(doc: AtelierBoardDocument): string {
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

export function buildCompactSubmissionSummary(doc: AtelierBoardDocument): string {
  const { critique } = doc;
  const source = readSourceContext(doc);
  const lines = ['## Atelier Board · 提交给画室'];
  const oneLine = (value: string) => {
    const text = value.trim().replace(/\s+/g, ' ');
    return text.length > 160 ? text.slice(0, 160) + '…' : text;
  };
  if (doc.mode === 'critique') {
    lines.push(
      `- 模式：出图差异反馈 · 第 ${critique.round} 轮`,
      `- 改稿策略：${CRITIQUE_STRATEGY_LABELS[effectiveCritiqueStrategy(critique)]}`,
      `- 底图：${oneLine(critique.imageName || '未命名产出图')}`,
      `- 来源：${source ? SOURCE_LABELS[source.context.source] : '未提供'}`,
    );
    openItems(doc).forEach((item, index) => {
      lines.push(`- #${index + 1} [${CRITIQUE_OP_LABELS[item.op]}] ${oneLine(item.label || '局部区域')}${critiqueReferenceTag(doc, item)} · ${oneLine(item.comment) || '请查看标注'}`);
    });
  } else {
    lines.push(`- 模式：${DRAFT_MODE_LABELS[doc.outputIntent]}`);
    if (source) lines.push(`- 关联基底：${SOURCE_LABELS[source.context.source]}`);
    draftOrder(doc).forEach((element, index) => {
      lines.push(`- #${index + 1} [${KIND_LABELS[element.kind]}] ${oneLine(element.label || '未命名')}${element.locked ? ' [LOCK]' : ''}${draftReferenceTag(doc, element)} · ${oneLine(element.caption) || oneLine(element.text ?? '') || '请查看标注'}`);
    });
  }
  const { width, height } = doc.canvas;
  doc.vectors?.forEach((vector, index) => {
    const direction = describeVectorDirection(vector, width, height);
    lines.push(`- V${index + 1} [${VECTOR_KIND_LABELS[vector.kind]}] ${oneLine(vector.label) || '未命名'} · ${direction}`);
  });
  const references = orderedReferences(doc);
  if (references.length) {
    const items = openItems(doc);
    const entries = [...draftOrder(doc), ...items];
    const referenceLabels = references.map(asset => {
      const roles = new Set(entries.flatMap(({ reference }) => reference?.assetId === asset.id ? [reference.role] : []));
      const custom = roles.delete('none');
      const wholeImage = items.some(item => !item.reference && item.referenceAssetId === asset.id);
      const uses = [...roles].map(role => REFERENCE_ROLE_SHORT_LABELS[role]).join('/')
        || (custom ? '已取用' : wholeImage ? '挑刺参考' : '未取用');
      return `Ref ${asset.code}(${uses})`;
    });
    lines.push(`- 参考素材：${referenceLabels.join(', ')}`);
  }
  const details = ['完整语义稿'];
  if (source?.hasPrompt) details.push('基底提示词');
  if (source?.parameters.length) details.push('基底生成参数');
  details.push('高清标注图');
  if (doc.mode === 'critique' && critique.targetImageName) details.push('已钉住的复原目标图');
  if (references.length) details.push('多图参考拼版 reference-sheet.png');
  lines.push('', `请调用 get_board_state 读取${details.join('、')}。`);
  return lines.join('\n');
}

function appendVectorsSection(lines: string[], doc: AtelierBoardDocument) {
  if (!doc.vectors?.length) return;
  const { width, height } = doc.canvas;
  lines.push('', '### 光影、视线与物体指向（矢量箭头，对应标注图 V1/V2…）');
  doc.vectors.forEach((vector, index) => {
    lines.push(
      `- **V${index + 1} [${VECTOR_KIND_LABELS[vector.kind]}] ${vector.label.trim() || '未命名'}**`,
      `  - 方向：${describeVectorDirection(vector, width, height)}`,
      `  - 起止坐标：\`[${vector.from.join(', ')}]\` → \`[${vector.to.join(', ')}]\``,
      `  - 说明：${vector.comment.trim() || '（未填写）'}`,
    );
  });
}

function appendReferencesSection(lines: string[], doc: AtelierBoardDocument) {
  const assets = orderedReferences(doc);
  if (!assets.length) return;
  const layers = draftOrder(doc);
  const items = openItems(doc);
  const { width, height } = doc.canvas;
  lines.push('', '### 多图参考取用清单（对应参考拼版 reference-sheet.png）');
  for (const { id, code, name, naturalWidth, naturalHeight } of assets) {
    lines.push(`- **Ref ${code} · ${name || '未命名素材'}**`);
    let used = false;
    function appendClip(title: string, reference: ReferenceClipBinding, box: BBoxXYXY, note?: string) {
      used = true;
      const { cropBbox, role, visible } = reference;
      const isFull = cropBbox[0] === 0 && cropBbox[1] === 0 && cropBbox[2] === naturalWidth && cropBbox[3] === naturalHeight;
      const crop = isFull ? '整图' : `局部区 · ${describeSpatialPosition(cropBbox, naturalWidth, naturalHeight)}`;
      const position = visible ? describeSpatialPosition(box, width, height) : hiddenReferenceText(reference);
      const dimension = role === 'none' ? '' : ` · ${REFERENCE_ROLE_LABELS[role]}`;
      lines.push(`  - ${title}${dimension} · 裁剪区：${crop} · 主画布落位：${position}`);
      if (note?.trim()) lines.push(`    - 参考说明：${note.trim()}`);
      for (const vector of referenceSourceVectors(reference)) {
        lines.push(`    - 源图箭头（${VECTOR_KIND_LABELS[vector.kind]}）：${describeVectorDirection(vector, naturalWidth, naturalHeight)}`);
      }
    }
    layers.forEach(({ reference, label, bbox, caption }, index) => {
      if (reference?.assetId === id) {
        appendClip(`图层 #${index + 1} ${label || '未命名'}`, reference, bbox, doc.mode === 'critique' ? caption : undefined);
      }
    });
    items.forEach(({ reference, referenceAssetId, label, op, actualBbox, comment }, index) => {
      const title = `挑刺项 #${index + 1} ${label || '局部区域'}`;
      if (reference?.assetId === id) {
        appendClip(`${title} [${op.toUpperCase()}]`, reference, actualBbox, doc.mode === 'draft' ? comment : undefined);
      } else if (!reference && referenceAssetId === id) {
        used = true;
        lines.push(`  - ${title} · 整图参考`);
      }
    });
    if (!used) lines.push('  - 尚未关联图层或挑刺项');
  }
}

/** 1. 前期画面讨论（纯画面空间参考，不强走 JSON） */
function buildSpatialDiscussionMarkdown(doc: AtelierBoardDocument): string {
  const { canvas, summary } = doc;
  const sorted = draftOrder(doc);
  const lines: string[] = [
    '## [Atelier Board · 前期构图草案]',
    `- **模式**：空间关系与构图讨论（纯画面，请按 prompt-atelier 走自然语言段落/标签，勿强转 JSON）`,
    `- **目标画幅**：${canvas.width} × ${canvas.height}${summary.meta.length ? `（标签：${summary.meta.join(', ')}）` : ''}`,
  ];

  if (summary.visualFocus.trim()) {
    lines.push(`- **视觉重点**：${summary.visualFocus.trim()}`);
  }
  if (summary.feeling.trim()) {
    lines.push(`- **体验感受**：${summary.feeling.trim()}`);
  }
  if (summary.caption.trim()) {
    lines.push(`- **画面概述**：${summary.caption.trim()}`);
  }

  lines.push('', '### 画面元素分布（按由后到前层级排列，对应标注图编号）');

  if (sorted.length === 0) {
    lines.push('（当前未绘制元素框）');
  } else {
    sorted.forEach((el, idx) => {
      const posDesc = el.reference?.visible === false ? hiddenReferenceText(el.reference)
        : `${describeSpatialPosition(el.bbox, canvas.width, canvas.height)}，坐标 \`[${el.bbox.map(Math.round).join(', ')}]\``;
      const lockTag = el.locked ? ' [LOCK]' : '';
      const textPart = el.text?.trim() ? ` ｜ 画面文字："${el.text.trim()}"` : '';
      lines.push(
        `${idx + 1}. **#${idx + 1} [${KIND_LABELS[el.kind]}] ${el.label || '未命名'}${lockTag}${draftReferenceTag(doc, el)}**`,
        `   - 位置与占比：${posDesc}`,
        `   - 外观/内容：${el.caption.trim() || '（待与画室共同补充）'}${textPart}`,
      );
    });
  }

  const locked = sorted.filter((e) => e.locked);
  if (locked.length > 0) {
    lines.push('', `### 用户锁定项 (LOCK)`);
    lines.push(locked.map((e) => `- ${e.label || e.id}`).join('\n'));
  }

  appendVectorsSection(lines, doc);
  appendReferencesSection(lines, doc);
  appendSourceContextSection(lines, doc);
  lines.push(
    '',
    '> 提示：请结合附带的构图草图与以上空间分布，按 `prompt-atelier` 流程继续讨论或成稿。',
  );

  return lines.join('\n');
}

/** 2. 前期版式稿（MOSS JSON 布局模式） */
function buildMossDraftMarkdown(doc: AtelierBoardDocument): string {
  const compiled = compileMossLayout(doc);
  const lines: string[] = [
    '## [Atelier Board · MOSS JSON 布局草案]',
    `- **模式**：结构化版式稿（对齐 \`prompt-atelier/references/json-layout.md\`）`,
    `- **工作流画幅**：${doc.canvas.width} × ${doc.canvas.height}`,
    `- **校验状态**：${compiled.valid ? '通过' : '存在错误，需修正后使用'}`,
  ];

  if (compiled.issues.length > 0) {
    lines.push('', '### 校验提示');
    for (const issue of compiled.issues) {
      lines.push(`- [${issue.level.toUpperCase()}] ${issue.message}`);
    }
  }

  lines.push('', '### 各块说明（与标注图编号对应）');
  const sorted = draftOrder(doc);
  sorted.forEach((el, idx) => {
    const posDesc = el.reference?.visible === false ? hiddenReferenceText(el.reference)
      : describeSpatialPosition(el.bbox, doc.canvas.width, doc.canvas.height);
    const textPart = el.text?.trim() ? ` ｜ 渲染文字：\`${el.text}\`` : '';
    lines.push(
      `${idx + 1}. **#${idx + 1} ${el.label || el.kind}${el.locked ? ' [LOCK]' : ''}${draftReferenceTag(doc, el)}**：${posDesc} — ${el.caption.trim() || '（待补英文 caption）'}${textPart}`,
    );
  });

  appendVectorsSection(lines, doc);
  appendReferencesSection(lines, doc);
  lines.push(
    '',
    '### 当前编译出的 MOSS 模型单行 JSON（abs_centralized / yxyx）',
    '```json',
    compiled.finalSingleLineJson,
    '```',
  );
  appendSourceContextSection(lines, doc);
  lines.push(
    '',
    '> 提示：请协助润色英文 `caption`（保留 `text` 原文），并保持坐标符合上述版式布局。',
  );

  return lines.join('\n');
}

/** 通用区域布局及其在标注图上的位置。 */
function buildRegionalDraftMarkdown(doc: AtelierBoardDocument): string {
  const { width, height } = doc.canvas;
  const compiled = compileRegionalLayout(doc);
  const lines = [
    '## [Atelier Board · 通用区域布局（ComfyUI Area）]',
    `- **工作流画幅**：${width} × ${height}`,
    `- **校验状态**：${compiled.valid ? '通过' : '存在错误，需修正后使用'}`,
  ];

  if (compiled.issues.length) {
    lines.push('', '### 校验提示');
    for (const issue of compiled.issues) {
      lines.push(`- [${issue.level.toUpperCase()}] ${issue.message}`);
    }
  }

  lines.push('', '### 区域说明（与标注图编号对应）');
  const regionsByNumber = new Map(compiled.payload?.regions.map(region => [region.index, region]));
  const sorted = draftOrder(doc);
  if (!sorted.length) lines.push('（当前未绘制区域框）');
  sorted.forEach((element, index) => {
    const position = element.reference?.visible === false ? hiddenReferenceText(element.reference)
      : describeSpatialPosition(element.bbox, width, height);
    const label = element.label.trim() || KIND_LABELS[element.kind];
    const lockTag = element.locked ? ' [LOCK]' : '';
    const text = element.text?.trim() ? ` ｜ 渲染文字：${element.text}` : '';
    lines.push(
      `${index + 1}. **#${index + 1} ${label}${lockTag}${draftReferenceTag(doc, element)}**：${position}`,
      `   - 外观/内容：${element.caption.trim() || '（未填写）'}${text}`,
    );
    const region = regionsByNumber.get(index + 1);
    if (region) {
      const { area_px_8: px, bbox_xyxy_norm: bbox } = region;
      lines.push(
        `   - ConditioningSetArea（8 像素对齐）：x=${px.x}, y=${px.y}, width=${px.width}, height=${px.height}`,
        `   - 归一化 [x1, y1, x2, y2]：\`[${bbox.join(', ')}]\``,
      );
    }
  });

  appendVectorsSection(lines, doc);
  appendReferencesSection(lines, doc);
  if (compiled.valid) {
    lines.push('', '### 通用区域 JSON（atelier-regional-area/v1）', '```json', compiled.formattedJson, '```');
  }
  appendSourceContextSection(lines, doc);
  return lines.join('\n');
}

export function sourceParameterLabels(context: CritiqueSourceContext): string[] {
  const loras = context.loras?.filter(lora => lora.name.trim()).map(lora => {
    const weights = [
      lora.strengthModel !== undefined && ('模型 ' + lora.strengthModel),
      lora.strengthClip !== undefined && ('CLIP ' + lora.strengthClip),
    ].filter(Boolean);
    return lora.name + (weights.length ? '（' + weights.join('，') + '）' : '');
  });
  const size = context.width !== undefined && context.height !== undefined
    ? context.width + ' × ' + context.height
    : context.width !== undefined ? '宽 ' + context.width : context.height !== undefined ? '高 ' + context.height : undefined;
  const fields: [string, string | number | undefined][] = [
    ['模型', context.model], ['LoRA', loras?.join('、')], ['Sampler', context.sampler],
    ['Scheduler', context.scheduler], ['Steps', context.steps], ['CFG', context.cfg],
    ['Guidance', context.guidance], ['Shift', context.shift], ['Seed', context.seed], ['尺寸', size],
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
  const parameters = sourceParameterLabels(context);
  const hasPrompt = Boolean(context.positivePrompt.trim() || context.negativePrompt?.trim());
  if (hasPrompt || parameters.length) return { context, parameters, hasPrompt };
}

function appendSourceContextSection(lines: string[], doc: AtelierBoardDocument) {
  const source = readSourceContext(doc);
  if (!source) return false;

  const { context, parameters } = source;
  const label = SOURCE_LABELS[context.source];
  lines.push('', doc.mode === 'draft'
    ? `### 关联基底上下文（来源：${label}，供延续原图设定参考）`
    : `### 原图基底上下文（来源：${label}）`);
  if (doc.mode === 'draft' && doc.critique.imageName?.trim()) {
    lines.push(`- **关联底图**：${doc.critique.imageName.trim()}`);
  }
  if (parameters.length) lines.push('- **生成参数**：' + parameters.join(' ｜ '));
  if (context.positivePrompt.trim()) {
    const isMoss = context.hasMossLayout ?? Boolean(parseSourceMossDraft(context, doc.canvas));
    lines.push(...promptBlock('原正向提示词', context.positivePrompt, isMoss ? 'json' : ''));
  }
  if (context.negativePrompt?.trim()) lines.push(...promptBlock('原反向提示词', context.negativePrompt));
  return true;
}

/** 出图后差异反馈（Critique / Diff 模式）。 */
function buildCritiqueMarkdown(doc: AtelierBoardDocument): string {
  const { canvas, critique } = doc;
  const { width, height } = canvas;
  const imgW = critique.imageNaturalWidth || width;
  const imgH = critique.imageNaturalHeight || height;
  const items = openItems(doc);
  const resolvedCount = critique.items.length - items.length;
  const strategy = effectiveCritiqueStrategy(critique);

  const lines: string[] = [
    `## [Atelier Board · 第 ${critique.round} 轮出图差异反馈]`,
    `- **改稿策略**：${CRITIQUE_STRATEGY_LABELS[strategy]}`,
    `- **底图信息**：${critique.imageName || '未命名产出图'}（${imgW} × ${imgH}）`,
    `- **反馈统计**：待处理 ${items.length} 项${resolvedCount > 0 ? `（已解决 ${resolvedCount} 项）` : ''}`,
  ];
  if (strategy === 'iterative-restore' && critique.targetImageName) {
    lines.push(`- **复原目标图**：${critique.targetImageName}`);
  }
  if (imgW !== width || imgH !== height) {
    lines.push(`- **标注坐标参考**：${width} × ${height} 的画板（底图等比居中）`);
  }

  if (critique.globalNote.trim()) {
    lines.push(`- **整体感受与偏差**：${critique.globalNote.trim()}`);
  }

  const context = critique.sourceContext;
  if (!appendSourceContextSection(lines, doc)) {
    lines.push('- **原图基底稿**：未提供（无 PNG 元数据且未手动填入）');
  }

  lines.push('', '### 局部差异清单（与附带标注图 `annotated.png` 上的编号徽章一一对应）');

  if (items.length === 0) {
    lines.push('（当前未标注局部差异框）');
  } else {
    items.forEach((item, idx) => {
      const actualDesc = describeSpatialPosition(item.actualBbox, width, height);
      const header = `${idx + 1}. **#${idx + 1} [${CRITIQUE_OP_LABELS[item.op]}] ${item.label || '局部区域'}${critiqueReferenceTag(doc, item)}**`;
      lines.push(header);
      lines.push(`   - 当前位置：${actualDesc}，坐标 \`[${item.actualBbox.map(Math.round).join(', ')}]\``);

      if (item.op === 'move' && item.targetBbox) {
        const targetDesc = describeSpatialPosition(item.targetBbox, width, height);
        const a = normalizeBBox(item.actualBbox);
        const t = normalizeBBox(item.targetBbox);
        const dx = Math.round((t[0] + t[2]) / 2 - (a[0] + a[2]) / 2);
        const dy = Math.round((t[1] + t[3]) / 2 - (a[1] + a[3]) / 2);
        const oldArea = getAreaRatio(a, width, height);
        const newArea = getAreaRatio(t, width, height);
        const scaleRatio = oldArea > 0 ? (newArea / oldArea).toFixed(2) : '1.00';

        const dxText = dx === 0 ? '水平不动' : dx > 0 ? `向右移 ${dx}px` : `向左移 ${Math.abs(dx)}px`;
        const dyText = dy === 0 ? '垂直不动' : dy > 0 ? `向下移 ${dy}px` : `向上移 ${Math.abs(dy)}px`;

        lines.push(
          `   - 期望目标：${targetDesc}，坐标 \`[${t.map(Math.round).join(', ')}]\``,
          `   - 几何变化：${dxText}、${dyText}，面积比例约 ${scaleRatio}×`,
        );
      }

      if (item.comment.trim()) {
        lines.push(`   - 修改意图：${item.comment.trim()}`);
      }
    });
  }

  appendVectorsSection(lines, doc);
  appendReferencesSection(lines, doc);
  lines.push('', '### prompt-atelier 行动指引');
  if (strategy === 'reference-remix') {
    lines.push(context?.positivePrompt.trim() ? '> 用户选择以当前图片作为**构图与氛围参考**。'
      : '> 当前图片无原始提示词，用户将其作为**构图与氛围参考**。');
    lines.push('> 保留整体构图和 `LOCK` 区域特征，直接融合 `FIX / MOVE / ADD` 差异清单交付完整新稿，不在乎未锁定区域的细节变化。成稿后可调用 `sync_prompt_to_board` 回写最新完整稿，供下一轮迭代。');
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
