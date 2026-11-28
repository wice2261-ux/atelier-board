import { describe, expect, it } from 'vitest';
import { parseDocument } from '../../adapters/clipboard-file';
import { compileMossLayout } from '../moss-compiler';
import { referenceSheetInputs } from '../reference-sheet';
import { compileRegionalLayout } from '../regional-compiler';
import {
  createInitialDocument, MAX_REFERENCE_ASSETS, nextReferenceCode,
  REFERENCE_ROLE_LABELS, REFERENCE_ROLE_SHORT_LABELS, referenceSourceVectors,
  type AtelierBoardDocument, type ReferenceAsset, type ReferenceSourceVector,
} from '../schema';
import { buildCompactSubmissionSummary, buildSemanticContext } from '../semantic-lens';

function asset(code: string, name = `${code}.png`): ReferenceAsset {
  return {
    id: `asset-${code}`, code, name, imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    naturalWidth: 800, naturalHeight: 600,
  };
}

function collage(): AtelierBoardDocument {
  const doc = createInitialDocument();
  doc.references = [asset('A', '街景.png'), asset('B', '角色.png'), asset('C', '暖光.png')];
  const { width, height } = doc.canvas;
  doc.draftElements = [
    {
      id: 'background', kind: 'region', label: '街巷', caption: '夜间街巷', bbox: [0, 0, width, height],
      zIndex: 0, locked: false,
      reference: { assetId: 'asset-A', role: 'background', cropBbox: [0, 0, 800, 600], opacity: 1, visible: true },
    },
    {
      id: 'character', kind: 'subject', label: '骑车人', caption: '戴帽子的骑车人', bbox: [128, 96, 640, 560],
      zIndex: 1, locked: false,
      reference: { assetId: 'asset-B', role: 'character', cropBbox: [20, 30, 220, 250], opacity: 0.6, visible: true },
    },
    {
      id: 'lighting', kind: 'region', label: '暖色顶光', caption: '参考这套暖色顶光打光', bbox: [128, 96, 640, 560],
      zIndex: 2, locked: false,
      reference: {
        assetId: 'asset-C', role: 'lighting', cropBbox: [200, 200, 600, 400], opacity: 0.4, visible: false,
        sourceVector: { kind: 'light', from: [80, 40], to: [480, 520], depthHint: 'toward-camera' },
      },
    },
  ];
  doc.critique.items = [{
    id: 'critique', op: 'fix', label: '补暖光', comment: '打光靠近参考图',
    actualBbox: [16, 16, 128, 128], status: 'open', referenceAssetId: 'asset-C',
  }];
  return doc;
}

const sourceVectors: ReferenceSourceVector[] = [
  { kind: 'gaze', from: [220, 60], to: [400, 60], depthHint: 'away-from-camera' },
  { kind: 'direction', from: [350, 500], to: [350, 90] },
];

function critiqueCollage(): AtelierBoardDocument {
  const doc = collage();
  doc.mode = 'critique';
  const [item] = doc.critique.items;
  doc.critique.items.unshift({
    ...item, id: 'crop', op: 'add', label: '衣袖细节', comment: '参考袖口纹理', referenceAssetId: 'asset-B',
    reference: { assetId: 'asset-B', role: 'none', cropBbox: [50, 80, 480, 400], opacity: 0.8, visible: true, sourceVectors },
  });
  return doc;
}

describe('多图参考工程档案', () => {
  it('从 A–F 复用首个空缺编号', () => {
    expect(MAX_REFERENCE_ASSETS).toBe(6);
    expect(nextReferenceCode([])).toBe('A');
    expect(nextReferenceCode([asset('C'), asset('A')])).toBe('B');
    expect(nextReferenceCode('ABCDE'.split('').map(code => asset(code)))).toBe('F');
    expect(() => nextReferenceCode('ABCDEF'.split('').map(code => asset(code)))).toThrow();
  });

  it('可读入未包含素材字段的旧档案', () => {
    const doc = createInitialDocument();
    expect(doc.references).toEqual([]);
    delete doc.references;
    expect(parseDocument(JSON.stringify(doc))).toEqual({ ...doc, references: [] });
  });

  it('保留素材、贴片裁选、源图箭头和挑刺关联', () => {
    const doc = collage();
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it('参考维度以无为首选项', () => {
    expect(Object.entries(REFERENCE_ROLE_LABELS)[0]).toEqual(['none', '无（自定义）']);
    expect(Object.entries(REFERENCE_ROLE_SHORT_LABELS)[0]).toEqual(['none', '无']);
  });

  it('往返保留评审贴片与全部箭头', () => {
    const doc = critiqueCollage();
    const parsed = parseDocument(JSON.stringify(doc));
    expect(parsed).toEqual(doc);
    expect(referenceSourceVectors(parsed.critique.items[0].reference!)).toEqual(sourceVectors);
  });

  it('往返保留草案贴片的全部箭头', () => {
    const doc = collage();
    doc.draftElements[1].reference!.sourceVectors = sourceVectors;
    const parsed = parseDocument(JSON.stringify(doc));
    expect(referenceSourceVectors(parsed.draftElements[1].reference!)).toEqual(sourceVectors);
  });

  it('统一读取旧字段，新数组有内容时只计一次', () => {
    const legacy = parseDocument(JSON.stringify(collage())).draftElements[2].reference!;
    expect(referenceSourceVectors(legacy)).toEqual([legacy.sourceVector]);
    expect(referenceSourceVectors({ ...legacy, sourceVectors: [] })).toEqual([legacy.sourceVector]);
    expect(referenceSourceVectors({ sourceVector: sourceVectors[0], sourceVectors })).toEqual(sourceVectors);
    expect(referenceSourceVectors({})).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['不是数组', {}],
    ['空值', null],
    ['包含空值素材', [null]],
    ['超过六张', 'ABCDEFG'.split('').map(code => asset(code))],
    ['素材 ID 重复', [asset('A'), { ...asset('B'), id: 'asset-A' }]],
    ['素材编号重复', [asset('A'), { ...asset('B'), code: 'A' }]],
    ['素材编号越界', [asset('G')]],
    ['素材 ID 不是字符串', [{ ...asset('A'), id: 1 }]],
    ['素材文件名不是字符串', [{ ...asset('A'), name: null }]],
    ['素材图像缺少 DataURL', [{ ...asset('A'), imageDataUrl: 'https://example.com/a.png' }]],
    ['素材宽度为零', [{ ...asset('A'), naturalWidth: 0 }]],
    ['素材高度非整数', [{ ...asset('A'), naturalHeight: 3.5 }]],
  ])('拒绝素材字段%s', (_label, references) => {
    expect(() => parseDocument(JSON.stringify({ ...createInitialDocument(), references }))).toThrow();
  });

  it.each<[string, Record<string, unknown>]>([
    ['源图不存在', { assetId: 'unknown' }],
    ['维度非法', { role: 'constructor' }],
    ['裁剪框退化', { cropBbox: [0, 0, 0, 100] }],
    ['裁剪框颠倒', { cropBbox: [100, 0, 0, 100] }],
    ['裁剪框越过左边界', { cropBbox: [-1, 0, 100, 100] }],
    ['裁剪框越过右边界', { cropBbox: [0, 0, 801, 600] }],
    ['裁剪框坐标不足', { cropBbox: [0, 0, 100] }],
    ['裁剪框坐标不是数字', { cropBbox: [0, 0, '100', 100] }],
    ['透明度过低', { opacity: -0.01 }],
    ['透明度过高', { opacity: 1.01 }],
    ['透明度不是数字', { opacity: '1' }],
    ['显隐不是布尔值', { visible: 1 }],
    ['源图箭头为空值', { sourceVector: null }],
    ['源图箭头类型非法', { sourceVector: { kind: 'bad', from: [0, 0], to: [1, 1] } }],
    ['源图箭头纵深非法', { sourceVector: { kind: 'light', from: [0, 0], to: [1, 1], depthHint: 'bad' } }],
    ['源图箭头终点退化', { sourceVector: { kind: 'light', from: [1, 1], to: [1, 1] } }],
    ['源图箭头坐标不是数字', { sourceVector: { kind: 'gaze', from: [0, 0], to: [1, '2'] } }],
    ['源图箭头超出图像', { sourceVector: { kind: 'direction', from: [0, 0], to: [800, 601] } }],
    ['源图箭头集合不是数组', { sourceVectors: {} }],
    ['源图箭头集合内有越界箭头', { sourceVectors: [sourceVectors[0], { ...sourceVectors[1], to: [801, 90] }] }],
    ['有效的箭头数组不能掩盖无效的旧字段', { sourceVectors, sourceVector: { ...sourceVectors[0], from: [-1, 60] } }],
  ])('拒绝贴片%s', (_label, invalidBinding) => {
    const doc = collage();
    const [layer] = doc.draftElements;
    const draftElements = [{ ...layer, reference: { ...layer.reference, ...invalidBinding } }];
    expect(() => parseDocument(JSON.stringify({ ...doc, draftElements }))).toThrow();
  });

  it('拒绝非有限的裁剪坐标', () => {
    const raw = JSON.stringify(collage()).replace('"cropBbox":[0,0,800,600]', '"cropBbox":[0,0,1e309,600]');
    expect(() => parseDocument(raw)).toThrow();
  });

  it.each(['missing', null, 42])('拒绝无效的挑刺参考图标识 %s', referenceAssetId => {
    const doc = collage();
    const critique = { ...doc.critique, items: [{ ...doc.critique.items[0], referenceAssetId }] };
    expect(() => parseDocument(JSON.stringify({ ...doc, critique }))).toThrow();
  });

  it('拒绝评审贴片关联到另一张整图参考', () => {
    const doc = critiqueCollage();
    doc.critique.items[0].referenceAssetId = 'asset-A';
    expect(() => parseDocument(JSON.stringify(doc))).toThrow('工程档案包含无效的参考图关联');
  });

  it('拒绝评审贴片中越过源图边界的箭头', () => {
    const doc = critiqueCollage();
    doc.critique.items[0].reference!.sourceVectors = [{ kind: 'light', from: [20, 25], to: [800, 601] }];
    expect(() => parseDocument(JSON.stringify(doc))).toThrow('工程档案包含无效的参考图关联');
  });
});

describe('参考拼贴提交内容', () => {
  it.each<AtelierBoardDocument['outputIntent']>(['spatial-discussion', 'moss-layout-json', 'regional-area'])(
    '在 %s 草案中描述取用维度、裁区、落位和源图箭头',
    outputIntent => {
      const markdown = buildSemanticContext({ ...collage(), outputIntent });
      expect(markdown).toContain('[参考 Ref A · 背景]');
      expect(markdown).toContain('[参考 Ref B · 角色]');
      expect(markdown).toContain('[参考 Ref C · 打光 · 画布已隐藏]');
      expect(markdown).toContain('### 多图参考取用清单（对应参考拼版 reference-sheet.png）');
      expect(markdown).toContain('Ref A · 街景.png');
      expect(markdown).toContain('裁剪区：整图');
      expect(markdown).toContain('Ref B · 角色.png');
      expect(markdown).toContain('裁剪区：局部区 · 画面偏左上');
      expect(markdown).toContain('主画布落位：画面偏左上');
      expect(markdown).toContain('Ref C · 暖光.png');
      expect(markdown).toContain('画布已隐藏，仅作光影/风格等非构图参考');
      expect(markdown).toMatch(/源图箭头（主光来向）：.*斜向右下.*冲向镜头/);
      expect(markdown).not.toContain('data:image/');
    },
  );

  it('结构化版式跳过隐藏参考，区域编号仍与标注图对应', () => {
    const doc = collage();
    doc.draftElements.push({ ...doc.draftElements[1], id: 'front', label: '前景', zIndex: 3, reference: undefined });
    expect(compileMossLayout(doc).finalPayload.items.map(item => item.label)).toEqual(['街巷', '骑车人', '前景']);
    expect(compileRegionalLayout(doc).payload?.regions.map(region => [region.index, region.label])).toEqual([
      [1, '街巷'], [2, '骑车人'], [4, '前景'],
    ]);
    const markdown = buildSemanticContext({ ...doc, outputIntent: 'regional-area' });
    expect(markdown).toMatch(/#3 暖色顶光[^\n]*画布已隐藏[^\n]*\n +-[^\n]*\n4\. \*\*#4 前景/);
  });

  it('在挑刺项中指向同一参考素材，并列出草案和评审关联', () => {
    const markdown = buildSemanticContext({ ...collage(), mode: 'critique' });
    expect(markdown).toContain('补暖光 [参考 Ref C]');
    expect(markdown).toContain('挑刺项 #1 补暖光');
    expect(markdown).toContain('图层 #3 暖色顶光');
  });

  it('在短摘要中按编号概括素材维度并提示参考拼版', () => {
    const doc = collage();
    doc.references?.reverse();
    const summary = buildCompactSubmissionSummary(doc);
    expect(summary).toContain('- 参考素材：Ref A(背景), Ref B(角色), Ref C(打光)');
    expect(summary).toMatch(/请调用 get_board_state.*reference-sheet\.png/);
    expect(buildCompactSubmissionSummary(createInitialDocument())).not.toContain('reference-sheet.png');
  });

  it('自定义维度只显示素材编号，并保留用户标签和说明', () => {
    const doc = critiqueCollage();
    const [draft] = doc.draftElements;
    draft.reference = { ...draft.reference!, role: 'none' };
    const draftMarkdown = buildSemanticContext({ ...doc, mode: 'draft' });
    expect(draftMarkdown).toContain('街巷 [参考 Ref A]');
    expect(draftMarkdown).toContain('夜间街巷');
    const critiqueMarkdown = buildSemanticContext(doc);
    expect(critiqueMarkdown).toContain('衣袖细节 [参考 Ref B]');
    expect(critiqueMarkdown).toContain('参考袖口纹理');
    expect(critiqueMarkdown).toMatch(/挑刺项 #1 衣袖细节 \[ADD\] · 裁剪区：局部区.*主画布落位：画面偏左上/);
    for (const markdown of [draftMarkdown, critiqueMarkdown]) expect(markdown).not.toContain('· 无');
    expect(buildCompactSubmissionSummary(doc)).toContain('Ref A(已取用)');
  });

  it('评审参考清单列出隐藏状态、裁剪区、全部源图箭头和旧整图关联', () => {
    const doc = critiqueCollage();
    const [item] = doc.critique.items;
    item.reference = { ...item.reference!, role: 'outfit', visible: false };
    const markdown = buildSemanticContext(doc);
    expect(markdown).toContain('衣袖细节 [参考 Ref B · 服装 · 画布已隐藏]');
    expect(markdown).toMatch(/挑刺项 #1 衣袖细节 \[ADD\] · 服装 \/ 道具 · 裁剪区：局部区.*主画布落位：画布已隐藏/);
    expect(markdown).toMatch(/源图箭头（视线 \/ 朝向）：.*向右.*远离镜头/);
    expect(markdown).toMatch(/源图箭头（物体指向）：.*向上/);
    expect(markdown).toContain('挑刺项 #2 补暖光 · 整图参考');
    expect(buildCompactSubmissionSummary(doc)).toContain('Ref B(角色/服装)');
  });

  it('拼版按两种画布分别编号，且完整贴片不会同时计作整图参考', () => {
    const doc = critiqueCollage();
    const inputs = referenceSheetInputs(doc);
    expect(inputs.clips.map(({ scope, number }) => [scope, number])).toEqual([
      ['draft', 1], ['draft', 2], ['draft', 3], ['critique', 1],
    ]);
    expect(inputs.clips[2].reference.sourceVectors).toEqual([doc.draftElements[2].reference!.sourceVector]);
    expect(inputs.clips[3].reference.sourceVectors).toEqual(sourceVectors);
    expect(inputs.critiqueAssetIds).toEqual(['asset-C']);
  });
});
