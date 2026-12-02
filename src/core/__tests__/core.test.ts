import { describe, expect, it } from 'vitest';
import {
  CANVAS_PRESETS,
  createInitialDocument,
  describeSpatialPosition,
  acceptAllCritiqueSuggestions, acceptCritiqueSuggestion, dismissCritiqueSuggestion, suggestionSeverityLabel,
  type CritiqueState,
} from '../schema';
import {
  centralizedYxyxToXyxy,
  compileMossLayout,
  parseMossJsonToDraft,
  xyxyToCentralizedYxyx,
} from '../moss-compiler';
import { buildSemanticContext } from '../semantic-lens';

it('采纳待审建议时分配正式 ID，保留描述并在清空时省略列表', () => {
  const critique: CritiqueState = { round: 1, globalNote: '', items: [], suggestions: [
    { id: 's1', op: 'move', label: '主角', comment: '', rationale: '腾出留白',
      actualBbox: [0, 0, 8, 8], targetBbox: [10, 0, 18, 8], severity: 'medium' },
    { id: 's2', op: 'fix', label: '背景', comment: '降低对比', actualBbox: [0, 0, 20, 20] },
  ] };
  expect(suggestionSeverityLabel('medium', 'zh')).toBe('中');
  expect(suggestionSeverityLabel('medium', 'en')).toBe('Medium');
  expect(acceptCritiqueSuggestion(critique, 'missing').critique).toBe(critique);
  expect(dismissCritiqueSuggestion(critique, 'missing')).toBe(critique);
  const single = acceptCritiqueSuggestion(critique, 's1');
  expect(single.acceptedItem).toEqual({ id: expect.stringMatching(/^crit_/), op: 'move', label: '主角',
    comment: '腾出留白', actualBbox: [0, 0, 8, 8], targetBbox: [10, 0, 18, 8], status: 'open' });
  expect(dismissCritiqueSuggestion(single.critique, 's2')).not.toHaveProperty('suggestions');
  const all = acceptAllCritiqueSuggestions(critique);
  expect(all.critique).not.toHaveProperty('suggestions');
  expect(all.critique.items).toEqual(all.acceptedItems);
  expect(all.acceptedItems.map(item => item.comment)).toEqual(['腾出留白', '降低对比']);
  expect(new Set(all.acceptedItems.map(item => item.id)).size).toBe(2);
  expect(critique.items).toEqual([]);
});

describe('MOSS JSON 双向编译器（对齐 prompt-atelier/references/json-layout.md）', () => {
  it('官方海报示例 1536x1024 坐标转换应完全精确一致', () => {
    // 来自 json-layout.md 的官方示例
    const titleBbox: [number, number, number, number] = [168, 12, 1368, 132];
    const imageBbox: [number, number, number, number] = [168, 172, 1368, 852];

    expect(xyxyToCentralizedYxyx(titleBbox, 1536, 1024)).toEqual([-500, -600, -380, 600]);
    expect(xyxyToCentralizedYxyx(imageBbox, 1536, 1024)).toEqual([-340, -600, 340, 600]);

    // 反向还原应完全一致
    expect(centralizedYxyxToXyxy([-500, -600, -380, 600], 1536, 1024)).toEqual(titleBbox);
    expect(centralizedYxyxToXyxy([-340, -600, 340, 600], 1536, 1024)).toEqual(imageBbox);
  });

  it('小数边界应按规范向外取整（左、上 floor；右、下 ceil）', () => {
    const res = xyxyToCentralizedYxyx([100.8, 50.9, 200.1, 150.2], 1024, 1024);
    // 向外取整后为 [100, 50, 201, 151]，减去 512 -> y: [-462, -361], x: [-412, -311]
    expect(res).toEqual([-462, -412, -361, -311]);
  });

  it('非 16 倍数画幅或越界框应报 error', () => {
    const doc = createInitialDocument(CANVAS_PRESETS[1]);
    doc.canvas.width = 1500; // 非 16 倍数
    doc.draftElements.push({
      id: 'el_1',
      kind: 'subject',
      label: '越界主体',
      caption: 'a girl',
      bbox: [-10, 0, 500, 500],
      zIndex: 1,
      locked: false,
    });

    const compiled = compileMossLayout(doc);
    expect(compiled.valid).toBe(false);
    expect(compiled.issues.some((i) => i.level === 'error' && i.message.includes('16 倍数'))).toBe(true);
    expect(compiled.issues.some((i) => i.level === 'error' && i.message.includes('超出画布边界'))).toBe(true);
  });

  it('支持反向解析 MOSS 最终单行 JSON 回画板元素', () => {
    const raw =
      '{"bbox_format":"yxyx","bbox_coord_space":"abs_centralized","summary":{"meta":["poster","3:2"],"caption":"Alpine poster"},"items":[{"label":"title","caption":"large serif title","text":"高山湖泊","bbox":[-500,-600,-380,600]},{"label":"image","caption":"lake","bbox":[-340,-600,340,600]}]}';

    const parsed = parseMossJsonToDraft(raw, { width: 1536, height: 1024, gridMultiple: 16 });
    expect(parsed.summaryCaption).toBe('Alpine poster');
    expect(parsed.elements).toHaveLength(2);
    expect(parsed.elements[0].kind).toBe('text');
    expect(parsed.elements[0].text).toBe('高山湖泊');
    expect(parsed.elements[0].bbox).toEqual([168, 12, 1368, 132]);
    expect(parsed.elements[1].bbox).toEqual([168, 172, 1368, 852]);
  });

  it('小数退化框不会被向外取整掩盖，编译与语义稿沿用相同层级顺序', () => {
    const doc = createInitialDocument();
    doc.outputIntent = 'moss-layout-json';
    doc.draftElements = [
      { id: 'fg', kind: 'foreground', label: '前景', caption: 'foreground', bbox: [10.5, 12, 10.5, 90], zIndex: 2, locked: false },
      { id: 'bg', kind: 'region', label: '背景', caption: 'background', bbox: [0, 0, 50, 90], zIndex: 1, locked: true },
    ];
    const compiled = compileMossLayout(doc);
    expect(compiled.issues).toContainEqual(expect.objectContaining({ elementId: 'fg', level: 'error', message: expect.stringContaining('退化框') }));
    expect(compiled.finalPayload.items.map(item => item.label)).toEqual(['背景', '前景']);
    expect(buildSemanticContext(doc)).toContain('#1 背景 [LOCK]');
    expect(buildSemanticContext(doc)).toContain('#2 前景');
  });
});

describe('语义透镜（Semantic Lens）输出验证', () => {
  it('纯画面空间讨论模式应产出方位描述与 LOCK 列表且提醒勿强转 JSON', () => {
    const doc = createInitialDocument(CANVAS_PRESETS[0]); // 1024x1536
    doc.outputIntent = 'spatial-discussion';
    doc.summary.visualFocus = '先看到书页上的手，再看到脸';
    doc.draftElements.push({
      id: 'el_a',
      kind: 'subject',
      label: '坐着读书的女性',
      caption: '左侧三分之一坐姿，侧光',
      bbox: [100, 300, 600, 1300],
      zIndex: 1,
      locked: true,
    });

    const md = buildSemanticContext(doc);
    expect(md).toContain('勿强转 JSON');
    expect(md).toContain('先看到书页上的手');
    expect(md).toContain('[LOCK]');
    expect(md).toContain('坐着读书的女性');
  });

  it('Critique 模式应对 MOVE 标注自动计算像素位移与缩放比例', () => {
    const doc = createInitialDocument(CANVAS_PRESETS[1]);
    doc.mode = 'critique';
    doc.critique.imageName = 'round1.png';
    doc.critique.imageNaturalWidth = 768;
    doc.critique.imageNaturalHeight = 512;
    doc.critique.items.push(
      {
        id: 'done',
        op: 'fix',
        label: '已处理项目',
        comment: '',
        actualBbox: [0, 0, 32, 32],
        status: 'resolved',
      },
      {
        id: 'c1',
        op: 'move',
        label: '咖啡杯',
        comment: '往右移一点并放大',
        actualBbox: [100, 200, 200, 300], // 100 × 100，中心为 (150, 250)
        targetBbox: [200, 220, 400, 420], // 中心移至 (300, 320)，向右 150、向下 70，面积为原来的四倍
        status: 'open',
      },
      {
        id: 'c2',
        op: 'lock',
        label: '人物脸部光线',
        comment: '侧脸光影很棒，保持不变',
        actualBbox: [500, 100, 800, 400],
        status: 'open',
      },
    );

    const md = buildSemanticContext(doc);
    expect(md).toContain('标注坐标参考**：1536 × 1024');
    expect(md).toContain('round1.png（768 × 512）');
    expect(md).toContain('期望目标：画面偏左上（宽约 13% × 高约 20%，面积占 3%）');
    expect(md).not.toContain('已处理项目');
    expect(md).toContain('#1 [MOVE 位移/缩放] 咖啡杯');
    expect(md).toContain('向右移 150px');
    expect(md).toContain('向下移 70px');
    expect(md).toContain('4.00×');
    expect(md).toContain('#2 [LOCK 保持不变] 人物脸部光线');
  });

  it('方位描述函数应准确区分中央与四角', () => {
    expect(describeSpatialPosition([400, 400, 600, 600], 1000, 1000)).toContain('画面中央');
    expect(describeSpatialPosition([0, 0, 200, 200], 1000, 1000)).toContain('画面偏左上');
  });
});

it.each([
  ['zh', 'DEL 移除物体', '彻底移除该物体的描述并自然补全背景', '若模型支持负向提示词'],
  ['en', 'DEL Remove element', 'remove all descriptions of the object and fill in the background naturally', 'If the model supports negative prompts'],
] as const)('在 %s 评审稿中输出 DEL 和对应的行动指引', (locale, label, instruction, condition) => {
  const doc = createInitialDocument(undefined, locale);
  doc.mode = 'critique';
  doc.critique.items = [
    { id: '路灯', op: 'remove', label: '路灯', comment: '', actualBbox: [0, 0, 16, 16], status: 'open' },
  ];
  const markdown = buildSemanticContext(doc);
  for (const text of [label, instruction, condition, 'FIX / MOVE / ADD / DEL']) expect(markdown).toContain(text);
});
