import { compileComfyUiRegionalWorkflow } from '../comfyui-workflow';
import { expect, it } from 'vitest';
import { compileMossLayout } from '../moss-compiler';
import { compileRegionalLayout } from '../regional-compiler';
import { DEFAULT_PROMPT_LANGUAGE, createInitialDocument, type AtelierBoardDocument, type CritiqueStrategy } from '../schema';
import { buildCompactBoardSummary, buildSemanticContext } from '../semantic-lens';

function englishBoard(): AtelierBoardDocument {
  const doc = createInitialDocument(undefined, 'en');
  doc.draftElements = [{
    id: 'subject', kind: 'subject', label: 'Hiker', caption: 'A hiker looking down the ridge',
    bbox: [0, 0, 384, 256], zIndex: 0, locked: true,
    reference: {
      assetId: 'A', role: 'character', cropBbox: [0, 0, 200, 200], opacity: 1, visible: true,
      sourceVector: { kind: 'gaze', from: [0, 0], to: [200, 200] },
    },
  }];
  doc.vectors = [{ id: 'light', kind: 'light', label: '', comment: '', from: [0, 0], to: [1500, 1000], depthHint: 'toward-camera' }];
  doc.references = ['A', 'B'].map(code => ({
    id: code, code, name: `${code}.png`, naturalWidth: 200, naturalHeight: 200, imageDataUrl: '',
  }));
  return doc;
}

it.each([
  ['spatial-discussion', 'Draft Layout', 'Locked Elements (LOCK)'],
  ['moss-layout-json', 'MOSS JSON Layout Draft', 'Compiled Single-Line MOSS JSON'],
  ['regional-area', 'Regional Area / ComfyUI', 'ConditioningSetArea'],
] as const)('renders English semantic context for %s', (intent, heading, detail) => {
  const doc = englishBoard();
  doc.outputIntent = intent;
  const markdown = buildSemanticContext(doc);
  for (const text of [
    heading, detail, 'top-left', 'V1 [Key Light]', 'to bottom-right', 'toward camera', 'Asset Usage',
    'Ref A', 'Ref B', 'Character / Subject', 'Source image arrow (Gaze)', 'No linked layers',
  ]) expect(markdown).toContain(text);
  expect(markdown).not.toMatch(/\p{Script=Han}/u);
  expect(buildSemanticContext(doc, 'zh')).toMatch(/\p{Script=Han}/u);
  const compact = buildCompactBoardSummary(doc);
  expect(compact).toContain('Ref A(Character)');
  expect(compact).toContain('get_board_state');
  expect(compact).not.toMatch(/\p{Script=Han}/u);
});

it.each([
  ['incremental', 'Incremental Edit', 'revise the base prompt'],
  ['reference-remix', 'Reference Remix', 'composition and mood reference'],
  ['iterative-restore', 'Iterative Restore', 'compare the **original target**'],
] as const)('renders English feedback and guidance for %s', (strategy: CritiqueStrategy, label, guidance) => {
  const doc = englishBoard();
  doc.mode = 'critique';
  doc.critique = {
    round: 2, strategy, targetImageName: 'target.png', imageName: 'render.png',
    globalNote: 'The subject feels too close.',
    sourceContext: { source: 'comfyui-png', positivePrompt: 'Alpine poster', negativePrompt: 'fog', model: 'moss' },
    items: [{
      id: 'move', op: 'move', status: 'open', label: 'Hiker', comment: 'Move down and right',
      actualBbox: [0, 0, 384, 256], targetBbox: [384, 256, 768, 512],
    }],
  };
  const markdown = buildSemanticContext(doc);
  for (const text of [
    'Critique & Diff · Round 2', label, guidance, 'Original Positive Prompt', 'Original Negative Prompt',
    'Generation settings', 'Target position', '384 px right', 'sync_prompt_to_board',
  ]) expect(markdown).toContain(text);
  expect(markdown).not.toMatch(/\p{Script=Han}/u);
  expect(buildCompactBoardSummary(doc)).not.toMatch(/\p{Script=Han}/u);
});

it('本地化 MOSS 和通用区域诊断与矢量提示，并保留原有布局数据', () => {
  const doc = englishBoard();
  doc.canvas.width = 1537;
  const moss = compileMossLayout(doc);
  const regional = compileRegionalLayout(doc);
  const regionalZh = compileRegionalLayout(doc, 'zh');
  expect(moss.issues[0].message).toContain('must be a positive multiple of 16');
  expect(regional.issues[0].message).toContain('align to 8 pixels');
  expect([...moss.issues, ...regional.issues].map(issue => issue.message).join(' ')).not.toMatch(/\p{Script=Han}/u);
  expect(compileMossLayout(doc, 'zh').finalPayload).toEqual(moss.finalPayload);
  expect(compileRegionalLayout(doc, { locale: 'zh', includeVectors: false }).payload)
    .toEqual(compileRegionalLayout(doc, { locale: 'en', includeVectors: false }).payload);
  expect(regional.payload?.vector_cues).toEqual([expect.stringContaining('key light')]);
  expect(regionalZh.payload?.vector_cues).toEqual([expect.stringContaining('主光')]);
  expect(compileMossLayout(doc, 'zh').issues[0].message).toMatch(/\p{Script=Han}/u);
  expect(regionalZh.issues[0].message).toMatch(/\p{Script=Han}/u);
});

it.each(['spatial-discussion', 'moss-layout-json', 'regional-area', 'critique'] as const)(
  '为 %s 注入双语模型预设，并省略全自动预设',
  intent => {
    const doc = createInitialDocument();
    if (intent === 'critique') doc.mode = 'critique';
    else doc.outputIntent = intent;
    const original = buildSemanticContext(doc);
    doc.promptProfile = { targetModel: 'auto', promptLanguage: 'auto' };
    expect(buildSemanticContext(doc)).toBe(original);
    doc.promptProfile = { targetModel: 'qwen-image', promptLanguage: 'zh' };
    expect(buildSemanticContext(doc)).toContain('**目标模型**：Qwen-Image');
    expect(buildSemanticContext(doc)).toContain('**提示词语法**：使用清晰的自然语言');
    expect(buildSemanticContext(doc)).toContain('**提示词语言偏好**：中文');

    doc.locale = 'en';
    doc.promptProfile = { targetModel: 'custom', customModel: '模型甲', promptLanguage: 'en' };
    expect(buildSemanticContext(doc)).toContain('**Target model**: 模型甲');
    expect(buildSemanticContext(doc)).toContain('**Prompt syntax**: Follow the custom model');
    expect(buildSemanticContext(doc)).toContain('**Prompt language preference**: English');
  },
);

it.each([
  ['a1111-png', 'A1111 / Forge PNG 自动提取', 'Extracted from A1111 / Forge PNG'],
  ['novelai-png', 'NovelAI PNG 自动提取', 'Extracted from NovelAI PNG'],
  ['image-exif', '图像 EXIF / XMP 自动提取', 'Extracted from image EXIF / XMP'],
] as const)('为 %s 渲染双语来源标签', (source, zh, en) => {
  const doc = createInitialDocument();
  doc.critique.sourceContext = { source, positivePrompt: '晨雾' };
  expect(buildSemanticContext(doc)).toContain(zh);
  doc.locale = 'en';
  expect(buildSemanticContext(doc)).toContain(en);
});

it('韩文简报保留自定义提示词语言，并支持默认英文偏好', () => {
  const doc = englishBoard();
  doc.locale = 'ko';
  doc.promptProfile = { targetModel: 'auto', promptLanguage: 'custom', customPromptLanguage: ' 한국어 ' };
  const markdown = buildSemanticContext(doc);
  expect(markdown).toContain('한국어');
  expect(markdown).toContain('주광');
  expect(markdown).not.toMatch(/\p{Script=Han}/u);
  doc.promptProfile.promptLanguage = DEFAULT_PROMPT_LANGUAGE;
  expect(buildSemanticContext(doc)).toContain('영어');
});

it('韩文编译诊断和工作流说明', () => {
  const doc = englishBoard();
  doc.locale = 'ko';
  const result = JSON.stringify(compileComfyUiRegionalWorkflow(doc));
  expect(result).toContain('잠재 공간');
  expect(result).toContain('최종 영역 컨디셔닝');
  doc.canvas.width++;
  expect(compileMossLayout(doc).issues[0].message).toContain('16의 양의 배수');
  expect(compileRegionalLayout(doc).issues[0].message).toContain('8픽셀 단위');
});
