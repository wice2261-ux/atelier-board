import { fork } from 'node:child_process';
import { once } from 'node:events';
import { build } from 'esbuild';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNCHANGED_IMAGE_REF } from '../../src/adapters/port';
import { CRITIQUE_SOURCE_ORIGINS, createInitialDocument, type CritiqueItem, type ReferenceAsset } from '../../src/core/schema';
import { createPromptHistoryEntry } from '../../src/core/prompt-history';
import { buildSemanticContext } from '../../src/core/semantic-lens';
import { agentPromptInput, draftInput, RevisionConflict, StateStore, syncInput } from '../state-store';

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const reference: ReferenceAsset = {
  id: 'background', code: 'A', name: '背景.png', imageDataUrl: `data:image/png;base64,${pngBase64}`,
  naturalWidth: 1, naturalHeight: 1,
};

describe('画板状态存储', () => {
  let testRoot: string;
  let dataDir: string;

  it('首次回写保留原图基线，并归档后续中文及中英混合提示词', () => {
    const store = new StateStore(dataDir);
    const { document } = store.state;
    store.sync({ document: { ...document, critique: {
      ...document.critique, imageName: '原图.png',
      sourceContext: { source: 'a1111-png', positivePrompt: '', negativePrompt: '噪点', seed: 42 },
    } } }, 'test');
    const first = store.syncPromptFromAgent({ positivePrompt: '雾中的灯塔', advanceRound: true, note: '  第一稿  ' });
    expect(first.document.critique.history).toMatchObject([
      { round: 1, source: 'a1111-png', positivePrompt: '', negativePrompt: '噪点', seed: 42, imageName: '原图.png' },
      { round: 2, source: 'atelier-ai', positivePrompt: '雾中的灯塔', imageName: '原图.png', note: '第一稿' },
    ]);
    const { critique } = store.syncPromptFromAgent({ positivePrompt: '雾中的灯塔, cinematic lighting' }).document;
    expect(critique.sourceContext?.positivePrompt).toBe('雾中的灯塔, cinematic lighting');
    expect(critique.history).toHaveLength(3);
    expect(critique.history?.at(-1)).toMatchObject({ round: 2, positivePrompt: '雾中的灯塔, cinematic lighting' });
  });

  it('连续回写相同提示词和参数时只更新历史备注', () => {
    const store = new StateStore(dataDir);
    const prompt = { positivePrompt: '灯塔', seed: 42, loras: [{ name: '风格', strengthModel: 0.5 }] };
    const { history } = store.syncPromptFromAgent({ ...prompt, note: '旧备注' }).document.critique;
    expect(history).toHaveLength(1);
    const updated = store.syncPromptFromAgent({ ...prompt, advanceRound: true, note: ' 新备注 ' }).document.critique;
    expect(updated.history).toEqual([{ ...history?.[0], note: '新备注' }]);
  });

  it('覆盖已经有历史的手改基线前归档该基线', () => {
    const store = new StateStore(dataDir);
    const initial = store.syncPromptFromAgent({ positivePrompt: '初稿', seed: 7 }).document;
    store.sync({ document: { ...initial, critique: { ...initial.critique, sourceContext: {
      ...initial.critique.sourceContext, source: 'manual', positivePrompt: '手改初稿',
    } } } }, 'test');
    const { history } = store.syncPromptFromAgent({ positivePrompt: '模型改稿' }).document.critique;
    expect(history).toMatchObject([
      { source: 'atelier-ai', positivePrompt: '初稿', seed: 7 },
      { source: 'manual', positivePrompt: '手改初稿', seed: 7 },
      { source: 'atelier-ai', positivePrompt: '模型改稿', seed: 7 },
    ]);
  });

  it('校验模型回写的提示词和 LoRA 数量上限', () => {
    const prompt = '字'.repeat(256_000);
    const loras = Array.from({ length: 64 }, () => ({ name: '风格' }));
    expect(agentPromptInput.safeParse({ positivePrompt: prompt, negativePrompt: prompt, loras }).success).toBe(true);
    expect(agentPromptInput.safeParse({ positivePrompt: prompt + '字' }).success).toBe(false);
    expect(agentPromptInput.safeParse({ positivePrompt: '森林', negativePrompt: prompt + '字' }).success).toBe(false);
    expect(agentPromptInput.safeParse({ positivePrompt: '森林', loras: [...loras, loras[0]] }).success).toBe(false);
  });

  it('历史只保留最近 30 条', () => {
    const store = new StateStore(dataDir);
    const prompts = Array.from({ length: 33 }, (_, index) => `灯塔 ${index + 1}`);
    for (const positivePrompt of prompts) store.syncPromptFromAgent({ positivePrompt });
    expect(store.state.document.critique.history?.map(entry => entry.positivePrompt)).toEqual(prompts.slice(-30));
  });

  it('规范化模型预设和区域强度，并拒绝越界强度', () => {
    const store = new StateStore(dataDir);
    const element = { label: '灯塔', bbox: [0, 0, 64, 128] };
    const custom = store.pushDraft(draftInput.parse({
      promptProfile: { targetModel: 'custom', customModel: '  测试模型  ', promptLanguage: 'zh' },
      elements: [{ ...element, strength: 1.257 }, { ...element, strength: 1 }],
    })).document;
    expect(custom.promptProfile).toEqual({ targetModel: 'custom', customModel: '测试模型', promptLanguage: 'zh' });
    expect(custom.draftElements[0].strength).toBe(1.26);
    expect(custom.draftElements[1]).not.toHaveProperty('strength');
    const preset = store.pushDraft({ promptProfile: { targetModel: 'flux', customModel: '忽略' } }).document;
    expect(preset.promptProfile).toEqual({ targetModel: 'flux', promptLanguage: 'zh' });
    for (const strength of [0.09, 2.01]) {
      expect(draftInput.safeParse({ elements: [{ ...element, strength }] }).success).toBe(false);
    }
    expect(() => store.pushDraft({ elements: [{ ...element, strength: 2.001 }] })).toThrow();
  });

  it('跨实例重载模型预设、区域强度、移除项及全部提示词来源', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({
      promptProfile: { targetModel: 'qwen-image' },
      elements: [{ kind: 'region', label: '灯塔', bbox: [0, 0, 64, 128], strength: 1.25 }],
    });
    const history = CRITIQUE_SOURCE_ORIGINS.map((source, index) =>
      createPromptHistoryEntry({ source, positivePrompt: `灯塔 ${index}` }, { round: 1 }));
    const persistedHistory = JSON.parse(JSON.stringify(history));
    const remove: CritiqueItem = { id: 'remove', op: 'remove', label: '杂物', comment: '', actualBbox: [0, 0, 8, 8], status: 'open' };
    for (const { source } of history) {
      store.sync({ document: { ...document, critique: {
        ...document.critique, items: [remove], history, sourceContext: { source, positivePrompt: '海岸' },
      } } }, 'test');
      expect(new StateStore(dataDir).state.document).toMatchObject({
        promptProfile: { targetModel: 'qwen-image', promptLanguage: 'auto' },
        draftElements: [{ strength: 1.25 }],
        critique: { items: [remove], history: persistedHistory, sourceContext: { source, positivePrompt: '海岸' } },
      });
    }
    const updated = store.syncPromptFromAgent({ positivePrompt: '雾中海岸', note: '新稿' });
    expect(new StateStore(dataDir).state.document.critique.history)
      .toEqual(JSON.parse(JSON.stringify(updated.document.critique.history)));
  });

  beforeAll(() => {
    const root = resolve('work_temp');
    mkdirSync(root, { recursive: true });
    testRoot = mkdtempSync(join(root, 'state-store-tests-'));
  });

  beforeEach(() => {
    dataDir = mkdtempSync(join(testRoot, 'fixture-'));
  });

  afterEach(() => {
    // 每次测试只清理自己创建的隔离夹具，便于重复运行。
    rmSync(dataDir, { force: true, recursive: true });
  });

  afterAll(() => {
    rmSync(testRoot, { force: true, recursive: true });
  });

  it('拒绝超限草案画幅，允许边长等于上限', () => {
    const store = new StateStore(dataDir);
    const canvas = { width: 8193, height: 8192 };
    expect(draftInput.safeParse({ canvas }).success).toBe(false);
    expect(() => store.pushDraft({ canvas })).toThrow('画幅宽高');
    expect(store.state.revision).toBe(0);
    expect(store.pushDraft({ canvas: { ...canvas, width: 8192 } }).document.canvas.width).toBe(8192);
  });

  it('校验并落盘草案元素的旋转角度', () => {
    const store = new StateStore(dataDir);
    const element = { label: '斜切前景', bbox: [-20, 0, 64, 128] };
    for (const rotation of [-181, 181, NaN, Infinity]) {
      const input = { elements: [{ ...element, rotation }] };
      expect(draftInput.safeParse(input).success).toBe(false);
      expect(() => store.pushDraft(input)).toThrow('旋转角度');
    }
    expect(store.state.revision).toBe(0);

    const input = draftInput.parse({ elements: [{ ...element, rotation: -32.5 }, { ...element, rotation: 0 }] });
    const state = store.pushDraft(input);
    expect(state.document.draftElements[0]).toMatchObject({ ...element, rotation: -32.5 });
    expect(state.document.draftElements[1]).not.toHaveProperty('rotation');
    expect(new StateStore(dataDir).state.document.draftElements).toEqual(state.document.draftElements);
  });

  it.each(['签名伪装', '截断', '无效尺寸', '损坏块边界', '错误校验值'])('拒绝%s的 PNG 且不写入任何图片或新版本', kind => {
    const store = new StateStore(dataDir);
    const png = Buffer.from(pngBase64, 'base64');
    let damaged = png;
    if (kind === '签名伪装') damaged = png.subarray(0, 8);
    if (kind === '截断') damaged = png.subarray(0, png.length - 1);
    if (kind === '无效尺寸') damaged.writeUInt32BE(16385, 16);
    if (kind === '损坏块边界') damaged.writeUInt32BE(1000, 33);
    if (kind === '错误校验值') damaged[45] ^= 1;
    const encoded = damaged.toString('base64');
    for (const input of [
      { document: store.state.document, annotatedPngBase64: encoded },
      { document: store.state.document, referenceSheetPngBase64: encoded },
      { document: { ...store.state.document, critique: { ...store.state.document.critique,
        targetImageDataUrl: 'data:image/png;base64,' + encoded } } },
    ]) {
      expect(() => store.sync(syncInput.parse(input), '测试')).toThrow('PNG');
    }
    expect(store.state.revision).toBe(0);
    for (const path of [store.pngPath, store.referenceSheetPath, store.targetPath]) expect(existsSync(path)).toBe(false);
  });

  it('回收过期锁，并在可选产物清理失败后仍返回已提交的版本', () => {
    const store = new StateStore(dataDir);
    const lock = join(dataDir, '.atelier-board.lock');
    writeFileSync(lock, '');
    const expired = new Date(Date.now() - 11_000);
    utimesSync(lock, expired, expired);
    mkdirSync(store.mossPath);
    mkdirSync(store.referenceSheetPath);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {
      expect(JSON.parse(readFileSync(store.statePath, 'utf8')).revision).toBe(1);
    });
    try {
      expect(store.pushDraft({ summary: { caption: '新版本' } }).revision).toBe(1);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(store.state.document.summary.caption).toBe('新版本');
      expect(existsSync(lock)).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('同一数据目录的两个独立进程不能提交同一个基础版本', async () => {
    const store = new StateStore(dataDir);
    const module = join(dataDir, '并发写入.mjs');
    await build({
      stdin: { resolveDir: resolve('.'), contents: `
        import { StateStore } from './server/state-store.ts';
        const store = new StateStore(process.argv[2]);
        const base = store.state;
        Object.defineProperty(store, 'state', { get: () => base });
        process.once('message', caption => {
          try {
            const next = store.sync({ document: { ...base.document, summary: { ...base.document.summary, caption } },
              baseRevision: base.revision }, caption);
            process.send({ outcome: '提交', revision: next.revision });
          } catch (error) {
            process.send({ outcome: error.name, revision: error.revision });
          }
        });
        process.send('已就绪');
      ` },
      bundle: true, platform: 'node', format: 'esm', outfile: module,
    });
    const children = ['甲', '乙'].map(() => fork(module, [dataDir], { execArgv: [] }));
    const exits = children.map(child => once(child, 'exit'));
    try {
      await Promise.all(children.map(child => once(child, 'message')));
      const results = children.map(child => once(child, 'message'));
      children.forEach((child, index) => child.send(['甲', '乙'][index]));
      const messages = (await Promise.all(results)).map(([message]) => message);
      expect(messages).toEqual(expect.arrayContaining([
        { outcome: '提交', revision: 1 }, { outcome: 'Error', revision: 1 },
      ]));
      const winner = ['甲', '乙'][messages.findIndex(message => message.outcome === '提交')];
      expect(store.state.document.summary.caption).toBe(winner);
      expect(readFileSync(store.contextPath, 'utf8')).toContain(winner);
    } finally {
      children.forEach(child => { if (child.connected) child.disconnect(); });
      await Promise.all(exits);
    }
  }, 10_000);

  it.each(['{ 损坏的 JSON', '{}', JSON.stringify({ revision: 7, lastUpdatedAt: '', document: {} })])(
    '备份损坏的状态，并重新落盘初始画板',
    raw => {
      const statePath = join(dataDir, 'atelier-state.json');
      writeFileSync(statePath, raw);
      const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const store = new StateStore(dataDir);
        expect(store.state).toMatchObject({ document: createInitialDocument(), revision: 0 });
        const backups = readdirSync(dataDir).filter(name => /^atelier-state\.corrupt\..+\.json$/.test(name));
        expect(backups).toHaveLength(1);
        expect(readFileSync(join(dataDir, backups[0]), 'utf8')).toBe(raw);
        expect(new StateStore(dataDir).state).toEqual(store.state);
        expect(warn).toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('AI 回写可保留、替换或清空反向提示词', () => {
    const store = new StateStore(dataDir);
    store.syncPromptFromAgent({ positivePrompt: '第一稿', negativePrompt: '模糊' });
    expect(store.syncPromptFromAgent({ positivePrompt: '第二稿' }).document.critique.sourceContext?.negativePrompt).toBe('模糊');
    expect(store.syncPromptFromAgent({ positivePrompt: '第三稿', negativePrompt: '过曝' }).document.critique.sourceContext?.negativePrompt).toBe('过曝');
    expect(store.syncPromptFromAgent({ positivePrompt: '第四稿', negativePrompt: '' }).document.critique.sourceContext?.negativePrompt).toBeUndefined();
  });

  it('同步时还原两张未变图片，并将实际图片落盘', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    const targetImageDataUrl = `data:image/png;base64,${pngBase64}`;
    const imageDataUrl = 'data:image/jpeg;base64,AA==';
    document.critique = { ...document.critique, imageDataUrl, targetImageDataUrl };
    store.sync({ document: { ...document }, baseRevision: 0 }, 'mcp-app');
    const wire = { ...document, critique: { ...document.critique, imageDataUrl: UNCHANGED_IMAGE_REF, targetImageDataUrl: UNCHANGED_IMAGE_REF } };
    const synced = store.sync({ document: wire, baseRevision: 1 }, 'mcp-app');
    expect(synced.document.critique).toMatchObject({ imageDataUrl, targetImageDataUrl });
    expect(new StateStore(dataDir).state.document.critique).toMatchObject({ imageDataUrl, targetImageDataUrl });
    expect(readFileSync(store.statePath, 'utf8')).not.toContain(UNCHANGED_IMAGE_REF);
  });

  it.each(['imageDataUrl', 'targetImageDataUrl'])('缺少 %s 的旧图时返回版本冲突', field => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    document.critique = { ...document.critique, [field]: UNCHANGED_IMAGE_REF };
    expect(() => store.sync({ document: { ...document }, baseRevision: 0 }, 'mcp-app')).toThrow(RevisionConflict);
    expect(store.state.revision).toBe(0);
  });

  it('按素材 ID 还原参考图占位符并保存完整图像', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    const portrait: ReferenceAsset = {
      ...reference, id: 'portrait', code: 'B', name: '角色.jpg', imageDataUrl: 'data:image/jpeg;base64,AA==',
    };
    store.sync({ document: { ...document, references: [reference, portrait] }, baseRevision: 0 }, 'mcp-app');
    const references = [portrait, reference].map(asset => ({
      ...asset, imageDataUrl: UNCHANGED_IMAGE_REF,
    }));
    const synced = store.sync({ document: { ...document, references }, baseRevision: 1 }, 'mcp-app');
    expect(synced.document.references).toEqual([portrait, reference]);
    expect(new StateStore(dataDir).state.document.references).toEqual([portrait, reference]);
    expect(readFileSync(store.statePath, 'utf8')).not.toContain(UNCHANGED_IMAGE_REF);
  });

  it('找不到参考图占位符对应的旧素材时返回版本冲突', () => {
    const store = new StateStore(dataDir);
    const document = { ...store.state.document, references: [{ ...reference, imageDataUrl: UNCHANGED_IMAGE_REF }] };
    expect(() => store.sync({ document, baseRevision: 0 }, 'mcp-app')).toThrow(new RevisionConflict(0));
    expect(store.state.revision).toBe(0);
  });

  it('保存并重新加载参考拼版，清空参考素材时清理文件', () => {
    const store = new StateStore(dataDir);
    const document = { ...store.state.document, references: [reference] };
    const referenceSheetPngPath = join(dataDir, 'reference-sheet.png');
    const saved = store.sync(syncInput.parse({
      document, annotatedPngBase64: pngBase64, referenceSheetPngBase64: `data:image/png;base64,${pngBase64}`,
    }), 'mcp-app');
    expect(saved).toMatchObject({ referenceSheetPngPath, referenceSheetStale: false, annotatedPngStale: false });
    expect(readFileSync(referenceSheetPngPath)).toEqual(Buffer.from(pngBase64, 'base64'));
    expect(new StateStore(dataDir).state).toEqual(saved);

    const cleared = store.sync({ document: { ...document, references: [] } }, 'mcp-app');
    expect(cleared.annotatedPngStale).toBe(true);
    expect(cleared.referenceSheetPngPath).toBeUndefined();
    expect(cleared.referenceSheetStale).toBeUndefined();
    expect(existsSync(referenceSheetPngPath)).toBe(false);
  });

  it('参考拼版过期状态跟踪取用变化，移动画布贴片只使标注图过期', () => {
    const store = new StateStore(dataDir);
    const layer = {
      id: 'layer', kind: 'region', label: '背景', caption: '', bbox: [0, 0, 80, 80], locked: false, zIndex: 1,
      reference: { assetId: reference.id, role: 'background', cropBbox: [0, 0, 1, 1], visible: true, opacity: 1 },
    };
    const document = { ...store.state.document, references: [reference], draftElements: [layer] };
    expect(store.sync({ document }, 'mcp-app').referenceSheetStale).toBe(true);
    store.sync({ document, annotatedPngBase64: pngBase64, referenceSheetPngBase64: pngBase64 }, 'mcp-app');
    const moved = { ...document, draftElements: [{ ...layer, bbox: [2, 2, 80, 80] }] };
    expect(store.sync({ document: moved }, 'mcp-app')).toMatchObject({
      annotatedPngStale: true, referenceSheetStale: false,
    });
    const hidden = { ...document, draftElements: [{ ...layer, reference: { ...layer.reference, visible: false } }] };
    expect(store.sync({ document: hidden }, 'mcp-app').referenceSheetStale).toBe(true);
    expect(new StateStore(dataDir).state.referenceSheetStale).toBe(true);
    expect(store.sync({ document: hidden, referenceSheetPngBase64: pngBase64 }, 'mcp-app').referenceSheetStale).toBe(false);
  });

  it('实时同步评审贴片的增删和源图箭头改变时刷新参考拼版', () => {
    const store = new StateStore(dataDir);
    const document = { ...createInitialDocument(), mode: 'critique' as const, references: [reference] };
    store.sync({ document, referenceSheetPngBase64: pngBase64 }, 'mcp-app');
    const item: CritiqueItem = {
      id: 'crop', op: 'add', label: '背景细节', comment: '', status: 'open', actualBbox: [20, 20, 80, 80],
      reference: {
        assetId: reference.id, role: 'none', cropBbox: [0, 0, 1, 1], opacity: 1, visible: true,
        sourceVectors: [{ kind: 'light', from: [0, 0], to: [1, 1] }, { kind: 'gaze', from: [0, 1], to: [1, 0] }],
      },
    };
    const critique = { ...document.critique, items: [item] };
    const withClip = { ...document, critique };
    const wire = { ...withClip, references: [{ ...reference, imageDataUrl: UNCHANGED_IMAGE_REF }] };
    expect(store.sync({ document: wire }, 'mcp-app')).toMatchObject({
      referenceSheetStale: true, document: withClip,
    });
    expect(new StateStore(dataDir).state.document.critique.items).toEqual([item]);
    store.sync({ document: wire, referenceSheetPngBase64: pngBase64 }, 'mcp-app');

    const changedItem: CritiqueItem = {
      ...item, reference: { ...item.reference!, sourceVectors: [{ kind: 'direction', from: [0, 0], to: [0, 1] }] },
    };
    const changed = { ...wire, critique: { ...critique, items: [changedItem] } };
    expect(store.sync({ document: changed }, 'mcp-app').referenceSheetStale).toBe(true);
    store.sync({ document: changed, referenceSheetPngBase64: pngBase64 }, 'mcp-app');
    expect(store.sync({ document }, 'mcp-app').referenceSheetStale).toBe(true);
  });

  it('在视觉变化后持久化标注图过期状态，并在收到新图后清除', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    expect(store.sync({ document: { ...document }, annotatedPngBase64: pngBase64 }, 'mcp-app').annotatedPngStale).toBe(false);
    expect(store.syncPromptFromAgent({ positivePrompt: '更新提示词' }).annotatedPngStale).toBe(false);
    expect(store.sync({ document: structuredClone({ ...store.state.document }) }, 'mcp-app').annotatedPngStale).toBe(false);
    expect(store.pushDraft({ elements: [{ label: '新构图', bbox: [10, 20, 30, 40] }] }).annotatedPngStale).toBe(true);
    expect(new StateStore(dataDir).state.annotatedPngStale).toBe(true);
    expect(store.sync({ document: { ...store.state.document }, annotatedPngBase64: pngBase64 }, 'mcp-app').annotatedPngStale).toBe(false);
  });

  it('推送矢量箭头可保持评审模式，省略箭头列表时沿用已有箭头', () => {
    const store = new StateStore(dataDir);
    store.setMode('critique');
    const vectors = [
      { kind: 'light', label: '窗边主光', comment: '照向桌面', from: [10, 20], to: [160, 240], depthHint: 'toward-camera' },
      { label: '桌面走向', from: [80, 120], to: [480, 400] },
    ];
    const state = store.pushDraft(draftInput.parse({ keepMode: true, vectors }));
    expect(state.document.mode).toBe('critique');
    expect(state.document.vectors).toMatchObject([
      { ...vectors[0], id: expect.any(String) },
      { ...vectors[1], id: expect.any(String), kind: 'direction', comment: '' },
    ]);
    expect(state.document.vectors?.[0].id).not.toBe(state.document.vectors?.[1].id);
    expect(new StateStore(dataDir).state.document.vectors).toEqual(state.document.vectors);
    expect(store.pushDraft({ summary: { caption: '保持箭头' } }).document.vectors).toEqual(state.document.vectors);
    expect(store.pushDraft({ vectors: [] }).document.vectors).toEqual([]);
  });

  it('拒绝推送起点和终点重合的矢量箭头', () => {
    const store = new StateStore(dataDir);
    const input = { vectors: [{ label: '无效箭头', from: [16, 32], to: [16, 32] }] };
    expect(() => store.pushDraft(input)).toThrow('起点与终点不能重合');
    expect(store.state.revision).toBe(0);
  });

  it('单独修改矢量箭头也会让已保存的标注图过期', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ vectors: [{ label: '视线', kind: 'gaze', from: [0, 0], to: [20, 20] }] });
    expect(store.sync({ document: { ...document }, annotatedPngBase64: pngBase64 }, 'mcp-app').annotatedPngStale).toBe(false);
    expect(store.sync({ document: structuredClone({ ...document }) }, 'mcp-app').annotatedPngStale).toBe(false);
    const vectors = document.vectors?.map(vector => ({ ...vector, to: [40, 40] }));
    expect(store.sync({ document: { ...document, vectors } }, 'mcp-app').annotatedPngStale).toBe(true);
  });

  it('持久化权威状态与语义稿，重新打开后保留版本和提交时间', () => {
    const store = new StateStore(dataDir);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    const document = createInitialDocument();
    document.summary.caption = '山间来信';
    const result = store.sync(syncInput.parse({ document, submitted: true, baseRevision: 0, source: 'test-client' }), 'local-bridge');
    expect(listener).toHaveBeenCalledExactlyOnceWith({ revision: 1, source: 'test-client' });
    expect(result.lastSubmittedAt).toBe(result.lastUpdatedAt);
    expect(readFileSync(store.contextPath, 'utf8')).toBe(buildSemanticContext(document));
    expect(new StateStore(dataDir).state).toEqual(result);
    unsubscribe();
    store.setMode('critique');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('在读取和写入前热重载其他实例的版本，并通知订阅者', () => {
    const reader = new StateStore(dataDir);
    const writer = new StateStore(dataDir);
    const listener = vi.fn();
    reader.subscribe(listener);
    const document = writer.pushDraft({ summary: { caption: '外部进程的构图' } }).document;

    expect(reader.state.document.summary.caption).toBe('外部进程的构图');
    expect(reader.state.revision).toBe(1);
    expect(listener).toHaveBeenCalledExactlyOnceWith({ revision: 1, source: 'disk' });

    writer.pushDraft({ summary: { caption: '外部进程再次修改' } });
    expect(() => reader.sync({ document: { ...document }, baseRevision: 1 }, 'mcp-app'))
      .toThrow(new RevisionConflict(2));
    expect(reader.state.document.summary.caption).toBe('外部进程再次修改');
    expect(reader.setMode('critique').revision).toBe(3);
    expect(writer.state.document.mode).toBe('critique');
  });

  it('热重载遇到损坏文件时保留已验证状态，之后可恢复读取', () => {
    const reader = new StateStore(dataDir);
    const writer = new StateStore(dataDir);
    const initial = reader.state;
    writeFileSync(reader.statePath, '{');
    expect(reader.state).toBe(initial);
    expect(readFileSync(reader.statePath, 'utf8')).toBe('{');
    writer.pushDraft({ summary: { caption: '有效状态' } });
    expect(reader.state.document.summary.caption).toBe('有效状态');
  });

  it('同步并重新打开完整的原图基底上下文，同时校验字段类型', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    document.mode = 'critique';
    const sourceContext = {
      source: 'comfyui-png' as const, positivePrompt: '山间来信', negativePrompt: '模糊',
      model: 'flow.safetensors', loras: [{ name: 'ink.safetensors', strengthModel: 0.65, strengthClip: 0 }],
      sampler: 'euler', scheduler: 'simple', steps: 28, cfg: 1, guidance: 3.5, seed: 0, shift: 3,
      width: 1024, height: 768, hasMossLayout: false,
    };
    document.critique.sourceContext = sourceContext;
    store.sync(syncInput.parse({ document }), 'local-bridge');
    expect(JSON.parse(readFileSync(store.statePath, 'utf8')).document.critique.sourceContext).toEqual(sourceContext);
    expect(new StateStore(dataDir).state.document.critique.sourceContext).toEqual(sourceContext);
    const markdown = readFileSync(store.contextPath, 'utf8');
    expect(markdown).toBe(buildSemanticContext(document));
    expect(markdown).toContain('LoRA ink.safetensors（模型 0.65，CLIP 0）');
    expect(markdown).toContain('Guidance 3.5');
    expect(markdown).toContain('模糊');

    const invalid = { ...document.critique, sourceContext: { ...sourceContext, loras: [{ name: 'ink', strengthClip: '0' }] } };
    expect(() => store.sync(syncInput.parse({ document: { ...document, critique: invalid } }), 'mcp-app')).toThrow('原图基底上下文格式无效');
    const invalidGuidance = { ...document.critique, sourceContext: { ...sourceContext, guidance: Infinity } };
    expect(() => store.sync(syncInput.parse({ document: { ...document, critique: invalidGuidance } }), 'mcp-app')).toThrow('原图基底上下文格式无效');
    expect(store.state.revision).toBe(1);
  });

  it('解析 MOSS 居中坐标并写入最终单行 JSON', () => {
    const store = new StateStore(dataDir);
    const mossJson = JSON.stringify({
      bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized',
      width: 1024, height: 768, summary: { caption: 'A poster', meta: ['poster'] },
      items: [{ label: 'main', caption: 'A pine tree', bbox: [-192, -256, 192, 256] }],
    });
    const { document, revision } = store.pushDraft({ mossJson });
    expect(document.outputIntent).toBe('moss-layout-json');
    expect(document.summary.caption).toBe('A poster');
    expect(document.draftElements[0].bbox).toEqual([256, 192, 768, 576]);
    const finalJson = readFileSync(store.mossPath, 'utf8');
    expect(finalJson).not.toContain('\n');
    expect(JSON.parse(finalJson).items[0].bbox).toEqual([-192, -256, 192, 256]);
    expect(revision).toBe(1);
    store.setMode('critique');
    expect(existsSync(store.mossPath)).toBe(false);
  });

  it('通过 pushDraft 写入通用区域 JSON，并在切换输出意图或画板模式时清理', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft(draftInput.parse({
      outputIntent: 'regional-area',
      canvas: { width: 640, height: 480 },
      summary: { caption: 'A mountain poster', meta: ['poster'] },
      elements: [{ label: '前景松树', caption: 'A pine tree', bbox: [11, 25, 33, 54] }],
    }));
    const regionalPath = join(dataDir, 'regional-layout.json');
    expect(store.regionalPath).toBe(regionalPath);
    expect(document.outputIntent).toBe('regional-area');
    expect(JSON.parse(readFileSync(regionalPath, 'utf8'))).toMatchObject({
      format: 'atelier-regional-area/v1',
      canvas: { width: 640, height: 480 },
      base_prompt: 'A mountain poster',
      regions: [{ label: '前景松树', area_px_8: { x: 8, y: 24, width: 32, height: 32 } }],
    });
    expect(new StateStore(dataDir).state.document).toEqual(document);
    expect(existsSync(store.mossPath)).toBe(false);
    store.pushDraft({ outputIntent: 'spatial-discussion' });
    expect(existsSync(regionalPath)).toBe(false);
    store.pushDraft({ outputIntent: 'regional-area' });
    expect(existsSync(regionalPath)).toBe(true);
    store.setMode('critique');
    expect(existsSync(regionalPath)).toBe(false);
    store.setMode('draft');
    expect(existsSync(regionalPath)).toBe(true);
  });

  it('区域重新校验失败时保留草案并清理过期的区域 JSON', () => {
    const store = new StateStore(dataDir);
    store.pushDraft(draftInput.parse({
      outputIntent: 'regional-area',
      canvas: { width: 80, height: 80 },
      elements: [{ label: '主体', caption: 'A pine tree', bbox: [64, 16, 80, 32] }],
    }));
    expect(existsSync(store.regionalPath)).toBe(true);
    const invalid = store.pushDraft({ canvas: { width: 72, height: 80 } }).document;
    expect(invalid.draftElements[0].bbox).toEqual([64, 16, 80, 32]);
    expect(existsSync(store.regionalPath)).toBe(false);
    expect(new StateStore(dataDir).state.document).toEqual(invalid);
  });

  it.each([
    { options: { keepMode: true }, mode: 'critique' },
    { options: {}, mode: 'draft' },
    { options: { keepMode: false }, mode: 'draft' },
  ])('推送草案后进入 $mode 并保留完整评审数据（$options）', ({ options, mode }) => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    document.mode = 'critique';
    document.critique.imageDataUrl = `data:image/png;base64,${pngBase64}`;
    document.critique.imageName = '原图.png';
    document.critique.items = [
      { id: 'old', op: 'fix', label: '松树', comment: '修正边缘', actualBbox: [1, 2, 3, 4], status: 'open' },
    ];
    const previous = store.sync(syncInput.parse({ document }), 'local-bridge').document;
    const elements = [{ label: '新松树', bbox: [10, 20, 30, 40] }];
    const next = store.pushDraft(draftInput.parse({ ...options, elements })).document;
    expect(next.mode).toBe(mode);
    expect(next.critique).toEqual(previous.critique);
    expect(next.draftElements).toMatchObject(elements);
  });

  it('按原始二进制保存标注图，并拒绝过期版本覆盖', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    const input = syncInput.parse({ document, baseRevision: 0, annotatedPngBase64: pngBase64, submitted: true });
    const { annotatedPngPath } = store.sync(input, 'mcp-app');
    expect(annotatedPngPath).toBe(store.pngPath);
    expect(readFileSync(store.pngPath)).toEqual(Buffer.from(pngBase64, 'base64'));
    expect(new StateStore(dataDir).state.annotatedPngPath).toBe(store.pngPath);
    expect(() => store.sync(input, 'mcp-app')).toThrow(RevisionConflict);
    expect(store.state.revision).toBe(1);
  });

  it('回写提示词、保留复原策略和生成参数，并广播下一轮', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    document.mode = 'critique';
    document.critique.strategy = 'iterative-restore';
    document.critique.sourceContext = { source: 'manual', positivePrompt: 'Old draft', seed: 4 };
    store.sync(syncInput.parse({ document }), 'local-bridge');
    const listener = vi.fn();
    store.subscribe(listener);
    const state = store.syncPromptFromAgent({ positivePrompt: 'New draft', negativePrompt: 'blurry', advanceRound: true, note: 'Tuned lighting' });
    expect(state.document.critique).toMatchObject({ strategy: 'iterative-restore', round: 2, sourceContext: {
      source: 'atelier-ai', positivePrompt: 'New draft', negativePrompt: 'blurry', hasMossLayout: false, seed: 4,
    } });
    expect(state.agentPromptNote).toBe('Tuned lighting');
    expect(listener).toHaveBeenCalledExactlyOnceWith({ revision: 2, source: 'mcp' });
    expect(new StateStore(dataDir).state).toEqual(state);
  });

  it('仅在显式要求时归档未解决差异框，并保留原项和编号顺序', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    document.mode = 'critique';
    document.critique.items = [
      { id: 'open', op: 'fix', label: '松树', comment: '修正边缘', actualBbox: [1, 2, 3, 4], status: 'open' },
      { id: 'resolved', op: 'lock', label: '天空', comment: '保留云层', actualBbox: [5, 6, 7, 8], status: 'resolved' },
    ];
    store.sync(syncInput.parse({ document }), 'local-bridge');
    expect(store.syncPromptFromAgent({ positivePrompt: 'First', markItemsResolved: false }).document.critique.items)
      .toEqual(document.critique.items);
    const state = store.syncPromptFromAgent({ positivePrompt: 'Next', markItemsResolved: true });
    expect(state.document.critique.items).toEqual([
      { ...document.critique.items[0], status: 'resolved' }, document.critique.items[1],
    ]);
    expect(new StateStore(dataDir).state.document.critique.items).toEqual(state.document.critique.items);
  });

  it('默认覆盖已有蓝图、更新摘要与输出意图，显式关闭时跳过', () => {
    const store = new StateStore(dataDir);
    store.pushDraft({ outputIntent: 'spatial-discussion', summary: { visualFocus: '主标题' } });
    const prompt = (label: string) => JSON.stringify({
      summary: { meta: [label], caption: label },
      items: [{ label, caption: label, bbox: [0, 0, 128, 128] }],
    });
    const sync = (label: string, syncGhostBlueprint?: boolean) => store.syncPromptFromAgent({ positivePrompt: prompt(label), syncGhostBlueprint }).document;
    expect(sync('First', false).draftElements).toHaveLength(0);
    const initial = sync('First');
    expect(initial.critique.round).toBe(1);
    expect(initial.critique.sourceContext?.hasMossLayout).toBe(true);
    expect(initial.draftElements[0].label).toBe('First');
    const updated = sync('Second');
    expect(updated.draftElements[0].label).toBe('Second');
    expect(updated.summary).toMatchObject({ meta: ['Second'], caption: 'Second', visualFocus: '主标题' });
    expect(updated.outputIntent).toBe('moss-layout-json');
    expect(sync('Third', false).draftElements).toEqual(updated.draftElements);
  });

  it('换工作流时清除基底参数并沿用省略的反向提示词', () => {
    const store = new StateStore(dataDir);
    const document = store.state.document;
    store.sync({ document: { ...document, critique: { ...document.critique, sourceContext: {
      source: 'comfyui-png', positivePrompt: '旧稿', negativePrompt: '模糊', model: 'old',
      loras: [{ name: 'ink' }], sampler: 'euler', scheduler: 'simple',
      steps: 28, cfg: 1, shift: 3, seed: 0, width: 1024, height: 768, hasMossLayout: true,
    } } } }, 'test');
    const next = store.syncPromptFromAgent({ positivePrompt: '新稿', clearSourceParams: true }).document;
    expect(next.critique.sourceContext).toStrictEqual({
      source: 'atelier-ai', positivePrompt: '新稿', negativePrompt: '模糊',
    });
  });

  it('按当前画幅还原无顶层宽高的 MOSS 最终稿', () => {
    const store = new StateStore(dataDir);
    const document = store.state.document;
    store.sync({ document: { ...document, canvas: { ...document.canvas, width: 640, height: 480 },
      critique: { ...document.critique, sourceContext: {
        source: 'comfyui-png', positivePrompt: '旧稿', width: 1024, height: 768,
      } },
    } }, 'test');
    const positivePrompt = JSON.stringify({
      bbox_format: 'yxyx', bbox_coord_space: 'abs_centralized',
      items: [{ label: '居中主体', bbox: [-40, -60, 40, 60] }],
    });
    const next = store.syncPromptFromAgent({ positivePrompt }).document;
    expect(next.canvas).toMatchObject({ width: 640, height: 480 });
    expect(next.draftElements[0].bbox).toEqual([260, 200, 380, 280]);
    expect(next.critique.sourceContext).toMatchObject({ width: 1024, height: 768 });
  });

  it('持久化独立目标图，替换当前图后保留，清除目标后删除文件', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    const targetImageDataUrl = `data:image/png;base64,${pngBase64}`;
    document.critique = { ...document.critique, strategy: 'iterative-restore', targetImageName: '目标图.png', targetImageDataUrl };
    const { targetImagePath } = store.sync(syncInput.parse({ document }), 'mcp-app');
    expect(targetImagePath).toBe(join(dataDir, 'target-reference.png'));
    expect(readFileSync(targetImagePath!)).toEqual(Buffer.from(pngBase64, 'base64'));
    document.critique.imageName = '本轮图.png';
    store.sync(syncInput.parse({ document }), 'mcp-app');
    expect(new StateStore(dataDir).state.document.critique).toMatchObject({ targetImageDataUrl, targetImageName: '目标图.png', imageName: '本轮图.png' });
    delete document.critique.targetImageDataUrl;
    delete document.critique.targetImageName;
    expect(store.sync(syncInput.parse({ document }), 'mcp-app').targetImagePath).toBeUndefined();
    expect(existsSync(targetImagePath!)).toBe(false);
    expect(new StateStore(dataDir).state.targetImagePath).toBeUndefined();
  });
});
