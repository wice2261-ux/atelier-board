import { translateCore } from '../i18n/registry';
import {
  AtelierBoardDocument,
  CritiqueSourceContext,
  effectiveCritiqueStrategy,
  hasRestoreComparison,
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
  resolveBoardLocale,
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
  return translateCore(locale, 'brief.rotationDescription', angle > 0 ? translateCore(locale, 'brief.clockwise') : translateCore(locale, 'brief.counterClockwise'), magnitude, diagonal ? translateCore(locale, 'brief.diagonalTilt') : '');
}

function describePlacement(box: BBoxXYXY, rotation: number | undefined, width: number, height: number, locale: BoardLocale): string {
  const bounds = rotatedBBoxBounds(box, rotation);
  const [x1, y1, x2, y2] = bounds;
  const overflow = x1 < 0 || y1 < 0 || x2 > width || y2 > height;
  const visible = overflow ? clampBBox(bounds, width, height) : bounds;
  return [
    describeSpatialPosition(visible, width, height, locale),
    describeRotation(rotation, locale),
    overflow ? translateCore(locale, 'brief.overflow') : '',
  ].filter(Boolean).join(translateCore(locale, 'brief.comma'));
}

function signedDegrees(angle: number): string {
  return `${angle > 0 ? '+' : ''}${angle}°`;
}

function hiddenReferenceText({ role }: ReferenceClipBinding, locale: BoardLocale) {
  const styleOnly = role === 'lighting' || role === 'style';
  return styleOnly ? translateCore(locale, 'brief.hiddenStyle') : translateCore(locale, 'brief.hidden');
}

function orderedReferences(doc: AtelierBoardDocument) {
  return [...(doc.references ?? [])].sort((a, b) => a.code.localeCompare(b.code));
}

function referenceFlipLabels(reference: ReferenceClipBinding | undefined, locale: BoardLocale): string[] {
  const labels: string[] = [];
  if (reference?.flipX) labels.push(translateCore(locale, 'brief.flipX'));
  if (reference?.flipY) labels.push(translateCore(locale, 'brief.flipY'));
  return labels;
}

function referenceTag(doc: AtelierBoardDocument, assetId: string | undefined, reference?: ReferenceClipBinding) {
  const asset = doc.references?.find(asset => asset.id === assetId);
  if (!asset) return '';
  const locale = resolveBoardLocale(doc.locale);
  const dimension = reference && reference.role !== 'none' ? ` · ${referenceRoleShortLabel(reference.role, locale)}` : '';
  const hidden = reference?.visible === false ? ` · ${translateCore(locale, 'brief.hidden')}` : '';
  const flips = referenceFlipLabels(reference, locale).map(label => ` · ${label}`).join('');
  return ` [${translateCore(locale, 'brief.reference')} ${asset.code}${dimension}${hidden}${flips}]`;
}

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
  const { shotSize, angle, lens, dof, focusElementId, horizon } = camera;
  const fields: string[] = [];
  const add = (label: string, value: string) => fields.push(label + translateCore(locale, 'brief.colon') + value);
  if (shotSize && shotSize !== 'auto') add(translateCore(locale, 'brief.shotSize'), shotSizeLabel(shotSize, locale));
  if (angle && angle !== 'auto') add(translateCore(locale, 'brief.cameraAngle'), cameraAngleLabel(angle, locale));
  if (lens && lens !== 'auto') add(translateCore(locale, 'brief.lensFeel'), lensFeelLabel(lens, locale));
  if (dof && dof !== 'auto') add(translateCore(locale, 'brief.depthOfField'), dofModeLabel(dof, locale));
  if (focusElementId) {
    const layers = draftOrder(doc);
    const index = layers.findIndex(element => element.id === focusElementId);
    if (index >= 0) add(translateCore(locale, 'brief.focus'), numberedLabel(layers[index], index, translateCore(locale, 'brief.untitled')));
  }
  if (horizon?.enabled) {
    const percent = (ratio: number) => `${Math.round(ratio * 1000) / 10}%`;
    const pitch = horizon.y < 0.45 ? translateCore(locale, 'brief.downward')
      : horizon.y > 0.55 ? translateCore(locale, 'brief.upward')
        : translateCore(locale, 'brief.level');
    add(translateCore(locale, 'brief.horizon'), translateCore(locale, 'brief.horizonPosition', percent(horizon.y), pitch));
    if (horizon.rollDeg !== undefined) add(translateCore(locale, 'brief.dutchAngle'), signedDegrees(horizon.rollDeg));
    if (horizon.vanishingPointX !== undefined) {
      const x = percent(horizon.vanishingPointX);
      add(translateCore(locale, 'brief.vanishingPoint'),
        translateCore(locale, 'brief.vanishingPosition', x));
    }
  }
  if (fields.length) {
    lines.push('', translateCore(locale, 'brief.cameraHeading'), ...fields.map(field => `- ${field}`));
  }
}

function appendPaletteSection(lines: string[], { palette }: AtelierBoardDocument, locale: BoardLocale) {
  if (!palette || !hasActivePalette(palette)) return;
  lines.push('', translateCore(locale, 'brief.paletteHeading'));
  if (palette.key && palette.key !== 'auto') {
    lines.push(translateCore(locale, 'brief.value', paletteKeyLabel(palette.key, locale)));
  }
  if (palette.saturation && palette.saturation !== 'auto') {
    lines.push(translateCore(locale, 'brief.saturation', paletteSaturationLabel(palette.saturation, locale)));
  }
  const percentages = palette.swatches.some(({ weight }) => weight !== undefined)
    ? resolveSwatchPercentages(palette.swatches) : undefined;
  for (const [index, { role, name, hex }] of palette.swatches.entries()) {
    const color = name?.trim() || describeHexColor(hex, locale);
    lines.push(`- ${paletteRoleLabel(role, locale)}${translateCore(locale, 'brief.colon')}${color} (${hex}${percentages ? `, ${percentages[index]}%` : ''})`);
  }
}

function appendDraftFacing(lines: string[], element: DraftElement, locale: BoardLocale) {
  if (element.facingYaw !== undefined) {
    lines.push(`${translateCore(locale, 'brief.facing')}${describeFacingYaw(element.facingYaw, locale)}`);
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
  const { critique } = doc;
  const source = readSourceContext(doc);
  const lines = [translateCore(locale, 'brief.submitted')];
  const oneLine = (value: string) => {
    const text = value.trim().replace(/\s+/g, ' ');
    return text.length > 160 ? text.slice(0, 160) + '…' : text;
  };
  if (doc.mode === 'critique') {
    lines.push(
      translateCore(locale, 'brief.critiqueRound', critique.round),
      `${translateCore(locale, 'brief.editStrategy')}${critiqueStrategyLabel(effectiveCritiqueStrategy(critique), locale)}`,
      `${translateCore(locale, 'brief.baseImage')}${oneLine(critique.imageName || translateCore(locale, 'brief.untitledRender'))}`,
      `${translateCore(locale, 'brief.source')}${source ? translateCore(locale, `brief.SOURCE.${source.context.source}`) : translateCore(locale, 'brief.unavailable')}`,
    );
    openItems(doc).forEach((item, index) => {
      lines.push(`- #${index + 1} [${translateCore(locale, `brief.CRITIQUE_OP.${item.op}`)}] ${oneLine(item.label || translateCore(locale, 'brief.localArea'))}${critiqueReferenceTag(doc, item)} · ${oneLine(item.comment) || translateCore(locale, 'brief.seeAnnotation')}`);
    });
  } else {
    lines.push(`${translateCore(locale, 'brief.mode')}${translateCore(locale, `brief.DRAFT_MODE.${doc.outputIntent}`)}`);
    if (source) lines.push(`${translateCore(locale, 'brief.linkedPrompt')}${translateCore(locale, `brief.SOURCE.${source.context.source}`)}`);
    draftOrder(doc).forEach((element, index) => {
      const kind = translateCore(locale, `brief.KIND.${element.kind}`);
      const description = oneLine(element.caption) || oneLine(element.text ?? '') || translateCore(locale, 'brief.seeAnnotation');
      lines.push(`- #${index + 1} [${kind}] ${oneLine(element.label || translateCore(locale, 'brief.untitled'))}${element.locked ? ' [LOCK]' : ''}${draftReferenceTag(doc, element)} · ${description}`);
    });
  }
  const { width, height } = doc.canvas;
  doc.vectors?.forEach((vector, index) => {
    const direction = describeVectorDirection(vector, width, height, locale);
    const kind = translateCore(locale, `bridge.referenceVector.${vector.kind}`);
    lines.push(`- V${index + 1} [${kind}] ${oneLine(vector.label) || translateCore(locale, 'brief.untitled')} · ${direction}`);
  });
  doc.sketches?.forEach((stroke, index) => {
    const label = oneLine(stroke.label) || translateCore(locale, 'brief.untitled');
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
      const fallback = custom ? translateCore(locale, 'brief.inUse') : wholeImage ? translateCore(locale, 'brief.critiqueReference') : translateCore(locale, 'brief.unused');
      const uses = [...roles].map(role => referenceRoleShortLabel(role, locale)).join('/') || fallback;
      return `Ref ${asset.code}(${uses})`;
    });
    lines.push(`${translateCore(locale, 'brief.assets')}${referenceLabels.join(', ')}`);
  }
  const details = [translateCore(locale, 'brief.semanticContext')];
  if (source?.hasPrompt) details.push(translateCore(locale, 'brief.basePrompt'));
  if (source?.parameters.length) details.push(translateCore(locale, 'brief.settings'));
  details.push(translateCore(locale, 'brief.annotatedImage'));
  if (doc.mode === 'critique' && critique.targetImageName) details.push(translateCore(locale, 'brief.pinnedTarget'));
  if (references.length) details.push(translateCore(locale, 'brief.collage'));
  lines.push('', translateCore(locale, 'brief.fetchDetails', details.join(translateCore(locale, 'brief.listSeparator'))));
  return lines.join('\n');
}

export const buildCompactBoardSummary = buildCompactSubmissionSummary;

function appendVectorsSection(lines: string[], doc: AtelierBoardDocument) {
  if (!doc.vectors?.length) return;
  const locale = resolveBoardLocale(doc.locale);
  const { width, height } = doc.canvas;
  const entries = doc.mode === 'draft' ? draftOrder(doc) : openItems(doc);
  const entryIndex = new Map(entries.map((entry, index) => [entry.id, index]));
  const anchorLabel = (id: string | undefined) => {
    const index = id === undefined ? undefined : entryIndex.get(id);
    const fallback = doc.mode === 'draft' ? translateCore(locale, 'brief.untitled') : translateCore(locale, 'brief.localArea');
    return index === undefined ? undefined : numberedLabel(entries[index], index, fallback);
  };
  lines.push('', translateCore(locale, 'brief.vectorsHeading'));
  doc.vectors.forEach((vector, index) => {
    const kind = translateCore(locale, `bridge.referenceVector.${vector.kind}`);
    lines.push(
      `- **V${index + 1} [${kind}] ${vector.label.trim() || translateCore(locale, 'brief.untitled')}**`,
      `${translateCore(locale, 'brief.direction')}${describeVectorDirection(vector, width, height, locale)}`,
      `${translateCore(locale, 'brief.endpoints')}\`[${vector.from.join(', ')}]\` → \`[${vector.to.join(', ')}]\``,
      `${translateCore(locale, 'brief.note')}${vector.comment.trim() || translateCore(locale, 'brief.none')}`,
    );
    const from = anchorLabel(vector.fromAnchor?.elementId);
    const to = anchorLabel(vector.toAnchor?.elementId);
    if (from || to) {
      lines.push(`${translateCore(locale, 'brief.anchors')}${from ?? translateCore(locale, 'brief.start')} → ${to ?? translateCore(locale, 'brief.end')}`);
    }
    if (doc.mode === 'draft' && vector.kind === 'gaze' && vector.fromAnchor) {
      const subject = doc.draftElements.find(element => element.id === vector.fromAnchor?.elementId);
      if (subject?.facingYaw !== undefined) {
        lines.push(translateCore(locale, 'brief.gazeGuidance'));
      }
    }
    if (vector.kind === 'light') {
      const { lightTemp, lightQuality, lightColor } = vector;
      const character = [
        lightTemp && lightTemp !== 'auto' ? lightTempLabel(lightTemp, locale) : '',
        lightQuality && lightQuality !== 'auto' ? lightQualityLabel(lightQuality, locale) : '',
        lightColor,
      ].filter(Boolean);
      if (character.length) lines.push(`${translateCore(locale, 'brief.lightCharacter')}${character.join(' · ')}`);
    }
  });
}

function appendSketchesSection(lines: string[], doc: AtelierBoardDocument) {
  if (!doc.sketches?.length) return;
  const locale = resolveBoardLocale(doc.locale);
  const { width, height } = doc.canvas;
  lines.push('', translateCore(locale, 'brief.sketchesHeading'));
  doc.sketches.forEach((stroke, index) => {
    lines.push(`- **S${index + 1} [${sketchKindLabel(stroke.kind, locale)}] ${stroke.label.trim() || translateCore(locale, 'brief.untitled')}**`,
      `  - ${describeSketchGeometry(stroke, width, height, locale)}`);
    if (stroke.comment.trim()) lines.push(`${translateCore(locale, 'brief.note')}${stroke.comment.trim()}`);
  });
}

function appendReferencesSection(lines: string[], doc: AtelierBoardDocument) {
  const assets = orderedReferences(doc);
  if (!assets.length) return;
  const locale = resolveBoardLocale(doc.locale);
  const layers = draftOrder(doc);
  const items = openItems(doc);
  const { width, height } = doc.canvas;
  lines.push('', translateCore(locale, 'brief.referencesHeading'));
  for (const { id, code, name, naturalWidth, naturalHeight } of assets) {
    lines.push(`- **Ref ${code} · ${name || translateCore(locale, 'brief.untitledAsset')}**`);
    let used = false;
    function appendClip(title: string, reference: ReferenceClipBinding, box: BBoxXYXY, rotation?: number, note?: string) {
      used = true;
      const { cropBbox, role, visible } = reference;
      const isFull = cropBbox[0] === 0 && cropBbox[1] === 0 && cropBbox[2] === naturalWidth && cropBbox[3] === naturalHeight;
      const crop = isFull ? translateCore(locale, 'brief.fullImage')
        : `${translateCore(locale, 'brief.crop')} · ${describeSpatialPosition(cropBbox, naturalWidth, naturalHeight, locale)}`;
      const position = visible ? describePlacement(box, rotation, width, height, locale) : hiddenReferenceText(reference, locale);
      const dimension = role === 'none' ? '' : ` · ${referenceRoleLabel(role, locale)}`;
      const flips = referenceFlipLabels(reference, locale).map(label => ` · ${label}`).join('');
      lines.push(translateCore(locale, 'brief.placement', title, dimension, crop, position, flips));
      const sourceVectors = referenceSourceVectors(reference);
      if (flips) {
        const axes = [
          reference.flipX && translateCore(locale, 'brief.horizontal'),
          reference.flipY && translateCore(locale, 'brief.vertical'),
        ].filter(Boolean).join(translateCore(locale, 'brief.conjunction'));
        const sourceNote = translateCore(locale, 'brief.originalArrows');
        lines.push((translateCore(locale, 'brief.reversedAxes', axes)) + (sourceVectors.length ? sourceNote : ''));
      }
      if (note?.trim()) lines.push(`${translateCore(locale, 'brief.referenceNote')}${note.trim()}`);
      for (const vector of sourceVectors) {
        const direction = describeVectorDirection(vector, naturalWidth, naturalHeight, locale);
        lines.push(translateCore(locale, 'brief.sourceArrow', translateCore(locale, `bridge.referenceVector.${vector.kind}`), direction));
      }
    }
    layers.forEach(({ reference, label, bbox, rotation, caption }, index) => {
      if (reference?.assetId === id) {
        appendClip(`${translateCore(locale, 'brief.layer')} #${index + 1} ${label || translateCore(locale, 'brief.untitled')}`, reference, bbox, rotation, doc.mode === 'critique' ? caption : undefined);
      }
    });
    items.forEach(({ reference, referenceAssetId, label, op, actualBbox, actualRotation, comment }, index) => {
      const title = `${translateCore(locale, 'brief.critique')} #${index + 1} ${label || translateCore(locale, 'brief.localArea')}`;
      if (reference?.assetId === id) {
        appendClip(`${title} [${op.toUpperCase()}]`, reference, actualBbox, actualRotation, doc.mode === 'draft' ? comment : undefined);
      } else if (!reference && referenceAssetId === id) {
        used = true;
        lines.push(`  - ${title} · ${translateCore(locale, 'brief.fullReference')}`);
      }
    });
    if (!used) lines.push(translateCore(locale, 'brief.unlinked'));
  }
}

function appendPromptProfile(lines: string[], doc: AtelierBoardDocument, locale: BoardLocale) {
  const profile = doc.promptProfile;
  if (!profile || (profile.targetModel === 'auto' && profile.promptLanguage === 'auto')) return;
  const { targetModel, customModel, promptLanguage } = profile;
  lines.push(
    translateCore(locale, 'brief.targetModel') + targetModelLabel(targetModel, locale, customModel),
    translateCore(locale, 'brief.promptSyntax') + targetModelSyntaxHint(targetModel, locale),
    translateCore(locale, 'brief.promptLanguage') + promptLanguageLabel(promptLanguage, locale, profile.customPromptLanguage),
  );
}

/** 1. 前期画面讨论（纯画面空间参考，不强走 JSON） */
function buildSpatialDiscussionMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const { canvas, summary } = doc;
  const sorted = draftOrder(doc);
  const lines: string[] = [
    translateCore(locale, 'brief.draftHeading'),
    translateCore(locale, 'brief.spatialMode'),
    translateCore(locale, 'brief.targetCanvas', canvas.width, canvas.height, summary.meta.length ? translateCore(locale, 'brief.tags', summary.meta.join(', ')) : ''),
  ];

  appendPromptProfile(lines, doc, locale);

  if (summary.visualFocus.trim()) {
    lines.push(`${translateCore(locale, 'brief.visualFocus')}${summary.visualFocus.trim()}`);
  }
  if (summary.feeling.trim()) {
    lines.push(`${translateCore(locale, 'brief.mood')}${summary.feeling.trim()}`);
  }
  if (summary.caption.trim()) {
    lines.push(`${translateCore(locale, 'brief.sceneSummary')}${summary.caption.trim()}`);
  }

  appendPaletteSection(lines, doc, locale);
  appendCameraSection(lines, doc, locale);
  lines.push('', translateCore(locale, 'brief.layoutHeading'));

  if (sorted.length === 0) {
    lines.push(translateCore(locale, 'brief.noBoxes'));
  } else {
    sorted.forEach((el, idx) => {
      const posDesc = el.reference?.visible === false ? hiddenReferenceText(el.reference, locale)
        : `${describePlacement(el.bbox, el.rotation, canvas.width, canvas.height, locale)}${translateCore(locale, 'brief.coordinates')}\`[${el.bbox.map(Math.round).join(', ')}]\``;
      const lockTag = el.locked ? ' [LOCK]' : '';
      const textPart = el.text?.trim() ? `${translateCore(locale, 'brief.imageText')}"${el.text.trim()}"` : '';
      const kind = translateCore(locale, `brief.KIND.${el.kind}`);
      lines.push(
        `${idx + 1}. **#${idx + 1} [${kind}] ${el.label || translateCore(locale, 'brief.untitled')}${lockTag}${draftReferenceTag(doc, el)}**`,
        `${translateCore(locale, 'brief.coverage')}${posDesc}`,
        `${translateCore(locale, 'brief.appearance')}${el.caption.trim() || translateCore(locale, 'brief.toRefine')}${textPart}`,
      );
      appendDraftFacing(lines, el, locale);
    });
  }

  const locked = sorted.filter((e) => e.locked);
  if (locked.length > 0) {
    lines.push('', translateCore(locale, 'brief.lockedHeading'));
    lines.push(locked.map((e) => `- ${e.label || e.id}`).join('\n'));
  }

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  appendSourceContextSection(lines, doc);
  lines.push(
    '',
    translateCore(locale, 'brief.draftGuidance'),
  );

  return lines.join('\n');
}

/** 2. 前期版式稿（MOSS JSON 布局模式） */
function buildMossDraftMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const compiled = compileMossLayout(doc);
  const lines: string[] = [
    translateCore(locale, 'brief.mossHeading'),
    translateCore(locale, 'brief.mossMode'),
    `${translateCore(locale, 'brief.workflowCanvas')}${doc.canvas.width} × ${doc.canvas.height}`,
    validationStatus(compiled.valid, locale),
  ];
  appendPromptProfile(lines, doc, locale);
  appendPaletteSection(lines, doc, locale);
  appendCameraSection(lines, doc, locale);

  if (compiled.issues.length > 0) {
    lines.push('', translateCore(locale, 'brief.validationIssues'));
    for (const issue of compiled.issues) {
      lines.push(`- [${issue.level.toUpperCase()}] ${issue.message}`);
    }
  }

  lines.push('', translateCore(locale, 'brief.blocksHeading'));
  const sorted = draftOrder(doc);
  sorted.forEach((el, idx) => {
    const posDesc = el.reference?.visible === false ? hiddenReferenceText(el.reference, locale)
      : describePlacement(el.bbox, el.rotation, doc.canvas.width, doc.canvas.height, locale);
    const textPart = el.text?.trim() ? `${translateCore(locale, 'brief.renderText')}\`${el.text}\`` : '';
    lines.push(
      `${idx + 1}. **#${idx + 1} ${el.label || el.kind}${el.locked ? ' [LOCK]' : ''}${draftReferenceTag(doc, el)}**${translateCore(locale, 'brief.colon')}${posDesc} — ${el.caption.trim() || translateCore(locale, 'brief.missingCaption')}${textPart}`,
    );
    appendDraftFacing(lines, el, locale);
  });

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  lines.push(
    '',
    translateCore(locale, 'brief.mossJson'),
    '```json',
    compiled.finalSingleLineJson,
    '```',
  );
  appendSourceContextSection(lines, doc);
  lines.push(
    '',
    translateCore(locale, 'brief.mossGuidance'),
  );

  return lines.join('\n');
}

function validationStatus(valid: boolean, locale: BoardLocale): string {
  return valid ? translateCore(locale, 'brief.validationPassed') : translateCore(locale, 'brief.validationFailed');
}

/** 通用区域布局及其在标注图上的位置。 */
function buildRegionalDraftMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const { width, height } = doc.canvas;
  const compiled = compileRegionalLayout(doc);
  const lines = [
    translateCore(locale, 'brief.regionalHeading'),
    `${translateCore(locale, 'brief.workflowCanvas')}${width} × ${height}`,
    validationStatus(compiled.valid, locale),
  ];
  appendPromptProfile(lines, doc, locale);
  appendPaletteSection(lines, doc, locale);
  appendCameraSection(lines, doc, locale);

  if (compiled.issues.length) {
    lines.push('', translateCore(locale, 'brief.validationIssues'));
    for (const issue of compiled.issues) {
      lines.push(`- [${issue.level.toUpperCase()}] ${issue.message}`);
    }
  }

  lines.push('', translateCore(locale, 'brief.regionsHeading'));
  const regionsByNumber = new Map(compiled.payload?.regions.map(region => [region.index, region]));
  const sorted = draftOrder(doc);
  if (!sorted.length) lines.push(translateCore(locale, 'brief.noRegions'));
  sorted.forEach((element, index) => {
    const position = element.reference?.visible === false ? hiddenReferenceText(element.reference, locale)
      : describePlacement(element.bbox, element.rotation, width, height, locale);
    const label = element.label.trim() || (translateCore(locale, `brief.KIND.${element.kind}`));
    const lockTag = element.locked ? ' [LOCK]' : '';
    const text = element.text?.trim() ? `${translateCore(locale, 'brief.renderText')}${element.text}` : '';
    lines.push(
      `${index + 1}. **#${index + 1} ${label}${lockTag}${draftReferenceTag(doc, element)}**${translateCore(locale, 'brief.colon')}${position}`,
      `${translateCore(locale, 'brief.appearance')}${element.caption.trim() || translateCore(locale, 'brief.none')}${text}`,
    );
    appendDraftFacing(lines, element, locale);
    const region = regionsByNumber.get(index + 1);
    if (region) {
      const { area_px_8: px, bbox_xyxy_norm: bbox } = region;
      lines.push(
        `${translateCore(locale, 'brief.area')}x=${px.x}, y=${px.y}, width=${px.width}, height=${px.height}${region.strength !== 1 ? `, strength=${region.strength}` : ''}`,
        `${translateCore(locale, 'brief.normalized')}\`[${bbox.join(', ')}]\``,
      );
    }
  });

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  if (compiled.valid) {
    lines.push('', translateCore(locale, 'brief.regionalJson'), '```json', compiled.formattedJson, '```');
  }
  appendSourceContextSection(lines, doc);
  if (locale !== 'zh') lines.push('', translateCore(locale, 'brief.regionalGuidance'));
  return lines.join('\n');
}

export function sourceParameterLabels(context: CritiqueSourceContext, locale: BoardLocale = 'zh'): string[] {
  const loras = context.loras?.filter(lora => lora.name.trim()).map(lora => {
    const weights = [
      lora.strengthModel !== undefined && (translateCore(locale, 'brief.modelPrefix') + lora.strengthModel),
      lora.strengthClip !== undefined && ('CLIP ' + lora.strengthClip),
    ].filter(Boolean);
    if (!weights.length) return lora.name;
    return lora.name + (translateCore(locale, 'brief.weights', weights.join(translateCore(locale, 'brief.comma'))));
  });
  const size = context.width !== undefined && context.height !== undefined
    ? context.width + ' × ' + context.height
    : context.width !== undefined ? translateCore(locale, 'brief.width') + context.width
      : context.height !== undefined ? translateCore(locale, 'brief.height') + context.height : undefined;
  const fields: [string, string | number | undefined][] = [
    [translateCore(locale, 'brief.model'), context.model], ['LoRA', loras?.join(translateCore(locale, 'brief.listSeparator'))], [translateCore(locale, 'brief.parameter.Sampler'), context.sampler],
    [translateCore(locale, 'brief.parameter.Scheduler'), context.scheduler], [translateCore(locale, 'brief.parameter.Steps'), context.steps], ['CFG', context.cfg],
    [translateCore(locale, 'brief.parameter.Guidance'), context.guidance], [translateCore(locale, 'brief.parameter.Shift'), context.shift], [translateCore(locale, 'brief.parameter.Seed'), context.seed], [translateCore(locale, 'brief.size'), size],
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

  const locale = resolveBoardLocale(doc.locale);
  const { context, parameters } = source;
  const label = translateCore(locale, `brief.SOURCE.${context.source}`);
  lines.push('', doc.mode === 'draft'
    ? (translateCore(locale, 'brief.linkedContext', label))
    : (translateCore(locale, 'brief.originalContext', label)));
  if (doc.mode === 'draft' && doc.critique.imageName?.trim()) {
    lines.push(`${translateCore(locale, 'brief.linkedImage')}${doc.critique.imageName.trim()}`);
  }
  if (parameters.length) lines.push(translateCore(locale, 'brief.generationSettings') + parameters.join(translateCore(locale, 'brief.parameterSeparator')));
  if (context.positivePrompt.trim()) {
    const isMoss = context.hasMossLayout ?? Boolean(parseSourceMossDraft(context, doc.canvas));
    lines.push(...promptBlock(translateCore(locale, 'brief.positivePrompt'), context.positivePrompt, isMoss ? 'json' : ''));
  }
  if (context.negativePrompt?.trim()) lines.push(...promptBlock(translateCore(locale, 'brief.negativePrompt'), context.negativePrompt));
  return true;
}

/** 出图后差异反馈（Critique / Diff 模式）。 */
function buildCritiqueMarkdown(doc: AtelierBoardDocument): string {
  const locale = resolveBoardLocale(doc.locale);
  const { canvas, critique } = doc;
  const { width, height } = canvas;
  const imgW = critique.imageNaturalWidth || width;
  const imgH = critique.imageNaturalHeight || height;
  const items = openItems(doc);
  const resolvedCount = critique.items.length - items.length;
  const suggestionCount = critique.suggestions?.length ?? 0;
  const strategy = effectiveCritiqueStrategy(critique);

  const lines: string[] = [
    translateCore(locale, 'brief.critiqueHeading', critique.round),
    `${translateCore(locale, 'brief.strategyField')}${critiqueStrategyLabel(strategy, locale)}`,
    translateCore(locale, 'brief.baseImageField', critique.imageName || translateCore(locale, 'brief.untitledRender'), imgW, imgH),
    translateCore(locale, 'brief.feedback', items.length, resolvedCount > 0 ? translateCore(locale, 'brief.resolved', resolvedCount) : ''),
  ];
  appendPromptProfile(lines, doc, locale);
  if (suggestionCount > 0) {
    lines.push(translateCore(locale, 'brief.suggestions', suggestionCount));
  }
  if (strategy === 'iterative-restore' && critique.targetImageName) {
    lines.push(`${translateCore(locale, 'brief.restorationTarget')}${critique.targetImageName}`);
  }
  if (imgW !== width || imgH !== height) {
    lines.push(translateCore(locale, 'brief.annotationCoordinates', width, height));
  }

  if (critique.globalNote.trim()) {
    lines.push(`${translateCore(locale, 'brief.overallFeedback')}${critique.globalNote.trim()}`);
  }

  appendCameraSection(lines, doc, locale);
  if (!appendSourceContextSection(lines, doc)) {
    lines.push(translateCore(locale, 'brief.missingPrompt'));
  }

  appendPaletteSection(lines, doc, locale);
  lines.push('', translateCore(locale, 'brief.editsHeading'));

  if (items.length === 0) {
    lines.push(translateCore(locale, 'brief.noEdits'));
  } else {
    items.forEach((item, idx) => {
      const actualDesc = describePlacement(item.actualBbox, item.actualRotation, width, height, locale);
      const opLabel = translateCore(locale, `brief.CRITIQUE_OP.${item.op}`);
      const header = `${idx + 1}. **#${idx + 1} [${opLabel}] ${item.label || translateCore(locale, 'brief.localArea')}${critiqueReferenceTag(doc, item)}**`;
      lines.push(header);
      lines.push(`${translateCore(locale, 'brief.actualPosition')}${actualDesc}${translateCore(locale, 'brief.coordinates')}\`[${item.actualBbox.map(Math.round).join(', ')}]\``);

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
          `${translateCore(locale, 'brief.targetPosition')}${targetDesc}${translateCore(locale, 'brief.coordinates')}\`[${t.map(Math.round).join(', ')}]\``,
          describeDisplacement(dx, dy, scaleRatio, locale),
        );
        const actualAngle = normalizeRotation(item.actualRotation);
        const targetAngle = normalizeRotation(item.targetRotation);
        if (actualAngle !== targetAngle) {
          const change = `${signedDegrees(actualAngle)} → ${signedDegrees(targetAngle)}`;
          lines.push(translateCore(locale, 'brief.rotation', change, targetAngle ? '' : translateCore(locale, 'brief.straightened')));
        }
      }

      if (item.comment.trim()) {
        lines.push(`${translateCore(locale, 'brief.intendedEdit')}${item.comment.trim()}`);
      }
      if (item.targetFacingYaw !== undefined) {
        lines.push(`${translateCore(locale, 'brief.targetFacing')}${describeFacingYaw(item.targetFacingYaw, locale)}`);
      }
    });
  }

  appendVectorsSection(lines, doc);
  appendSketchesSection(lines, doc);
  appendReferencesSection(lines, doc);
  appendCritiqueGuidance(locale, lines, critique, strategy);
  return lines.join('\n');
}

function describeDisplacement(dx: number, dy: number, scaleRatio: string, locale: BoardLocale): string {
  const horizontal = dx === 0 ? translateCore(locale, 'brief.noHorizontal') : dx > 0 ? translateCore(locale, 'brief.right', dx) : translateCore(locale, 'brief.left', Math.abs(dx));
  const vertical = dy === 0 ? translateCore(locale, 'brief.noVertical') : dy > 0 ? translateCore(locale, 'brief.down', dy) : translateCore(locale, 'brief.up', Math.abs(dy));
  return translateCore(locale, 'brief.geometryChange', horizontal, vertical, scaleRatio);
}

function appendCritiqueGuidance(
  locale: BoardLocale,
  lines: string[], critique: AtelierBoardDocument['critique'], strategy: ReturnType<typeof effectiveCritiqueStrategy>,
) {
  const hasPrompt = Boolean(critique.sourceContext?.positivePrompt.trim());
  lines.push('', translateCore(locale, 'brief.nextSteps'));
  if (critique.items.some(item => item.status === 'open' && item.op === 'remove')) {
    lines.push(translateCore(locale, 'brief.deleteGuidance'));
  }
  if (strategy === 'reference-remix') {
    lines.push(hasPrompt
      ? translateCore(locale, 'brief.remixWithSource')
      : translateCore(locale, 'brief.remixWithoutSource'));
    lines.push(translateCore(locale, 'brief.remixGuidance'));
  } else if (strategy === 'iterative-restore') {
    lines.push(translateCore(locale, 'brief.restoreRound', critique.round));
    if (hasRestoreComparison(critique)) {
      lines.push(translateCore(locale, 'brief.compareGuidance'));
    }
    lines.push(hasPrompt
      ? translateCore(locale, 'brief.restoreRevision')
      : translateCore(locale, 'brief.restoreFirstDraft'));
    lines.push(translateCore(locale, 'brief.saveRevision'));
  } else {
    lines.push(translateCore(locale, 'brief.incrementalGuidance'));
  }
}
