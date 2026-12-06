import { describe, expect, it } from 'vitest';
import {
  CANVAS_PRESETS,
  createInitialDocument,
  describeSpatialPosition,
  buildLayoutSnapshotPreview, extractLayoutSnapshot, hasLayoutChanged, mergeRemotePromptIntoLocalLayout, summarizeLayoutDiff,
  MAX_PREVIEW_BOXES, MAX_PREVIEW_VECTORS,
  acceptAllCritiqueSuggestions, acceptCritiqueSuggestion, dismissCritiqueSuggestion, suggestionSeverityLabel,
  type AtelierBoardDocument, type BoardVector, type CritiqueState, type CritiqueSuggestion, type DraftElement, type LayoutSnapshotPreview,
} from '../schema';
import {
  centralizedYxyxToXyxy,
  compileMossLayout,
  parseMossJsonToDraft,
  xyxyToCentralizedYxyx,
} from '../moss-compiler';
import { buildSemanticContext } from '../semantic-lens';

describe('布局版本比较与提示词合并', () => {
  const doc = createInitialDocument();
  const item = { id: 'item', op: 'fix', label: '主体', comment: '', actualBbox: [1, 2, 8, 10] } as const;
  const image = 'data:image/png;base64,AA==';
  const layoutEdits: Record<string, Partial<AtelierBoardDocument>> = {
    mode: { mode: 'critique' },
    'canvas.width': { canvas: { ...doc.canvas, width: 512 } },
    'canvas.height': { canvas: { ...doc.canvas, height: 512 } },
    'canvas.gridMultiple': { canvas: { ...doc.canvas, gridMultiple: 8 } },
    draftElements: { draftElements: [
      { id: 'el', kind: 'subject', label: '主体', caption: '', bbox: [1, 2, 8, 10], zIndex: 0, locked: false },
    ] },
    vectors: { vectors: [{ id: 'vector', kind: 'direction', label: '', comment: '', from: [1, 2], to: [8, 10] }] },
    sketches: { sketches: [{ id: 'sketch', kind: 'flow', label: '', comment: '', points: [[1, 2], [8, 10]] }] },
    camera: { camera: { lens: 'telephoto' } },
    palette: { palette: { key: 'low-key', swatches: [] } },
    references: { references: [{ id: 'ref', code: 'A', name: '参考', imageDataUrl: image, naturalWidth: 1, naturalHeight: 1 }] },
    summary: { summary: { ...doc.summary, caption: '背景' } },
    outputIntent: { outputIntent: 'regional-area' },
    'critique.imageDataUrl': { critique: { ...doc.critique, imageDataUrl: image } },
    'critique.targetImageDataUrl': { critique: { ...doc.critique, targetImageDataUrl: image } },
    'critique.strategy': { critique: { ...doc.critique, strategy: 'iterative-restore' } },
    'critique.items': { critique: { ...doc.critique, items: [{ ...item, actualBbox: [...item.actualBbox], status: 'open' }] } },
  };

  const sourceContext = { source: 'atelier-ai', positivePrompt: '新提示词', basedOnOlderLayout: false } as const;
  const history = [{ id: 'p1', source: 'atelier-ai', positivePrompt: '新提示词', round: 2, createdAt: '2026-12-01T00:00:00Z' }] as const;
  const promptEdits: Record<string, Partial<AtelierBoardDocument>> = {
    locale: { locale: 'en' },
    promptProfile: { promptProfile: { targetModel: 'flux', promptLanguage: 'zh' } },
    'critique.sourceContext': { critique: { ...doc.critique, sourceContext } },
    'critique.history': { critique: { ...doc.critique, history: [...history] } },
    'critique.suggestions': { critique: { ...doc.critique, suggestions: [{ ...item, actualBbox: [...item.actualBbox] }] } },
    'critique.round': { critique: { ...doc.critique, round: 2 } },
    'critique.globalNote': { critique: { ...doc.critique, globalNote: '改备注' } },
    'critique.imageName': { critique: { ...doc.critique, imageName: '改名.png' } },
    'critique.targetImageName': { critique: { ...doc.critique, targetImageName: '改名.png' } },
    'critique.imageNaturalWidth': { critique: { ...doc.critique, imageNaturalWidth: 32 } },
    'critique.imageNaturalHeight': { critique: { ...doc.critique, imageNaturalHeight: 64 } },
  };

  it.each(Object.entries(layoutEdits))('%s 纳入布局版本', (_field, edit) => {
    expect(hasLayoutChanged(doc, { ...doc, ...edit })).toBe(true);
  });

  it.each(Object.entries(promptEdits))('%s 不影响布局版本', (_field, edit) => {
    expect(hasLayoutChanged(doc, { ...doc, ...edit })).toBe(false);
  });

  it('按深层值比较布局，忽略键顺序并保留数组顺序', () => {
    const [layer] = layoutEdits.draftElements.draftElements!;
    const previous = { ...doc, draftElements: [layer, { ...layer, id: 'second' }] };
    const next = { ...previous, summary: { feeling: '', caption: '', visualFocus: '', meta: [...doc.summary.meta] },
      draftElements: previous.draftElements.map(element => ({ ...element, bbox: [...element.bbox] as typeof element.bbox, rotation: undefined })) };
    expect(hasLayoutChanged(previous, next)).toBe(false);
    expect(hasLayoutChanged(previous, { ...next, draftElements: [...next.draftElements].reverse() })).toBe(true);
    next.draftElements[0].bbox[0]++;
    expect(hasLayoutChanged(previous, next)).toBe(true);
  });

  it('保留本地布局并合并远端提示词、历史、轮次和建议', () => {
    const local = {
      ...doc, ...layoutEdits.mode, ...layoutEdits['canvas.width'], ...layoutEdits.draftElements, ...layoutEdits.vectors,
      ...layoutEdits.sketches, ...layoutEdits.camera, ...layoutEdits.palette, ...layoutEdits.references, ...layoutEdits.summary,
      ...layoutEdits.outputIntent, locale: 'zh', critique: {
        ...doc.critique, ...layoutEdits['critique.items'].critique, imageDataUrl: image, targetImageDataUrl: image,
        strategy: 'iterative-restore', globalNote: '本地备注',
      },
    } satisfies AtelierBoardDocument;
    const remote: AtelierBoardDocument = { ...doc, ...promptEdits.locale, critique: {
      ...doc.critique, ...promptEdits['critique.suggestions'].critique, sourceContext, history: [...history], round: 2,
    } };
    const merged = mergeRemotePromptIntoLocalLayout(local, remote);
    expect(extractLayoutSnapshot(merged)).toEqual(extractLayoutSnapshot(local));
    expect(merged.locale).toBe('zh');
    expect(merged.critique).toEqual({
      ...local.critique, sourceContext: { ...sourceContext, basedOnOlderLayout: true }, history: [...history],
      round: 2, suggestions: remote.critique.suggestions, suggestionsMeta: { basedOnOlderLayout: true },
    });
    expect(remote.critique.sourceContext?.basedOnOlderLayout).toBe(false);
    expect(mergeRemotePromptIntoLocalLayout(merged, doc).critique.sourceContext).toBeUndefined();
  });
});

describe('精简构图对照', () => {
  const layer: DraftElement = {
    id: 'hero', label: 'Hero', kind: 'subject', bbox: [0, 20, 100, 120], rotation: 15, caption: '细节', locked: false, zIndex: 1,
  };
  const vector: BoardVector = { id: 'v', kind: 'gaze', label: '视线', comment: '备注', from: [4, 8], to: [20, 24] };
  const suggestion: CritiqueSuggestion = {
    id: 's', label: '主体', comment: '', op: 'move', actualBbox: [10, 20, 100, 120], targetBbox: [20, 30, 110, 130],
  };

  it('草案只快照可见框和几何箭头，保持图层次序、限制数量并复制坐标', () => {
    const doc = createInitialDocument();
    const imageDataUrl = 'data:image/png;base64,AA==';
    doc.critique.imageDataUrl = imageDataUrl;
    doc.critique.targetImageDataUrl = imageDataUrl;
    doc.references = [{ id: 'ref', code: 'A', name: '参考', imageDataUrl, naturalWidth: 1, naturalHeight: 1 }];
    const visible = Array.from({ length: MAX_PREVIEW_BOXES + 1 }, (_, i) => ({
      ...layer, id: `box-${i}`, zIndex: i + 1, imageDataUrl,
    }));
    doc.draftElements = [...visible.reverse(), {
      ...layer, id: 'hidden', zIndex: 0,
      reference: { assetId: 'ref', role: 'character', cropBbox: [0, 0, 1, 1], opacity: 1, visible: false },
    }];
    doc.vectors = Array.from({ length: MAX_PREVIEW_VECTORS + 1 }, (_, i) => ({ ...vector, id: `vector-${i}`, imageDataUrl }));
    doc.camera = { horizon: { enabled: true, y: 0, rollDeg: 3 } };
    const preview = buildLayoutSnapshotPreview(doc, 0);
    expect(preview).toEqual({
      mode: 'draft', layoutRevision: 0, canvas: { width: doc.canvas.width, height: doc.canvas.height },
      horizonY: 0, boxes: Array.from({ length: MAX_PREVIEW_BOXES }, (_, i) => ({
        id: `box-${i}`, label: layer.label, role: layer.kind, bbox: layer.bbox, rotation: 15,
      })),
      vectors: Array.from({ length: MAX_PREVIEW_VECTORS }, () => ({ kind: vector.kind, from: vector.from, to: vector.to })),
    });
    expect(preview.boxes[0].bbox).not.toBe(layer.bbox);
    expect(preview.vectors?.[0].from).not.toBe(vector.from);
    expect(JSON.stringify(preview)).not.toMatch(/imageDataUrl|data:image/);
  });

  it('评审只快照开放条目的当前框和目标框，忽略建议与已解决条目', () => {
    const doc = createInitialDocument();
    doc.mode = 'critique';
    doc.camera = { horizon: { enabled: false, y: 0.25 } };
    doc.draftElements = [layer];
    doc.critique.suggestions = [suggestion];
    doc.critique.items = [{ ...suggestion, id: 'closed', status: 'resolved' },
      ...Array.from({ length: MAX_PREVIEW_BOXES + 1 }, (_, i) => ({
        ...suggestion, id: `open-${i}`, actualRotation: -15, status: 'open' as const,
      }))];
    const preview = buildLayoutSnapshotPreview(doc);
    expect(preview.boxes).toHaveLength(MAX_PREVIEW_BOXES);
    expect(preview.boxes[0]).toEqual({
      id: 'open-0', label: suggestion.label, role: 'move', bbox: suggestion.actualBbox,
      targetBbox: suggestion.targetBbox, rotation: -15,
    });
    expect(preview.boxes[0].targetBbox).not.toBe(suggestion.targetBbox);
    expect(preview).not.toHaveProperty('horizonY');
  });

  it('按 ID 比较中心、尺寸和构图要素，生成单行双语摘要', () => {
    const hero = { id: 'hero', label: 'Hero\n', role: 'subject' as const, bbox: layer.bbox };
    const smaller = { ...hero, id: 'small', label: 'Small' };
    const old: LayoutSnapshotPreview = {
      mode: 'draft', canvas: { width: 1280, height: 720 },
      boxes: [hero, smaller, { ...hero, id: 'removed' }], horizonY: 0.3,
    };
    const current: LayoutSnapshotPreview = {
      mode: 'critique', canvas: { width: 1024, height: 1024 }, horizonY: 0.4,
      boxes: [{ ...hero, id: 'added' }, { ...smaller, bbox: [2, 20, 102, 120] }, { ...hero, bbox: [170, -20, 290, 80] }],
      vectors: [{ kind: vector.kind, from: vector.from, to: vector.to }],
    };
    expect(summarizeLayoutDiff(old, current, 'zh')).toBe(
      '模式 草案 → 评审；画布 1280×720 → 1024×1024；“Hero” 向右移动 +180px、向上移动 -40px；新增 1 个框；移除 1 个框；缩放 1 个框；箭头有变动；视平线有变动',
    );
    expect(summarizeLayoutDiff(old, current, 'en')).toBe(
      'Mode Draft → Critique · Canvas 1280×720 → 1024×1024 · Moved "Hero" +180px right, -40px up · Added 1 box · Removed 1 box · Resized 1 box · Arrows changed · Horizon changed',
    );
    expect(summarizeLayoutDiff(current, current, 'en')).toBe('Layout unchanged');
  });

  it('只合并相对于基线变化的提示词或建议，附着旧版构图并保留本地布局', () => {
    const base = createInitialDocument();
    base.draftElements = [layer];
    base.critique.sourceContext = { source: 'atelier-ai', positivePrompt: '远端原词' };
    base.critique.suggestions = [{ ...suggestion, id: 'old' }];
    const local: AtelierBoardDocument = {
      ...base, draftElements: [{ ...layer, bbox: [10, 10, 110, 110] }],
      critique: { ...base.critique, suggestions: undefined, sourceContext: { source: 'atelier-ai', positivePrompt: '本地编辑' } },
    };
    const sourceContext = { source: 'atelier-ai' as const, positivePrompt: '远端新词' };
    const prompt = mergeRemotePromptIntoLocalLayout(local, { ...base, critique: { ...base.critique, sourceContext } }, base, 3);
    const preview = buildLayoutSnapshotPreview(base, 3);
    expect(hasLayoutChanged(local, prompt)).toBe(false);
    expect(prompt.critique.sourceContext).toEqual({ ...sourceContext, basedOnOlderLayout: true, basedOnLayoutRevision: 3, basedOnLayout: preview });
    expect(prompt.critique.suggestions).toBeUndefined();

    const suggestions = [suggestion];
    const pushed = mergeRemotePromptIntoLocalLayout(local, { ...base, critique: { ...base.critique, suggestions } }, base, 3);
    expect(hasLayoutChanged(local, pushed)).toBe(false);
    expect(pushed.critique.sourceContext).toBe(local.critique.sourceContext);
    expect(pushed.critique.suggestions).toEqual(suggestions);
    expect(pushed.critique.suggestionsMeta).toEqual({ basedOnOlderLayout: true, basedOnLayoutRevision: 3, basedOnLayout: preview });
    const newer = mergeRemotePromptIntoLocalLayout(local, { ...base, critique: {
      ...base.critique, suggestions, suggestionsMeta: { basedOnLayoutRevision: 2, basedOnLayout: { ...preview, layoutRevision: 2 } },
    } }, base, 3);
    expect(newer.critique.suggestionsMeta).toEqual({
      basedOnOlderLayout: true, basedOnLayoutRevision: 2, basedOnLayout: { ...preview, layoutRevision: 2 },
    });
    const cleared = mergeRemotePromptIntoLocalLayout(pushed, { ...base, critique: { ...base.critique, suggestions: undefined } }, base, 3);
    expect(cleared.critique.suggestions).toBeUndefined();
    expect(cleared.critique.suggestionsMeta).toBeUndefined();

    const resized = { ...local, canvas: { ...base.canvas, width: base.canvas.width / 2, height: base.canvas.height / 2 } };
    const mergeResized = mergeRemotePromptIntoLocalLayout(resized, { ...base, critique: { ...base.critique, suggestions } }, base, 3);
    expect(mergeResized.canvas).toEqual(resized.canvas);
    expect(mergeResized.critique.suggestions?.[0]).toMatchObject({ actualBbox: [5, 10, 50, 60], targetBbox: [10, 15, 55, 65] });
    expect(mergeResized.critique.suggestionsMeta?.basedOnLayout).toEqual(preview);
  });
});

it('采纳待审建议时分配正式 ID，保留描述并在清空时省略列表', () => {
  const critique: CritiqueState = { round: 1, globalNote: '', items: [], suggestionsMeta: { basedOnOlderLayout: true }, suggestions: [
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
  expect(single.critique.suggestionsMeta).toBe(critique.suggestionsMeta);
  const dismissed = dismissCritiqueSuggestion(single.critique, 's2');
  expect(dismissed).not.toHaveProperty('suggestions');
  expect(dismissed.suggestionsMeta).toBeUndefined();
  expect(acceptCritiqueSuggestion(single.critique, 's2').critique.suggestionsMeta).toBeUndefined();
  const all = acceptAllCritiqueSuggestions(critique);
  expect(all.critique).not.toHaveProperty('suggestions');
  expect(all.critique.suggestionsMeta).toBeUndefined();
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
