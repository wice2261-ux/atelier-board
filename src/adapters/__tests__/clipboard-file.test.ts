import { describe, expect, it } from 'vitest';
import { createInitialDocument, type BoardVector } from '../../core/schema';
import { parseDocument } from '../clipboard-file';

describe('工程档案的通用区域与生成参数', () => {
  const doc = createInitialDocument();
  doc.outputIntent = 'regional-area';
  doc.critique.sourceContext = { source: 'comfyui-png', positivePrompt: '山野晨雾', guidance: 3.5 };

  it('保留通用区域输出意图与有限 Guidance', () => {
    expect(parseDocument(JSON.stringify(doc))).toEqual(doc);
  });

  it('拒绝非有限的 Guidance', () => {
    const raw = JSON.stringify(doc).replace('"guidance":3.5', '"guidance":1e309');
    expect(() => parseDocument(raw)).toThrow('原图基底上下文格式无效');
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

  it.each([null, 'en-US', 'fr', 1])('拒绝非法语言 %s', locale => {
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
