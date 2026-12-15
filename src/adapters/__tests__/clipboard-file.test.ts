import { describe, expect, it } from 'vitest';
import { createInitialDocument, MAX_PREVIEW_BOXES, MAX_PREVIEW_VECTORS, type BoardVector, type LayoutSnapshotPreview } from '../../core/schema';
import { parseDocument } from '../clipboard-file';

describe('工程档案的通用区域与生成参数', () => {
  const doc = createInitialDocument();
  doc.outputIntent = 'regional-area';
  doc.critique.sourceContext = { source: 'comfyui-png', positivePrompt: '山野晨雾', guidance: 3.5 };

  it('保留通用区域输出意图与有限 Guidance', () => {
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it('往返保留区域导出的百分比模式和关闭矢量选项', () => {
    const document = { ...doc, regionalOptions: { areaMode: 'percentage', includeVectors: false } };
    expect(parseDocument(JSON.stringify(document))).toEqual(document);
  });

  it.each([null, [], { areaMode: 'ratio' }, { includeVectors: 'false' }])('拒绝无效的区域导出选项 %j', regionalOptions => {
    expect(() => parseDocument(JSON.stringify({ ...doc, regionalOptions }))).toThrow();
  });

  it('拒绝非有限的 Guidance', () => {
    const raw = JSON.stringify(doc).replace('"guidance":3.5', '"guidance":1e309');
    expect(() => parseDocument(raw)).toThrow('原图基底上下文格式无效');
  });
});

describe('工程档案的构图对照元数据', () => {
  const preview: LayoutSnapshotPreview = {
    mode: 'critique', layoutRevision: 0, canvas: { width: 128, height: 64 },
    boxes: [{ id: 'box', label: '主体', role: 'move', bbox: [-10, 0, 30, 40], rotation: 15, targetBbox: [20, 10, 60, 50] }],
    vectors: [{ kind: 'gaze', from: [0, 1], to: [10, 11] }], horizonY: 1,
  };
  const meta = { basedOnOlderLayout: true, basedOnLayoutRevision: 0, basedOnLayout: preview };
  const doc = createInitialDocument();
  doc.critique.sourceContext = { source: 'atelier-ai', positivePrompt: '主体', ...meta };
  doc.critique.suggestions = [{ id: 'sug', op: 'fix', label: '边缘', comment: '', actualBbox: [0, 0, 16, 16] }];
  doc.critique.suggestionsMeta = meta;

  it('往返保留两处对照，剥离各层额外字段与历史对照', () => {
    const imageDataUrl = 'data:image/png;base64,AA==';
    const injected = {
      ...preview, imageDataUrl, canvas: { ...preview.canvas, imageDataUrl },
      boxes: preview.boxes.map(box => ({ ...box, imageDataUrl, comment: '额外字段' })),
      vectors: preview.vectors?.map(vector => ({ ...vector, imageDataUrl, fromAnchor: { elementId: 'box' } })),
    };
    const historyEntry = { id: 'h', round: 1, createdAt: '2026-12-01', source: 'atelier-ai', positivePrompt: '主体' };
    const parsed = parseDocument(JSON.stringify({ ...doc, critique: {
      ...doc.critique,
      sourceContext: { ...doc.critique.sourceContext, basedOnLayout: injected, imageDataUrl },
      suggestionsMeta: { ...meta, basedOnLayout: injected, imageDataUrl },
      history: [{ ...historyEntry, ...meta, basedOnLayout: injected }],
    } }));
    expect(parsed.critique).toEqual({ ...doc.critique, history: [historyEntry] });
    expect(JSON.stringify(parsed.critique)).not.toContain('imageDataUrl');
  });

  it('保留独立的合法可选建议元数据', () => {
    const parsed = parseDocument(JSON.stringify({ ...doc, critique: { ...doc.critique, suggestions: undefined } }));
    expect(parsed.critique.suggestionsMeta).toEqual(meta);
  });

  it.each([
    { mode: 'other' }, { layoutRevision: -1 }, { layoutRevision: 1.5 }, { layoutRevision: Number.MAX_SAFE_INTEGER + 1 },
    { canvas: { width: 8193, height: 64 } }, { horizonY: 1.1 },
    { boxes: Array(MAX_PREVIEW_BOXES + 1).fill(preview.boxes[0]) },
    { vectors: Array(MAX_PREVIEW_VECTORS + 1).fill(preview.vectors?.[0]) },
    ...[
      { id: ' ' }, { id: 'a'.repeat(129) }, { label: 'a'.repeat(501) }, { role: 'constructor' },
      { rotation: 181 }, { bbox: [-1e308, 0, 1e308, 100] }, { targetBbox: [1e308, 0, 1.2e308, 100] },
    ].map(box => ({ boxes: [{ ...preview.boxes[0], ...box }] })),
    { vectors: [{ kind: 'unsupported', from: [0, 1], to: [2, 3] }] },
    { vectors: [{ kind: 'gaze', from: [0], to: [2, 3] }] },
  ])('拒绝非法旧构图字段 %j', patch => {
    const raw = JSON.stringify({ ...doc, critique: { ...doc.critique, suggestionsMeta: { ...meta, basedOnLayout: { ...preview, ...patch } } } });
    expect(() => parseDocument(raw)).toThrow();
  });

  it('拒绝溢出箭头坐标和非法元数据对象', () => {
    const raw = JSON.stringify(doc).replace('"to":[10,11]', '"to":[1e309,11]');
    expect(() => parseDocument(raw)).toThrow();
    for (const patch of [null, [], { basedOnOlderLayout: 'true' }, { basedOnLayoutRevision: -1 }]) {
      expect(() => parseDocument(JSON.stringify({ ...doc, critique: { ...doc.critique, suggestionsMeta: patch } }))).toThrow();
    }
    const sourceContext = { ...doc.critique.sourceContext, basedOnLayoutRevision: Number.MAX_SAFE_INTEGER + 1 };
    expect(() => parseDocument(JSON.stringify({ ...doc, critique: { ...doc.critique, sourceContext } }))).toThrow();
  });
});

describe('工程档案的极端框坐标', () => {
  it.each([
    { bbox: [-1e308, 0, 1e308, 100] },
    { bbox: [1e308, 0, 1.2e308, 100] },
    { bbox: [-1.5e308, -8.75e307, 0, 8.75e307], rotation: 45 },
  ])('拒绝派生值溢出的草案框、现状框和目标框 %j', ({ bbox, rotation }) => {
    const doc = createInitialDocument();
    const box = bbox as [number, number, number, number];
    const item = { id: 'item', op: 'move', label: '移动', comment: '', status: 'open', actualBbox: [0, 0, 100, 100] } as const;
    doc.draftElements = [{ id: 'draft', kind: 'subject', label: '主体', caption: '', bbox: box, rotation, zIndex: 0, locked: false }];
    expect(() => parseDocument(JSON.stringify(doc))).toThrow();
    doc.draftElements = [];
    doc.critique.items = [{ ...item, actualBbox: box, actualRotation: rotation }];
    expect(() => parseDocument(JSON.stringify(doc))).toThrow();
    doc.critique.items = [{ ...item, actualBbox: [...item.actualBbox], targetBbox: box, targetRotation: rotation }];
    expect(() => parseDocument(JSON.stringify(doc))).toThrow();
  });

  it('保留有限的旋转出血框', () => {
    const doc = createInitialDocument();
    const box = { id: 'draft', kind: 'subject', label: '主体', caption: '', bbox: [-20, -10, 80, 120], rotation: 45, zIndex: 0, locked: false } as const;
    doc.draftElements = [{ ...box, bbox: [...box.bbox] }];
    expect(parseDocument(JSON.stringify(doc)).draftElements).toEqual(doc.draftElements);
  });
});

const vector: BoardVector = {
  id: 'vector-1', kind: 'light', label: '侧光', comment: '', from: [0, 12], to: [232.5, 94],
};

describe('工程档案的矢量箭头', () => {
  it('给省略箭头字段的旧存档补空数组', () => {
    const doc = createInitialDocument();
    delete doc.vectors;
    expect(parseDocument(JSON.stringify(doc))).toEqual({ ...doc, vectors: [] });
  });

  it('保留合法箭头及其可选纵深倾向', () => {
    const doc = createInitialDocument();
    doc.vectors = [vector, { ...vector, id: 'vector-2', kind: 'gaze', depthHint: 'away-from-camera' }];
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it.each<[string, unknown]>([
    ['非数组', vector],
    ['空值字段', null],
    ['空值条目', [null]],
    ['重复标识', [vector, { ...vector, kind: 'gaze' }]],
    ['空白标识', [{ ...vector, id: ' \t' }]],
    ['零长矢量', [{ ...vector, to: vector.from }]],
    ['非法标识', [{ ...vector, id: 1 }]],
    ['非法类型', [{ ...vector, kind: 'constructor' }]],
    ['非法标签', [{ ...vector, label: 1 }]],
    ['非法备注', [{ ...vector, comment: null }]],
    ['非法纵深倾向', [{ ...vector, depthHint: 'up' }]],
    ['多余坐标', [{ ...vector, from: [1, 2, 3] }]],
    ['不足坐标', [{ ...vector, to: [1] }]],
    ['字符串坐标', [{ ...vector, to: [1, '2'] }]],
  ])('拒绝%s', (_label, vectors) => {
    expect(() => parseDocument(JSON.stringify({ ...createInitialDocument(), vectors }))).toThrow();
  });

  it.each(['draftElements', 'critique.items'])('拒绝与 %s 的画框重复的箭头标识', collection => {
    const doc = createInitialDocument();
    doc.vectors = [vector];
    if (collection === 'draftElements') {
      doc.draftElements = [{
        id: vector.id, kind: 'subject', label: '', caption: '', bbox: [0, 0, 16, 16], zIndex: 1, locked: false,
      }];
    } else {
      doc.critique.items = [{
        id: vector.id, op: 'fix', label: '', comment: '', actualBbox: [0, 0, 16, 16], status: 'open',
      }];
    }
    expect(() => parseDocument(JSON.stringify(doc))).toThrow('重复的矢量箭头');
  });

  it('拒绝 JSON 可解析的溢出坐标', () => {
    const raw = JSON.stringify({ ...createInitialDocument(), vectors: [vector] }).replace('232.5', '1e309');
    expect(() => parseDocument(raw)).toThrow();
  });
});

describe('工程档案输入边界', () => {
  it.each([8193, 0, 100.5])('拒绝不合法的画幅宽度 %s', width => {
    const document = createInitialDocument();
    document.canvas.width = width;
    expect(() => parseDocument(JSON.stringify(document))).toThrow('画幅宽高');
  });

  it('允许最大合法画幅与仍可编辑的越界框', () => {
    const document = createInitialDocument();
    Object.assign(document.canvas, { width: 8192, height: 8192 });
    document.draftElements = [{
      id: '外框', kind: 'subject', label: '', caption: '', bbox: [-20, -30, 10, 10], zIndex: 0, locked: false,
    }];
    expect(parseDocument(JSON.stringify(document))).toEqual(document);
  });

  it.each(['bbox', 'actualBbox', 'targetBbox'] as const)('拒绝退化或倒置的 %s', field => {
    const document = createInitialDocument();
    document.draftElements = [{
      id: '草案框', kind: 'subject', label: '', caption: '', bbox: [0, 0, 8, 8], zIndex: 0, locked: false,
    }];
    document.critique.items = [{
      id: '评审框', op: 'move', label: '', comment: '', actualBbox: [0, 0, 8, 8], targetBbox: [1, 1, 9, 9], status: 'open',
    }];
    for (const invalid of [[2, 0, 1, 8], [0, 4, 8, 4]] as const) {
      if (field === 'bbox') document.draftElements[0][field] = [...invalid];
      else document.critique.items[0][field] = [...invalid];
      expect(() => parseDocument(JSON.stringify(document))).toThrow('画框');
    }
  });

  it.each(['data:image/png;base64,AA==', 'data:image/gif;base64,A', 'data:image/jpeg;base64,%%%25',
    'data:image/webp;base64, ', 'data:image/svg+xml,%ZZ', 'data:image/unknown;base64,AA=='])('拒绝非法图片 %s', imageDataUrl => {
    const document = createInitialDocument();
    document.critique.imageDataUrl = imageDataUrl;
    expect(() => parseDocument(JSON.stringify(document))).toThrow();
    delete document.critique.imageDataUrl;
    document.references = [{ id: '图', code: 'A', name: '图', naturalWidth: 1, naturalHeight: 1, imageDataUrl }];
    expect(() => parseDocument(JSON.stringify(document))).toThrow('参考素材');
  });

  it.each(['bmp', 'avif'])('兼容历史 %s 底图与参考素材并保留目标图的 PNG 限制', format => {
    const document = createInitialDocument();
    const imageDataUrl = `data:image/${format};base64,AA==`;
    document.critique.imageDataUrl = imageDataUrl;
    document.references = [{ id: '图', code: 'A', name: '图', naturalWidth: 1, naturalHeight: 1, imageDataUrl }];
    expect(parseDocument(JSON.stringify(document))).toEqual(document);
    document.critique.targetImageDataUrl = imageDataUrl;
    expect(() => parseDocument(JSON.stringify(document))).toThrow();
  });

  it('兼容 URL 编码的 SVG 并拒绝目标 PNG 的错误签名', () => {
    const document = createInitialDocument();
    document.critique.imageDataUrl = 'data:image/svg+xml,%3Csvg%2F%3E';
    expect(parseDocument(JSON.stringify(document))).toEqual(document);
    document.critique.targetImageDataUrl = 'data:image/png;base64,AA==';
    expect(() => parseDocument(JSON.stringify(document))).toThrow();
  });
});

describe('工程档案的画框旋转', () => {
  const doc = createInitialDocument();
  doc.draftElements = [{
    id: '草案框', kind: 'subject', label: '', caption: '', bbox: [-20, 0, 40, 80], zIndex: 0, locked: false, rotation: 25,
  }];
  doc.critique.items = [{
    id: '评审框', op: 'move', label: '', comment: '', actualBbox: [0, 0, 16, 16], targetBbox: [8, 8, 24, 24],
    status: 'open', actualRotation: -180, targetRotation: 180,
  }];

  it('往返保留草案、评审实际框和评审目标框的旋转角度', () => {
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it.each(['rotation', 'actualRotation', 'targetRotation'] as const)('拒绝非法旋转字段 %s', field => {
    for (const angle of [-181, 181, NaN, '15']) {
      const invalid = structuredClone(doc);
      Object.assign(field === 'rotation' ? invalid.draftElements[0] : invalid.critique.items[0], { [field]: angle });
      const raw = JSON.stringify(invalid);
      expect(() => parseDocument(raw)).toThrow('旋转角度');
      expect(() => parseDocument(raw, 'en')).toThrow('rotation');
    }
    const overflow = JSON.stringify(doc).replace(new RegExp('"' + field + '":-?[0-9]+'), '"' + field + '":1e309');
    expect(() => parseDocument(overflow)).toThrow('旋转角度');
  });
});

describe('工程档案的语言', () => {
  it.each(['zh', 'en'] as const)('保留 %s 语言', locale => {
    const doc = createInitialDocument(undefined, locale);
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it.each([null, 'en--US', 'fr!', 1])('拒绝非法语言 %s', locale => {
    const raw = JSON.stringify({ ...createInitialDocument(), locale });
    expect(() => parseDocument(raw)).toThrow('工程语言必须为 zh 或 en');
    expect(() => parseDocument(raw, 'en')).toThrow('Project locale must be zh or en');
  });
});

describe('工程档案 v0.1 的可选提示词字段', () => {
  const entry = {
    id: '稿件', round: 1, createdAt: '2026-12-01T00:00:00.000Z',
    source: 'novelai-png', positivePrompt: '晨雾', loras: [{ name: '浅雾', strengthClip: 0 }],
    width: 512, height: 768, imageName: '森林.png', note: '初稿',
  };
  const doc = createInitialDocument();
  const profile = { targetModel: 'custom', customModel: '模型甲', promptLanguage: 'zh' };
  const layer = { id: '晨雾', kind: 'region', label: '', caption: '', bbox: [0, 0, 16, 16], zIndex: 0, locked: false, strength: 1.35 };
  const item = { id: '路灯', op: 'remove', label: '', comment: '', actualBbox: [0, 0, 16, 16], status: 'open' };
  const project = {
    ...doc, promptProfile: profile, draftElements: [layer],
    critique: {
      ...doc.critique, items: [item], history: [entry],
      sourceContext: { source: 'image-exif', positivePrompt: '森林' },
    },
  };

  it('旧文档可原样往返', () => {
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it('保留删除项、模型预设、历史、新来源及区域权重', () => {
    expect(parseDocument(JSON.stringify(project))).toEqual(project);
  });

  it('仅保留基底、历史和 LoRA 的白名单字段', () => {
    const unknown = { targetImageDataUrl: '图片数据', nested: { payload: '未知数据' } };
    const sourceContext = { ...project.critique.sourceContext, hasMossLayout: true, loras: entry.loras };
    const dirtyLoras = entry.loras.map(lora => ({ ...lora, ...unknown }));
    const dirty = { ...project, critique: { ...project.critique,
      sourceContext: { ...sourceContext, ...unknown, loras: dirtyLoras },
      history: [{ ...entry, ...unknown, hasMossLayout: true, loras: dirtyLoras }],
    } };
    expect(parseDocument(JSON.stringify(dirty)).critique).toEqual({ ...project.critique, sourceContext });
  });

  it.each([true, false])('保留基底的陈旧标记 %s 并从历史中剥离', basedOnOlderLayout => {
    const sourceContext = { ...project.critique.sourceContext, basedOnOlderLayout };
    const parsed = parseDocument(JSON.stringify({ ...project, critique: {
      ...project.critique, sourceContext, history: [{ ...entry, basedOnOlderLayout }],
    } }));
    expect(parsed.critique.sourceContext).toEqual(sourceContext);
    expect(parsed.critique.history).toEqual([entry]);
    expect(parseDocument(JSON.stringify(parsed))).toEqual(parsed);
  });

  it.each(['true', 1, null])('拒绝非布尔基底陈旧标记 %s', basedOnOlderLayout => {
    expect(() => parseDocument(JSON.stringify({ ...project, critique: {
      ...project.critique, sourceContext: { ...project.critique.sourceContext, basedOnOlderLayout },
    } }))).toThrow();
  });

  function parseHistory(history: unknown[]) {
    return parseDocument(JSON.stringify({ ...project, critique: { ...project.critique, history } })).critique.history;
  }

  it('拒绝空白 ID、空白创建时间及重复 ID', () => {
    expect(() => parseHistory([{ ...entry, id: '  ' }])).toThrow();
    expect(() => parseHistory([{ ...entry, createdAt: '' }])).toThrow();
    expect(() => parseHistory([entry, { ...entry, note: '下一稿' }])).toThrow();
  });

  it('限制单条历史的提示词、LoRA 数量和累计提示词长度', () => {
    const positivePrompt = '字'.repeat(250_000);
    const negativePrompt = '字'.repeat(250_000);
    const history = Array.from({ length: 4 }, (_, index) => ({ ...entry, id: String(index), positivePrompt, negativePrompt }));
    expect(parseHistory(history)).toEqual(history);
    expect(() => parseHistory([...history, entry])).toThrow();
    expect(() => parseHistory([{ ...entry, positivePrompt: '字'.repeat(256_001) }])).toThrow();
    expect(() => parseHistory([{ ...entry, negativePrompt: '字'.repeat(256_001) }])).toThrow();
    expect(parseHistory([{ ...entry, loras: Array(64).fill(entry.loras[0]) }])?.[0].loras).toHaveLength(64);
    expect(() => parseHistory([{ ...entry, loras: Array(65).fill(entry.loras[0]) }])).toThrow();
  });

  it.each([
    { targetModel: 'unknown' }, { promptLanguage: 'jp' }, { customModel: 1 }, { customModel: '模'.repeat(121) },
  ])('拒绝非法模型预设 %j', patch => {
    expect(() => parseDocument(JSON.stringify({ ...project, promptProfile: { ...profile, ...patch } }))).toThrow();
  });

  it.each([0, 2.5, '1.2', null])('拒绝非法区域权重 %j', strength => {
    expect(() => parseDocument(JSON.stringify({ ...project, draftElements: [{ ...layer, strength }] }))).toThrow();
  });

  it.each([
    { imageDataUrl: null }, { source: 'png' }, { round: 0 }, { round: 1.5 }, { id: 1 }, { createdAt: 0 },
    { positivePrompt: null }, { seed: '0' }, { negativePrompt: 0 }, { note: 5 }, { imageName: false },
    { loras: [{ name: '晨雾', strengthModel: '0' }] },
  ])('拒绝非法历史条目 %j', patch => {
    expect(() => parseDocument(JSON.stringify({ ...project, critique: { ...project.critique, history: [{ ...entry, ...patch }] } }))).toThrow();
  });

  it('兼容最多 50 条历史并拒绝超过上限的历史', () => {
    const history = Array.from({ length: 50 }, (_, index) => ({ ...entry, id: String(index) }));
    expect(parseDocument(JSON.stringify({ ...project, critique: { ...project.critique, history } })).critique.history).toEqual(history);
    expect(() => parseDocument(JSON.stringify({ ...project, critique: { ...project.critique, history: [...history, entry] } }))).toThrow();
  });
});

describe('工程档案的构图视觉语言', () => {
  const doc = createInitialDocument();
  const source = { kind: 'gaze', from: [0, 0], to: [10, 10] };
  const reference = {
    assetId: '素材', role: 'pose', cropBbox: [0, 0, 10, 10], opacity: 1, visible: true, flipX: true, flipY: false,
    sourceVector: source, sourceVectors: [source],
  };
  const layer = {
    id: '人物', kind: 'subject', label: '', caption: '', bbox: [0, 0, 16, 16], zIndex: 0, locked: false,
    facingYaw: -180, reference,
  };
  const item = {
    id: '评审', op: 'fix', label: '', comment: '', actualBbox: [0, 0, 16, 16], status: 'open',
    targetFacingYaw: 45.24, reference: { ...reference, flipX: false, flipY: true },
  };
  const horizon = { enabled: true, y: 0, rollDeg: -45, vanishingPointX: 1 };
  const camera = { shotSize: 'full', angle: 'low-angle', lens: 'telephoto', dof: 'shallow', focusElementId: layer.id, horizon };
  const fromAnchor = { elementId: layer.id, relX: 0, relY: 1 };
  const toAnchor = { elementId: item.id, relX: 0.5, relY: 0 };
  const light = { ...vector, fromAnchor, toAnchor, lightTemp: 'neon', lightQuality: 'rim', lightColor: '#aBcDeF' };
  const stroke = { id: '动线', kind: 'flow', label: '回转', comment: '', color: '#123ABC', points: [[0, 0], [doc.canvas.width, doc.canvas.height]] };
  const project = {
    ...doc,
    draftElements: [layer],
    critique: { ...doc.critique, items: [item] },
    camera, vectors: [light], sketches: [stroke],
    promptProfile: { targetModel: 'custom', customModel: '模型甲', promptLanguage: 'zh' },
    references: [{
      id: '素材', code: 'A', name: '源图', naturalWidth: 10, naturalHeight: 10, imageDataUrl: 'data:image/svg+xml,%3Csvg%2F%3E',
    }],
  };
  const expected = {
    ...project,
    draftElements: [{ ...layer, facingYaw: 180 }],
    critique: { ...project.critique, items: [{ ...item, targetFacingYaw: 45.2 }] },
  };

  it('保留合法摄影、朝向、镜像、锚点、主光和草图，归一化朝向角', () => {
    expect(parseDocument(JSON.stringify(project))).toEqual(expected);
  });

  it('剥离新增与受影响结构里的未知字段', () => {
    const unknown = { extra: { data: true } };
    const dirtyReference = {
      ...reference, ...unknown, sourceVector: { ...source, ...unknown }, sourceVectors: [{ ...source, ...unknown }],
    };
    const dirty = {
      ...project,
      ...unknown,
      canvas: { ...project.canvas, ...unknown },
      summary: { ...project.summary, ...unknown },
      references: project.references.map(asset => ({ ...asset, ...unknown })),
      promptProfile: { ...project.promptProfile, ...unknown },
      camera: { ...camera, ...unknown, horizon: { ...horizon, ...unknown } },
      draftElements: [{ ...layer, ...unknown, reference: dirtyReference }],
      critique: { ...project.critique, ...unknown, items: [{ ...item, ...unknown, reference: { ...dirtyReference, flipX: false, flipY: true } }] },
      vectors: [{ ...light, ...unknown, fromAnchor: { ...fromAnchor, ...unknown }, toAnchor: { ...toAnchor, ...unknown } }],
      sketches: [{ ...stroke, ...unknown }],
    };
    expect(parseDocument(JSON.stringify(dirty))).toEqual(expected);
  });

  it.each([
    { shotSize: 'unknown' }, { angle: 'constructor' }, { lens: null }, { dof: false },
    { focusElementId: '' }, { focusElementId: '缺失' }, { focusElementId: item.id },
    { horizon: null }, { horizon: { ...horizon, enabled: 1 } }, { horizon: { ...horizon, y: -0.01 } },
    { horizon: { ...horizon, rollDeg: 45.1 } }, { horizon: { ...horizon, vanishingPointX: 1.01 } },
  ])('拒绝非法摄影设置 %j', patch => {
    expect(() => parseDocument(JSON.stringify({ ...project, camera: { ...camera, ...patch } }))).toThrow();
  });

  it.each([
    { fromAnchor: null }, { fromAnchor: { ...fromAnchor, elementId: '缺失' } },
    { fromAnchor: { ...fromAnchor, elementId: ' ' } }, { fromAnchor: { ...fromAnchor, relX: -0.01 } },
    { toAnchor: { ...toAnchor, relY: 1.01 } }, { lightTemp: 'hot' },
    { lightQuality: 'diffuse' }, { lightColor: '#abcd' }, { lightColor: '#abcdef\n' },
  ])('拒绝非法锚点和主光设置 %j', patch => {
    expect(() => parseDocument(JSON.stringify({ ...project, vectors: [{ ...light, ...patch }] }))).toThrow();
  });

  it('拒绝 Draft 与 Critique 共用 ID，即使没有矢量或摄影引用', () => {
    const critique = { ...project.critique, items: [{ ...item, id: layer.id }] };
    const clean = { ...project, critique, vectors: [], camera: undefined };
    expect(() => parseDocument(JSON.stringify(clean))).toThrow();
    for (const id of ['', ' \t']) {
      expect(() => parseDocument(JSON.stringify({ ...clean, critique: project.critique, draftElements: [{ ...layer, id }] }))).toThrow();
      expect(() => parseDocument(JSON.stringify({ ...clean, critique: { ...critique, items: [{ ...item, id }] } }))).toThrow();
    }
  });

  it.each([null, -181, 181, '45'])('拒绝非法朝向 %j', yaw => {
    expect(() => parseDocument(JSON.stringify({ ...project, draftElements: [{ ...layer, facingYaw: yaw }] }))).toThrow();
    const critique = { ...project.critique, items: [{ ...item, targetFacingYaw: yaw }] };
    expect(() => parseDocument(JSON.stringify({ ...project, critique }))).toThrow();
  });

  it('拒绝非布尔镜像以及非有限朝向和坐标', () => {
    expect(() => parseDocument(JSON.stringify({ ...project, draftElements: [{ ...layer, reference: { ...reference, flipX: 0 } }] }))).toThrow();
    const critique = { ...project.critique, items: [{ ...item, reference: { ...reference, flipY: 'true' } }] };
    expect(() => parseDocument(JSON.stringify({ ...project, critique }))).toThrow();
    const raw = JSON.stringify(project);
    expect(() => parseDocument(raw.replace('"facingYaw":-180', '"facingYaw":1e309'))).toThrow();
    expect(() => parseDocument(raw.replace('"points":[[0,0]', '"points":[[1e309,0]'))).toThrow();
  });

  it.each([
    { id: ' ' }, { id: layer.id }, { id: item.id }, { id: light.id }, { kind: 'arrow' }, { color: 'red' },
    { label: '字'.repeat(501) }, { comment: '字'.repeat(2001) }, { points: [] }, { points: [[1, 1]] },
    { points: [[1, 1], [1, 1], [1, 1]] },
    { points: [[1, 2, 3], [4, 5]] }, { points: [[-1, 0], [1, 1]] },
    { points: [[0, 0], [doc.canvas.width + 1, 0]] }, { points: [[0, 0], [0, doc.canvas.height + 1]] },
    { points: Array.from({ length: 65 }, (_, x) => [x, 0]) },
  ])('拒绝非法草图条目 %#', patch => {
    expect(() => parseDocument(JSON.stringify({ ...project, sketches: [{ ...stroke, ...patch }] }))).toThrow();
  });

  it('接受草图数量与点数的上限，拒绝超限、重复 ID 与非数组', () => {
    const points = Array.from({ length: 64 }, (_, x) => [x, 0]);
    const sketches = Array.from({ length: 30 }, (_, id) => ({ ...stroke, id: String(id), points }));
    expect(parseDocument(JSON.stringify({ ...project, sketches })).sketches).toEqual(sketches);
    for (const invalid of [[...sketches, stroke], [stroke, stroke], null, stroke]) {
      expect(() => parseDocument(JSON.stringify({ ...project, sketches: invalid }))).toThrow();
    }
  });
});

describe('工程档案的色调盘与待审建议', () => {
  const doc = createInitialDocument();
  const suggestion = { id: 'sug-1', op: 'fix', label: '人物', comment: '', actualBbox: [1, 2, 30, 40], severity: 'high' };
  const swatch = { hex: '#1e3a5f', role: 'dominant', weight: 60, name: '靛蓝' };
  const parse = (suggestions: unknown, palette?: unknown, fields = {}) => parseDocument(JSON.stringify({
    ...doc, palette, critique: { ...doc.critique, suggestions }, ...fields,
  }));

  it('规范化色值并剥离未知字段', () => {
    const parsed = parse([{ ...suggestion, status: 'open' }], {
      key: 'low-key', saturation: 'muted', extra: true, swatches: [{ ...swatch, extra: true }],
    });
    expect(parsed.palette).toEqual({ key: 'low-key', saturation: 'muted', swatches: [{ ...swatch, hex: '#1E3A5F' }] });
    expect(parsed.critique.suggestions).toEqual([suggestion]);
    expect(parsed.critique.items).toEqual([]);
  });

  it('严格校验建议 ID、标题与画布边界，并忽略非移动目标字段', () => {
    for (const patch of [
      { id: '' }, { id: 'a'.repeat(129) }, { label: '  ' }, { label: '字'.repeat(501) },
      { actualBbox: [-1, 0, 10, 10] }, { op: 'move' }, { op: 'move', targetBbox: [0, 0, 20000, 20] },
    ]) expect(() => parse([{ ...suggestion, ...patch }])).toThrow();
    expect(parse([{ ...suggestion, targetBbox: [0, 0, 20000, 20], targetRotation: 90 }]).critique.suggestions)
      .toEqual([suggestion]);
  });

  it('拒绝全局 ID 冲突', () => {
    const { id, actualBbox: bbox } = suggestion;
    const layer = { id, bbox, kind: 'subject', label: '', caption: '', zIndex: 0, locked: false };
    const stroke = { id, kind: 'flow', label: '', comment: '', points: [[0, 0], [2, 2]] };
    expect(() => parse([suggestion, suggestion])).toThrow();
    expect(() => parse([suggestion], undefined, { draftElements: [layer] })).toThrow();
    expect(() => parse([suggestion], undefined, { vectors: [{ ...vector, id }] })).toThrow();
    const sketches = parse(undefined, undefined, { sketches: [stroke] }).sketches;
    expect(() => parse([suggestion], undefined, { sketches })).toThrow();
    expect(() => parse(undefined, undefined, {
      critique: { ...doc.critique, suggestions: [suggestion], items: [{ ...suggestion, status: 'open' }] },
    })).toThrow();
  });

  it('拒绝非法色值、权重、退化框和超限数组', () => {
    for (const palette of [
      { swatches: [{ ...swatch, hex: '#ABC' }] }, { swatches: [{ ...swatch, weight: 0 }] },
      { swatches: Array(6).fill(swatch) },
    ]) expect(() => parse(undefined, palette)).toThrow();
    for (const suggestions of [
      [{ ...suggestion, actualBbox: [1, 2, 1, 40] }], [{ ...suggestion, op: 'move', targetBbox: [2, 1, 1, 40] }],
      [{ ...suggestion, severity: 'urgent' }], [{ ...suggestion, rationale: '字'.repeat(2001) }],
      Array.from({ length: 21 }, (_, i) => ({ ...suggestion, id: 'sug-' + i })),
    ]) expect(() => parse(suggestions)).toThrow();
  });
});

it('读取韩文和跨浏览器自定义语言工程并校验自定义提示词语言', () => {
  const promptProfile = { targetModel: 'auto', promptLanguage: 'custom', customPromptLanguage: '한국어' };
  for (const locale of ['ko', 'ja-jp']) {
    const doc = { ...createInitialDocument(), locale, promptProfile };
    expect(parseDocument(JSON.stringify(doc))).toMatchObject({ locale, promptProfile });
    for (const customPromptLanguage of [1, 'a'.repeat(81)]) {
      expect(() => parseDocument(JSON.stringify({ ...doc, promptProfile: { ...promptProfile, customPromptLanguage } }))).toThrow();
    }
  }
});
