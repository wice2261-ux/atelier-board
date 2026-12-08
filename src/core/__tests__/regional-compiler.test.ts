import { describe, expect, it } from 'vitest';
import { getDialect, listDialects } from '../dialect-registry';
import { compileRegionalLayout, validateForRegionalLayout } from '../regional-compiler';
import { createInitialDocument, type DraftElement } from '../schema';
import { buildCompactSubmissionSummary, buildSemanticContext } from '../semantic-lens';

function region(id: string, bbox: DraftElement['bbox'], overrides: Partial<DraftElement> = {}): DraftElement {
  return { id, label: id, kind: 'region', caption: '云层', bbox, zIndex: 0, locked: false, ...overrides };
}

describe('通用区域编译器', () => {
  it('分开存储全局与区域矢量提示，可关闭注入并兼容原有语言参数', () => {
    const doc = createInitialDocument(undefined, 'zh');
    doc.summary = { ...doc.summary, caption: ' Cloud sea ' };
    doc.draftElements = [region('云层', [0, 0, 64, 64]), region('山峰', [64, 0, 128, 64])];
    doc.vectors = [
      { id: 'v1', kind: 'light', label: '', comment: '', from: [10, 10], to: [80, 80] },
      {
        id: 'v2', kind: 'gaze', label: '', comment: '', from: [10, 10], to: [80, 10],
        fromAnchor: { elementId: '云层', relX: 0.5, relY: 0.5 },
      },
    ];

    const enabled = compileRegionalLayout(doc);
    expect(enabled.payload).toMatchObject({
      base_prompt: 'Cloud sea', vector_cues: [expect.stringContaining('主光')],
      regions: [{ prompt: '云层', vector_cues: [expect.stringContaining('视线朝右')] }, { prompt: '云层' }],
    });
    expect(enabled.payload?.regions[1]).not.toHaveProperty('vector_cues');
    expect(compileRegionalLayout(doc, 'en').payload?.vector_cues).toEqual([expect.stringContaining('key light')]);

    const disabled = compileRegionalLayout(doc, { includeVectors: false });
    expect(disabled).toEqual(compileRegionalLayout({ ...doc, vectors: undefined }));
    expect(disabled.formattedJson).not.toContain('vector_cues');
  });

  it('按图层顺序对齐区域像素，并将画布边缘的不足 8 像素部分钳制到可用网格', () => {
    const doc = createInitialDocument();
    doc.canvas = { width: 103, height: 81, gridMultiple: 16 };
    doc.summary = { ...doc.summary, caption: ' 云海 ', meta: [' 横幅 ', ''] };
    doc.draftElements = [
      region('标题', [99.25, 79.5, 103, 81], {
        kind: 'text', caption: '', text: ' 光 ', zIndex: 5, locked: true,
      }),
      region('背景', [11.5, 9.25, 24.8, 19.3]),
    ];

    const result = compileRegionalLayout(doc);
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(2);
    expect(result.issues.every(issue => issue.level === 'warning' && issue.message.includes('8'))).toBe(true);
    expect(result.payload).toEqual({
      format: 'atelier-regional-area/v1',
      canvas: { width: 103, height: 81 },
      base_prompt: '云海',
      meta: ['横幅'],
      regions: [
        {
          index: 1, label: '背景', kind: 'region', prompt: '云层', locked: false, strength: 1,
          area_px_8: { x: 8, y: 8, width: 24, height: 16 },
          bbox_xyxy_norm: [0.1117, 0.1142, 0.2408, 0.2383],
          area_pct: { x: 0.1117, y: 0.1142, width: 0.1291, height: 0.1241 },
        },
        {
          index: 2, label: '标题', kind: 'text', prompt: '', text: ' 光 ', locked: true, strength: 1,
          area_px_8: { x: 88, y: 72, width: 8, height: 8 },
          bbox_xyxy_norm: [0.9636, 0.9815, 1, 1],
          area_pct: { x: 0.9636, y: 0.9815, width: 0.0364, height: 0.0185 },
        },
      ],
    });
    expect(result.formattedJson).toContain('\n  "format": "atelier-regional-area/v1"');
    expect(JSON.parse(result.formattedJson)).toEqual(result.payload);
  });

  it('百分比区域四舍五入后仍在画幅内', () => {
    const doc = createInitialDocument();
    doc.canvas = { width: 20_000, height: 20_000, gridMultiple: 16 };
    doc.draftElements = [region('边缘区域', [2501, 2501, 20_000, 20_000])];

    expect(compileRegionalLayout(doc).payload?.regions[0]).toMatchObject({
      bbox_xyxy_norm: [0.1251, 0.1251, 1, 1],
      area_pct: { x: 0.1251, y: 0.1251, width: 0.8749, height: 0.8749 },
    });
  });

  it('报告越界与退化框错误，以及缺少外观和文字的警告', () => {
    const doc = createInitialDocument();
    doc.canvas = { width: 64, height: 48, gridMultiple: 16 };
    doc.draftElements = [
      region('out', [-1, 0, 12, 10]),
      region('flat', [10, 7, 20, 7]),
      region('blank', [10, 10, 20, 20], { caption: ' ', text: '\t' }),
    ];

    expect(validateForRegionalLayout(doc)).toEqual([
      expect.objectContaining({ level: 'error', elementId: 'out', message: expect.stringContaining('超出画布边界') }),
      expect.objectContaining({ level: 'error', elementId: 'flat', message: expect.stringContaining('退化框') }),
      expect.objectContaining({ level: 'warning', elementId: 'blank' }),
    ]);
    expect(compileRegionalLayout(doc)).toMatchObject({ valid: false, payload: null, formattedJson: '' });
  });

  it('拒绝非正整数画幅', () => {
    const doc = createInitialDocument();
    doc.canvas = { width: 0, height: 48.5, gridMultiple: 16 };

    expect(validateForRegionalLayout(doc)).toEqual([
      expect.objectContaining({ level: 'error', message: expect.stringContaining('画布宽度') }),
      expect.objectContaining({ level: 'error', message: expect.stringContaining('画布高度') }),
    ]);
  });

  it('画幅不足一个 8 像素网格时定位无法编译的区域', () => {
    const doc = createInitialDocument();
    doc.canvas = { width: 7, height: 8, gridMultiple: 16 };
    doc.draftElements = [region('窄幅区域', [0, 0, 7, 8])];

    const result = compileRegionalLayout(doc);
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ level: 'error', elementId: '窄幅区域' }));
  });

  it('在方言注册表中提供通用区域 JSON 和校验诊断', () => {
    const doc = createInitialDocument();
    const dialect = getDialect('regional-area');

    expect(dialect?.name).toBe('通用区域 / ComfyUI Area');
    expect(listDialects()).toContain(dialect);
    const result = dialect!.compile(doc);
    expect(result).toMatchObject({ format: 'json', valid: true, warnings: [] });
    expect(JSON.parse(result.content)).toMatchObject({ format: 'atelier-regional-area/v1' });

    doc.draftElements = [region('越界区域', [-1, 0, 10, 10])];
    const invalid = dialect!.compile(doc);
    expect(invalid.valid).toBe(false);
    expect(invalid.warnings).toContainEqual(expect.stringContaining('[error]'));
  });

  it('在语义稿中输出坐标摘要、区域 JSON、矢量箭头与关联基底', () => {
    const doc = createInitialDocument();
    doc.outputIntent = 'regional-area';
    doc.canvas = { width: 64, height: 48, gridMultiple: 16 };
    doc.draftElements = [region('云海', [5, 7, 24, 16])];
    doc.vectors = [{ id: 'v1', kind: 'light', label: '晨光', comment: '', from: [4, 4], to: [16, 16] }];
    doc.critique.sourceContext = { source: 'manual', positivePrompt: 'misty mountains' };

    const markdown = buildSemanticContext(doc);
    expect(markdown).toContain('64 × 48');
    expect(markdown).toContain('校验状态');
    expect(markdown).toContain('画面偏左上');
    expect(markdown).toContain('ConditioningSetArea');
    expect(markdown).toContain('[0.0781, 0.1458, 0.375, 0.3333]');
    expect(markdown).toContain('V1 [主光来向] 晨光');
    expect(markdown).toContain('关联基底上下文');
    expect(markdown).toContain('misty mountains');
    const json = markdown.match(/```json\n([\s\S]+?)\n```/)?.[1];
    expect(JSON.parse(json ?? '')).toMatchObject({
      format: 'atelier-regional-area/v1',
      regions: [
        { area_px_8: { x: 0, y: 0, width: 24, height: 16 }, bbox_xyxy_norm: [0.0781, 0.1458, 0.375, 0.3333] },
      ],
    });
    expect(buildCompactSubmissionSummary(doc)).toContain('- 模式：通用区域布局（ComfyUI Area）');
  });
});

it.each(['zh', 'en'] as const)('以 %s 展示自定义区域权重及其编译值', locale => {
  const doc = createInitialDocument(undefined, locale);
  doc.outputIntent = 'regional-area';
  doc.draftElements = [
    region('晨雾', [0, 0, 16, 16], { strength: 1.354 }),
    region('远景', [16, 16, 32, 32]),
  ];
  expect(compileRegionalLayout(doc).payload?.regions.map(item => item.strength)).toEqual([1.35, 1]);
  expect(buildSemanticContext(doc)).toMatch(/ConditioningSetArea[^\n]*strength=1\.35/);
  expect(buildSemanticContext(doc)).not.toMatch(/strength=1(?:\s|$)/);
});

it.each([0, 2.5, NaN])('拒绝无效区域权重 %s', strength => {
  const doc = createInitialDocument();
  doc.draftElements = [region('晨雾', [0, 0, 16, 16], { strength })];
  expect(compileRegionalLayout(doc).valid).toBe(false);
  expect(validateForRegionalLayout(doc, 'zh')).toEqual([
    expect.objectContaining({ level: 'error', elementId: '晨雾', message: expect.stringContaining('0.1 ~ 2.0') }),
  ]);
  expect(validateForRegionalLayout(doc, 'en')[0].message).toContain('between 0.1 and 2.0');
});
