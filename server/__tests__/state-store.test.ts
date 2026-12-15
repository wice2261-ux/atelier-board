import { hasLocalePack, unregisterLocalePack } from '../../src/i18n/registry';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNCHANGED_IMAGE_REF } from '../../src/adapters/port';
import { parseDocument } from '../../src/adapters/clipboard-file';
import { acceptAllCritiqueSuggestions, buildLayoutSnapshotPreview, CRITIQUE_SOURCE_ORIGINS, createInitialDocument, hasLayoutChanged, type CritiqueItem, type ReferenceAsset } from '../../src/core/schema';
import { createPromptHistoryEntry } from '../../src/core/prompt-history';
import { buildSemanticContext } from '../../src/core/semantic-lens';
import { compileRegionalLayout } from '../../src/core/regional-compiler';
import { compileComfyUiRegionalWorkflow } from '../../src/core/comfyui-workflow';
import { fixturePng } from './png-fixture';
import { agentPromptInput, draftInput, resolveDefaultDataDir, RevisionConflict, StateStore, syncInput } from '../state-store';

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, copyFileSync: vi.fn(fs.copyFileSync), readFileSync: vi.fn(fs.readFileSync), renameSync: vi.fn(fs.renameSync) };
});

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const reference: ReferenceAsset = {
  id: 'background', code: 'A', name: '背景.png', imageDataUrl: `data:image/png;base64,${pngBase64}`,
  naturalWidth: 1, naturalHeight: 1,
};

describe('画板状态存储', () => {
  let testRoot: string;
  let dataDir: string;

  const elements = [
    { label: '主体', bbox: [10, 10, 30, 30], rotation: 90, facingYaw: -180 },
    { label: '背景', bbox: [40, 40, 60, 60] },
  ];
  const camera = { lens: 'telephoto', focusElementIndex: 1, horizon: { enabled: true, y: 0.4, rollDeg: 5, vanishingPointX: 0.7 } } as const;
  const light = { label: '主光', kind: 'light', from: [5, 25], to: [50, 50], fromElementIndex: 1, toElementIndex: 2,
    lightTemp: 'warm', lightQuality: 'soft', lightColor: '#FFCC88' } as const;
  const vector = { ...light, from: [...light.from], to: [...light.to] };
  const sketches = [{ points: Array.from({ length: 100 }, (_, x) => ({ x: x - 1, y: x % 2 ? 80 : 10 })) }];

  it('透传摄影、朝向、双端锚定与主光属性，并抽稀草图', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft(draftInput.parse({ elements, camera, vectors: [
      vector, { ...vector, kind: 'gaze' }, { ...vector, lightTemp: 'auto', lightQuality: 'auto', lightColor: undefined },
    ], sketches }));
    const [first, second] = document.draftElements;
    expect(first.facingYaw).toBe(180);
    expect(document.camera).toEqual({ lens: 'telephoto', focusElementId: first.id, horizon: camera.horizon });
    expect(document.vectors?.[0]).toMatchObject({
      from: [10, 25], to: vector.to, lightTemp: 'warm', lightQuality: 'soft', lightColor: '#FFCC88',
      fromAnchor: { elementId: first.id, relX: 0.75, relY: 1 },
      toAnchor: { elementId: second.id, relX: 0.5, relY: 0.5 },
    });
    for (const noLightFields of document.vectors?.slice(1) ?? []) {
      expect(noLightFields).not.toHaveProperty('lightTemp');
      expect(noLightFields).not.toHaveProperty('lightQuality');
      expect(noLightFields).not.toHaveProperty('lightColor');
    }
    const stroke = document.sketches![0];
    expect(stroke).toMatchObject({ kind: 'flow', label: '', comment: '' });
    expect(stroke.points.length).toBeLessThanOrEqual(64);
    expect(stroke.points[0]).toEqual([0, 10]);
    expect(stroke.points.at(-1)).toEqual([98, 80]);
    expect(store.pushDraft({ sketches: [] }).document.sketches).toEqual([]);
  });

  it('拒绝无效索引和退化笔画，且不提交新版本', () => {
    const store = new StateStore(dataDir);
    store.pushDraft({ elements });
    const revision = store.state.revision;
    expect(() => store.pushDraft({ camera: { focusElementIndex: 3 } })).toThrow(/focusElementIndex.*3/);
    for (const field of ['fromElementIndex', 'toElementIndex'] as const) {
      expect(() => store.pushDraft({ vectors: [{ ...vector, [field]: 3 }] })).toThrow(new RegExp(field + '.*3'));
    }
    expect(draftInput.safeParse({ sketches: [{ points: [] }] }).success).toBe(false);
    expect(() => store.pushDraft({ sketches: [{ points: [] }] })).toThrow(/草图/);
    expect(() => store.pushDraft({ sketches: [{ points: [{ x: -1, y: 4 }, { x: -2, y: 4 }] }] })).toThrow(/草图/);
    expect(store.state.revision).toBe(revision);
  });

  it.each(['elements', 'mossJson', 'blueprint'] as const)('替换 %s 时清理悬空引用并缩放沿用的标注', replacement => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ canvas: { width: 256, height: 256 }, elements, camera, vectors: [vector],
      sketches: [{ points: [{ x: 80, y: 80 }, { x: 160, y: 160 }] }] });
    const item: CritiqueItem = { id: 'keep', op: 'remove', label: '保留锚点', comment: '', actualBbox: [0, 0, 8, 8], status: 'open' };
    const anchor = { elementId: item.id, relX: 0.5, relY: 0.5 };
    store.sync({ document: { ...document, critique: { ...document.critique, items: [item] },
      vectors: [{ ...document.vectors![0], toAnchor: anchor }] } }, 'test');
    const mossJson = JSON.stringify({ width: 128, height: 192, items: [{ label: '新版', caption: '新版', bbox: [0, 0, 16, 16] }] });
    const next = (replacement === 'blueprint'
      ? store.syncPromptFromAgent({ positivePrompt: mossJson, basedOnLayoutRevision: store.markAgentReadLayout() })
      : store.pushDraft(replacement === 'mossJson' ? { mossJson } : { elements: [], canvas: { width: 128, height: 192 } })).document;
    expect(next.canvas).toMatchObject({ width: 128, height: 192 });
    expect(next.camera).toEqual({ lens: 'telephoto', horizon: camera.horizon });
    expect(next.vectors?.[0]).not.toHaveProperty('fromAnchor');
    expect(next.vectors?.[0]).toMatchObject({ from: [5, 18.75], to: [2, 3], toAnchor: anchor });
    expect(next.sketches?.[0]).toMatchObject({ id: document.sketches![0].id, points: [[40, 40], [80, 80]] });
    expect(() => parseDocument(JSON.stringify(next))).not.toThrow();
  });

  it.each(['zh', 'en'] as const)('解析锚点后重合时以 %s 报错并保留已提交版本', locale => {
    const store = new StateStore(dataDir);
    const initial = store.state.document;
    store.sync({ document: { ...initial, locale } }, 'test');
    const before = store.pushDraft({ elements });
    const bothOutside = { ...vector, from: [5, 25], to: [0, 25], toElementIndex: 1 };
    expect(() => store.pushDraft({ vectors: [bothOutside] }))
      .toThrow(locale === 'en' ? /distinct endpoints after resolving anchors/ : /解析锚点后.*不能重合/);
    expect(new StateStore(dataDir).state.revision).toBe(before.revision);
  });

  it.each([[0, 0, 0, 16], [0, 16, 16, 0]])('非法 MOSS 框不替换持久化蓝图 %j', (...bbox) => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements });
    const positivePrompt = JSON.stringify({ width: 128, height: 192, items: [{ bbox }] });
    expect(() => store.pushDraft({ mossJson: positivePrompt })).toThrow(/x1 < x2/);
    const next = store.syncPromptFromAgent({ positivePrompt }).document;
    expect(next.critique.sourceContext).toMatchObject({ positivePrompt, hasMossLayout: false });
    const saved = new StateStore(dataDir).state.document;
    expect(saved.draftElements).toEqual(document.draftElements);
    expect(saved.canvas).toEqual(document.canvas);
  });

  it('整档校验拒绝语法合法但生成了重复 ID 的蓝图，磁盘状态保持原样', () => {
    const store = new StateStore(dataDir);
    const before = store.pushDraft({ elements });
    const path = join(dataDir, 'atelier-state.json');
    const saved = readFileSync(path);
    const positivePrompt = JSON.stringify({ items: [{ bbox: [0, 0, 16, 16] }, { bbox: [16, 16, 32, 32] }] });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      expect(() => store.syncPromptFromAgent({ positivePrompt })).toThrow();
    } finally {
      random.mockRestore();
    }
    expect(readFileSync(path)).toEqual(saved);
    expect(store.state).toEqual(before);
  });

  it('摄影和草图各自使标注 PNG 过期，重载保留完整构图字段', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements, vectors: [vector] });
    const binding = { assetId: reference.id, role: 'none', cropBbox: [0, 0, 1, 1], opacity: 1, visible: true, flipX: true, flipY: false };
    store.sync({ document: { ...document, references: [reference],
      draftElements: [{ ...document.draftElements[0], reference: binding }, document.draftElements[1]],
      critique: { ...document.critique, items: [{ id: 'target', op: 'add', label: '目标', comment: '',
        actualBbox: [0, 0, 10, 10], status: 'open', targetFacingYaw: 45, reference: { ...binding, flipX: false, flipY: true } }] },
    }, annotatedPngBase64: pngBase64 }, 'test');
    const withCamera = store.pushDraft({ camera });
    expect(withCamera.annotatedPngStale).toBe(true);
    expect(store.sync({ document: { ...withCamera.document }, annotatedPngBase64: pngBase64 }, 'test').annotatedPngStale).toBe(false);
    const withSketches = store.pushDraft({ sketches });
    expect(withSketches.annotatedPngStale).toBe(true);
    const reloaded = new StateStore(dataDir).state.document;
    expect(reloaded).toEqual(withSketches.document);
    expect(reloaded.draftElements[0]).toMatchObject({ facingYaw: 180, reference: { flipX: true, flipY: false } });
    expect(reloaded.critique.items[0]).toMatchObject({ targetFacingYaw: 45, reference: { flipX: false, flipY: true } });
  });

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

  it('载入语言目录时跳过损坏文件和符号链接', () => {
    const dir = mkdtempSync(join(testRoot, 'packs-'));
    const pack = { schemaVersion: '1', locale: 'ja', htmlLang: 'ja', nativeName: '日本語', englishName: 'Japanese', ui: {} };
    writeFileSync(join(dir, 'bad.json'), '{');
    writeFileSync(join(dir, 'ja.json'), JSON.stringify(pack));
    writeFileSync(join(dir, 'target.txt'), JSON.stringify({ ...pack, locale: 'fr' }));
    try {
      symlinkSync(join(dir, 'target.txt'), join(dir, 'fr.json'), 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('ATELIER_BOARD_LOCALE_DIR', dir);
    try {
      new StateStore(dataDir);
      expect(hasLocalePack('ja')).toBe(true);
      expect(hasLocalePack('fr')).toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
      unregisterLocalePack('ja');
      unregisterLocalePack('fr');
    }
  });

  it('提示词默认英文，保留自定义语言并在切换后移除', () => {
    const store = new StateStore(dataDir);
    const targetModel = 'flux';
    expect(store.pushDraft({ promptProfile: { targetModel } }).document.promptProfile?.promptLanguage).toBe('en');
    store.pushDraft({ promptProfile: { targetModel, promptLanguage: 'custom', customPromptLanguage: ' 한국어 ' } });
    expect(store.pushDraft({ promptProfile: { targetModel } }).document.promptProfile?.customPromptLanguage).toBe('한국어');
    expect(store.pushDraft({ promptProfile: { targetModel, promptLanguage: 'zh' } }).document.promptProfile).not.toHaveProperty('customPromptLanguage');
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
        promptProfile: { targetModel: 'qwen-image', promptLanguage: 'en' },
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
      { document: store.state.document, sketchControlPngBase64: encoded },
      { document: store.state.document, maskControlPngBase64: encoded },
      { document: { ...store.state.document, critique: { ...store.state.document.critique,
        targetImageDataUrl: 'data:image/png;base64,' + encoded } } },
    ]) {
      expect(() => store.sync(syncInput.parse(input), '测试')).toThrow('PNG');
    }
    expect(store.state.revision).toBe(0);
    for (const path of [store.pngPath, store.referenceSheetPath, store.targetPath, store.sketchControlPath, store.maskControlPath]) {
      expect(existsSync(path)).toBe(false);
    }
  });

  it('回收过期锁，并在可选产物清理失败后仍返回已提交的版本', () => {
    const store = new StateStore(dataDir);
    const lock = join(dataDir, '.atelier-board.lock');
    const recovery = join(dataDir, '.atelier-board.lock-recovery');
    writeFileSync(lock, '');
    writeFileSync(recovery, '0');
    const expired = new Date(Date.now() - 11_000);
    utimesSync(lock, expired, expired);
    utimesSync(recovery, expired, expired);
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
      expect(existsSync(recovery)).toBe(false);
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

  it('读取有效存档失败时退出并保留原始字节', () => {
    const store = new StateStore(dataDir);
    store.pushDraft({ summary: { caption: '有效存档' } });
    const raw = readFileSync(store.statePath);
    const failure = Object.assign(new Error('模拟读取失败'), { code: 'EMFILE' });
    vi.mocked(readFileSync).mockImplementationOnce(() => { throw failure; });
    expect(() => new StateStore(dataDir)).toThrow(failure);
    expect(readFileSync(store.statePath)).toEqual(raw);
    expect(readdirSync(dataDir).some(name => name.includes('.corrupt.'))).toBe(false);
  });

  it('损坏存档备份失败时退出并保留原始字节', () => {
    const store = new StateStore(dataDir);
    const raw = Buffer.from([0xff, 0xfe, 0x00]);
    writeFileSync(store.statePath, raw);
    const failure = Object.assign(new Error('模拟备份失败'), { code: 'EACCES' });
    vi.mocked(copyFileSync).mockImplementationOnce(() => { throw failure; });
    expect(() => new StateStore(dataDir)).toThrow(failure);
    expect(readFileSync(store.statePath)).toEqual(raw);
  });

  it.each(['遮罩', '主存档'])('%s 替换失败时恢复先前的产物并保留旧主存档', async failureAt => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements, sketches });
    const { width, height } = document.canvas;
    const control = fixturePng(width, height);
    const { revision } = store.sync({
      document: { ...document }, annotatedPngBase64: pngBase64, sketchControlPngBase64: control, maskControlPngBase64: control,
    }, '测试');
    const paths = [store.statePath, store.contextPath, store.pngPath, store.sketchControlPath, store.maskControlPath];
    const originals = paths.map(path => readFileSync(path));
    const failure = Object.assign(new Error('模拟产物替换失败'), { code: 'EPERM' });
    const failPath = failureAt === '遮罩' ? store.maskControlPath : store.statePath;
    const { renameSync: renameFile } = await vi.importActual<typeof import('node:fs')>('node:fs');
    const replacement = fixturePng(width, height, 255);
    vi.mocked(renameSync).withImplementation((source, destination) => {
      if (destination === failPath && String(source).endsWith('.tmp')) {
        expect(readFileSync(store.sketchControlPath)).toEqual(Buffer.from(replacement, 'base64'));
        expect(readFileSync(store.referenceSheetPath)).toEqual(Buffer.from(pngBase64, 'base64'));
        expect(readFileSync(store.statePath)).toEqual(originals[0]);
        throw failure;
      }
      renameFile(source, destination);
    }, () => {
      expect(() => store.sync({
        document: { ...document, references: [reference], summary: { ...document.summary, caption: '新版本' } },
        annotatedPngBase64: fixturePng(1, 1), referenceSheetPngBase64: pngBase64,
        sketchControlPngBase64: replacement, maskControlPngBase64: replacement,
      }, '测试')).toThrow(failure);
    });
    expect(paths.map(path => readFileSync(path))).toEqual(originals);
    expect(existsSync(store.referenceSheetPath)).toBe(false);
    expect(store.state.revision).toBe(revision);
    expect(new StateStore(dataDir).state.revision).toBe(revision);
    expect(readdirSync(dataDir).filter(name => /\.(tmp|bak)$/.test(name))).toEqual([]);
  });

  it('按显式配置、环境变量和平台目录的顺序选择存档位置', () => {
    expect(resolveDefaultDataDir('explicit', 'linux', { ATELIER_BOARD_DATA_DIR: 'env' }, 'home')).toBe('explicit');
    expect(resolveDefaultDataDir(undefined, 'linux', { ATELIER_BOARD_DATA_DIR: 'env' }, 'home')).toBe('env');
    expect(resolveDefaultDataDir(undefined, 'linux', { XDG_DATA_HOME: 'xdg' }, 'home')).toBe(join('xdg', 'atelier-board'));
    expect(resolveDefaultDataDir(undefined, 'linux', {}, 'home')).toBe(join('home', '.local', 'share', 'atelier-board'));
    expect(resolveDefaultDataDir(undefined, 'win32', { LOCALAPPDATA: 'local' }, 'home')).toBe(join('local', 'atelier-board'));
    expect(resolveDefaultDataDir(undefined, 'win32', {}, 'home')).toBe(join('home', '.atelier-board'));
    expect(resolveDefaultDataDir(undefined, 'darwin', {}, 'home')).toBe(join('home', 'Library', 'Application Support', 'atelier-board'));
  });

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

  it('按需落盘控制图，独立跟踪过期状态并清理失去几何的产物', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements, sketches });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    const sketchControlPngPath = join(dataDir, 'sketch-control.png');
    const maskControlPngPath = join(dataDir, 'inpaint-mask.png');
    for (const path of [sketchControlPngPath, maskControlPngPath]) expect(existsSync(path)).toBe(false);

    const saved = store.sync(syncInput.parse({
      document, sketchControlPngBase64: control, maskControlPngBase64: `data:image/png;base64,${control}`,
    }), 'mcp-app');
    expect(saved).toMatchObject({
      sketchControlPngPath, sketchControlPngStale: false, maskControlPngPath, maskControlPngStale: false,
    });
    for (const path of [sketchControlPngPath, maskControlPngPath]) {
      expect(readFileSync(path)).toEqual(Buffer.from(control, 'base64'));
    }
    expect(new StateStore(dataDir).state).toMatchObject({ sketchControlPngStale: false, maskControlPngStale: false });
    const summary = store.pushDraft({ summary: { caption: '只修改全局提示词' } });
    expect(summary).toMatchObject({ sketchControlPngStale: false, maskControlPngStale: false });
    const moved = store.sync({
      document: {
        ...summary.document,
        draftElements: [{ ...summary.document.draftElements[0], bbox: [12, 12, 32, 32] }, summary.document.draftElements[1]],
      },
    }, 'mcp-app');
    expect(moved).toMatchObject({
      sketchControlPngPath, sketchControlPngStale: false, maskControlPngPath, maskControlPngStale: true,
    });

    const extended = store.pushDraft({ sketches: [{ points: [{ x: 20, y: 20 }, { x: 200, y: 20 }] }] });
    expect(extended).toMatchObject({ sketchControlPngStale: true, maskControlPngStale: true });
    expect(new StateStore(dataDir).state).toMatchObject({ sketchControlPngStale: true, maskControlPngStale: true });
    const refreshed = store.sync({ document: { ...extended.document }, sketchControlPngBase64: control }, 'mcp-app');
    expect(refreshed).toMatchObject({ sketchControlPngStale: false, maskControlPngStale: true });

    const clearedSketch = store.sync({ document: { ...refreshed.document, sketches: [] } }, 'mcp-app');
    expect(clearedSketch.sketchControlPngPath).toBeUndefined();
    expect(clearedSketch.sketchControlPngStale).toBeUndefined();
    expect(existsSync(sketchControlPngPath)).toBe(false);
    expect(clearedSketch.maskControlPngPath).toBe(maskControlPngPath);
    const clearedMask = store.sync({ document: { ...clearedSketch.document, draftElements: [] } }, 'mcp-app');
    expect(clearedMask.maskControlPngPath).toBeUndefined();
    expect(clearedMask.maskControlPngStale).toBeUndefined();
    expect(existsSync(maskControlPngPath)).toBe(false);
  });

  it('重载时保留闭环遮罩，忽略缺失文件或无有效几何的旧路径', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({
      sketches: [{ kind: 'contour', points: [{ x: 20, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 120 }, { x: 20, y: 20 }] }],
    });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    store.sync({ document: { ...document }, sketchControlPngBase64: control, maskControlPngBase64: control }, 'mcp-app');
    expect(new StateStore(dataDir).state).toMatchObject({ maskControlPngPath: store.maskControlPath, maskControlPngStale: false });
    rmSync(store.sketchControlPath);
    const missing = new StateStore(dataDir).state;
    expect(missing.sketchControlPngPath).toBeUndefined();
    expect(missing.sketchControlPngStale).toBeUndefined();

    const stored = JSON.parse(readFileSync(store.statePath, 'utf8'));
    writeFileSync(store.statePath, JSON.stringify({ ...stored, document: { ...document, sketches: [] } }));
    const withoutGeometry = new StateStore(dataDir).state;
    expect(withoutGeometry.maskControlPngPath).toBeUndefined();
    expect(withoutGeometry.maskControlPngStale).toBeUndefined();
  });

  it('空字符串逐张清除控制图和选项，省略的控制图保留', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements, sketches });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    const sketchControlOptions = { includeFlow: true };
    const maskControlOptions = { scope: 'all' as const, includeClosedContours: false };
    store.sync({
      document: { ...document }, sketchControlPngBase64: control, maskControlPngBase64: control,
      sketchControlOptions, maskControlOptions,
    }, '测试');

    const clearedSketch = store.sync({ document: { ...document }, sketchControlPngBase64: '' }, '测试');
    expect(clearedSketch.sketchControlOptions).toBeUndefined();
    expect(clearedSketch.sketchControlPngPath).toBeUndefined();
    expect(existsSync(store.sketchControlPath)).toBe(false);
    expect(clearedSketch.maskControlOptions).toEqual(maskControlOptions);
    expect(clearedSketch.maskControlPngStale).toBe(false);
    expect(readFileSync(store.maskControlPath)).toEqual(Buffer.from(control, 'base64'));

    const clearedMask = store.sync({ document: { ...document }, maskControlPngBase64: '' }, '测试');
    expect(clearedMask.maskControlOptions).toBeUndefined();
    expect(clearedMask.maskControlPngPath).toBeUndefined();
    expect(existsSync(store.maskControlPath)).toBe(false);
    expect(JSON.parse(readFileSync(store.statePath, 'utf8'))).not.toHaveProperty('maskControlOptions');
  });

  it('选中评审批注中的保留条目时可保存遮罩，重载仍保留选区', () => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    document.canvas = { width: 16, height: 16, gridMultiple: 16 };
    document.mode = 'critique';
    document.critique.items = [{ id: 'keep', op: 'lock', status: 'open', label: '保留', comment: '', actualBbox: [0, 0, 16, 16] }];
    const maskControlOptions = { scope: 'selected' as const, selectedId: 'keep', includeClosedContours: false };

    const saved = store.sync(syncInput.parse({ document, maskControlPngBase64: fixturePng(16, 16), maskControlOptions }), '测试');
    const expected = { maskControlPngPath: store.maskControlPath, maskControlPngStale: false, maskControlOptions };
    expect(saved).toMatchObject(expected);
    expect(new StateStore(dataDir).state).toMatchObject(expected);
  });

  it.each(['sketchControlPngBase64', 'maskControlPngBase64'] as const)('拒绝尺寸不匹配及数据块损坏的 %s', field => {
    const store = new StateStore(dataDir);
    const document = createInitialDocument();
    document.canvas = { width: 16, height: 16, gridMultiple: 16 };
    expect(() => store.sync({ document: { ...document }, [field]: pngBase64 }, '测试')).toThrow('16 × 16');
    const corrupt = fixturePng(16, 16, 0, Buffer.from('不是有效的压缩数据'));
    expect(() => store.sync({ document: { ...document }, [field]: corrupt }, '测试')).toThrow('完整的 PNG');
    expect(store.state.revision).toBe(0);
  });

  it('重载和同步均忽略指向目录或符号链接的控制图路径', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements, sketches });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    store.sync({ document: { ...document }, sketchControlPngBase64: control, maskControlPngBase64: control }, '测试');
    rmSync(store.sketchControlPath);
    rmSync(store.maskControlPath);
    mkdirSync(store.sketchControlPath);
    symlinkSync(store.sketchControlPath, store.maskControlPath, process.platform === 'win32' ? 'junction' : 'dir');

    const reloaded = new StateStore(dataDir).state;
    expect(reloaded.sketchControlPngPath).toBeUndefined();
    expect(reloaded.maskControlPngPath).toBeUndefined();
    expect(() => store.sync({ document: { ...document }, sketchControlPngBase64: control }, '测试')).toThrow('不是普通文件');
    expect(() => store.sync({ document: { ...document }, maskControlPngBase64: control }, '测试')).toThrow('不是普通文件');
  });

  it('文字编辑和排除在导出范围外的笔画变化不会使控制图过期', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements, sketches: [
      { points: [{ x: 10, y: 10 }, { x: 30, y: 30 }] },
      { kind: 'contour', points: [{ x: 20, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 120 }, { x: 20, y: 20 }] },
    ] });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    store.sync({
      document: { ...document }, sketchControlPngBase64: control, maskControlPngBase64: control,
      sketchControlOptions: { includeFlow: false }, maskControlOptions: { includeClosedContours: false },
    }, '测试');

    const renamed = structuredClone(document);
    renamed.sketches![1].comment = '轮廓备注';
    renamed.draftElements[0].label = '图层新名称';
    const textEdited = store.sync({ document: { ...renamed } }, '测试');
    expect(textEdited).toMatchObject({ sketchControlPngStale: false, maskControlPngStale: false });

    renamed.sketches![0].points[1] = [50, 50];
    const flowEdited = store.sync({ document: { ...renamed } }, '测试');
    expect(flowEdited).toMatchObject({ sketchControlPngStale: false, maskControlPngStale: false });
    renamed.sketches![1].points[1] = [130, 20];
    const contourEdited = store.sync({ document: { ...renamed } }, '测试');
    expect(contourEdited).toMatchObject({ sketchControlPngStale: true, maskControlPngStale: false });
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

  it('只发布通过校验的 MOSS 文件并删除上一个有效版本的产物', () => {
    const store = new StateStore(dataDir);
    const invalid = { width: 1001, height: 1001 };
    store.pushDraft({ outputIntent: 'moss-layout-json', canvas: invalid,
      elements: [{ bbox: [0, 0, 64, 64], label: '主体' }] });
    expect(existsSync(store.mossPath)).toBe(false);
    store.pushDraft({ canvas: { width: 1024, height: 1024 } });
    expect(JSON.parse(readFileSync(store.mossPath, 'utf8')).items).toHaveLength(1);
    store.pushDraft({ canvas: invalid });
    expect(existsSync(store.mossPath)).toBe(false);
    writeFileSync(store.mossPath, '{"items":[]}');
    expect(new StateStore(dataDir).state.document.canvas).toMatchObject(invalid);
    expect(existsSync(store.mossPath)).toBe(false);
  });

  it('通过 pushDraft 写入通用区域 JSON，并在切换输出意图或画板模式时清理', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft(draftInput.parse({
      outputIntent: 'regional-area',
      canvas: { width: 640, height: 480 },
      summary: { caption: 'A mountain poster', meta: ['poster'] },
      elements: [{ label: '前景松树', caption: 'A pine tree', bbox: [11, 25, 65, 81] }],
    }));
    const regionalPath = join(dataDir, 'regional-layout.json');
    const workflowPath = join(dataDir, 'atelier-comfyui-regional.workflow.json');
    expect(store.regionalPath).toBe(regionalPath);
    expect(store.comfyWorkflowPath).toBe(workflowPath);
    expect(document.outputIntent).toBe('regional-area');
    expect(JSON.parse(readFileSync(regionalPath, 'utf8'))).toMatchObject({
      format: 'atelier-regional-area/v1',
      canvas: { width: 640, height: 480 },
      base_prompt: 'A mountain poster',
      regions: [{ label: '前景松树', area_px_8: { x: 8, y: 24, width: 64, height: 64 } }],
    });
    expect(new StateStore(dataDir).state.document).toEqual(document);
    expect(JSON.parse(readFileSync(workflowPath, 'utf8')).nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'ConditioningSetArea' }),
      expect.objectContaining({ type: 'ConditioningCombine' }),
    ]));
    expect(existsSync(store.mossPath)).toBe(false);
    store.pushDraft({ outputIntent: 'spatial-discussion' });
    expect(existsSync(regionalPath)).toBe(false);
    expect(existsSync(workflowPath)).toBe(false);
    store.pushDraft({ outputIntent: 'regional-area' });
    expect(existsSync(regionalPath)).toBe(true);
    expect(existsSync(workflowPath)).toBe(true);
    store.setMode('critique');
    expect(existsSync(regionalPath)).toBe(false);
    expect(existsSync(workflowPath)).toBe(false);
    store.setMode('draft');
    expect(existsSync(regionalPath)).toBe(true);
  });

  it('重启时补齐或更新旧区域产物，并移除重新编译后失效的文件', () => {
    const store = new StateStore(dataDir);
    const saved = store.pushDraft({ outputIntent: 'regional-area', elements: [{ label: '主体', bbox: [0, 0, 64, 64] }] });
    const stateBytes = readFileSync(store.statePath);
    const paths = [store.regionalPath, store.comfyWorkflowPath, store.contextPath];
    const expected = paths.map(path => readFileSync(path, 'utf8'));
    writeFileSync(store.regionalPath, '旧区域 JSON');
    writeFileSync(store.comfyWorkflowPath, '旧工作流');
    rmSync(store.contextPath);
    expect(new StateStore(dataDir).state.revision).toBe(saved.revision);
    expect(paths.map(path => readFileSync(path, 'utf8'))).toEqual(expected);
    expect(readFileSync(store.statePath)).toEqual(stateBytes);

    const invalid = { ...saved.document, canvas: { width: 4, height: 4, gridMultiple: 16 },
      draftElements: [{ ...saved.document.draftElements[0], bbox: [0, 0, 4, 4] }] };
    writeFileSync(store.statePath, JSON.stringify({ ...saved, document: invalid }));
    new StateStore(dataDir);
    expect(existsSync(store.regionalPath)).toBe(false);
    expect(existsSync(store.comfyWorkflowPath)).toBe(false);
    expect(readFileSync(store.contextPath, 'utf8')).toContain('至少 8 × 8');
  });

  it('区域导出选项跨编译、语义稿和重载生效，切换选项不推进布局版本', () => {
    const store = new StateStore(dataDir);
    const initial = store.pushDraft({
      outputIntent: 'regional-area', elements: [{ label: '主体', bbox: [0, 0, 32, 32] }],
      vectors: [{ kind: 'light', from: [0, 0], to: [32, 32], label: '工作室光线' }],
    });
    const regionalOptions = { areaMode: 'percentage' as const, includeVectors: false };
    const saved = store.sync({ document: { ...initial.document, regionalOptions } }, '测试');
    expect(hasLayoutChanged(initial.document, saved.document)).toBe(false);
    expect(saved.layoutRevision).toBe(initial.layoutRevision);
    expect(new StateStore(dataDir).state.document.regionalOptions).toEqual(regionalOptions);
    const regional = readFileSync(store.regionalPath, 'utf8');
    const workflow = readFileSync(store.comfyWorkflowPath, 'utf8');
    expect(regional).toBe(compileRegionalLayout(saved.document).formattedJson);
    expect(workflow).toBe(compileComfyUiRegionalWorkflow(saved.document).formattedJson);
    expect(regional).not.toContain('vector_cues');
    expect(workflow).toContain('ConditioningSetAreaPercentage');
    expect(workflow).not.toContain('工作室光线');
    const markdown = buildSemanticContext(saved.document);
    expect(markdown).toContain(regional);
    expect(markdown).not.toContain('vector_cues');
    expect(readFileSync(store.contextPath, 'utf8')).toBe(markdown);
    expect(compileRegionalLayout(saved.document, { includeVectors: true }).formattedJson).toContain('vector_cues');
    expect(compileComfyUiRegionalWorkflow(saved.document, { mode: 'pixel' }).valid).toBe(false);
  });

  it('区域重新校验失败时保留草案并清理过期的区域 JSON', () => {
    const store = new StateStore(dataDir);
    store.pushDraft(draftInput.parse({
      outputIntent: 'regional-area',
      canvas: { width: 80, height: 80 },
      elements: [{ label: '主体', caption: 'A pine tree', bbox: [16, 16, 80, 80] }],
    }));
    expect(existsSync(store.regionalPath)).toBe(true);
    expect(existsSync(store.comfyWorkflowPath)).toBe(true);
    const invalid = store.pushDraft({ canvas: { width: 72, height: 80 } }).document;
    expect(invalid.draftElements[0].bbox).toEqual([16, 16, 80, 80]);
    expect(existsSync(store.regionalPath)).toBe(false);
    expect(existsSync(store.comfyWorkflowPath)).toBe(false);
    expect(new StateStore(dataDir).state.document).toEqual(invalid);
  });

  it('小区域仍写入通用区域 JSON，并清理已落盘的无效原生工作流', () => {
    const store = new StateStore(dataDir);
    store.pushDraft({ outputIntent: 'regional-area', elements: [{ label: '主体', bbox: [0, 0, 64, 64] }] });
    expect(existsSync(store.comfyWorkflowPath)).toBe(true);
    store.pushDraft({ elements: [{ label: '主体', bbox: [0, 0, 56, 64] }] });
    expect(existsSync(store.regionalPath)).toBe(true);
    expect(existsSync(store.comfyWorkflowPath)).toBe(false);
  });

  it('规范化、保留和清空色板，并更新标注图过期状态', () => {
    const store = new StateStore(dataDir);
    store.sync({ document: { ...store.state.document }, annotatedPngBase64: pngBase64 }, 'test');
    const active = store.pushDraft({ palette: { swatches: [{ hex: '#aabbcc', role: 'dominant', weight: 60 }] } });
    expect(active.document.palette).toEqual({ swatches: [{ hex: '#AABBCC', role: 'dominant', weight: 60 }] });
    expect(active.annotatedPngStale).toBe(true);
    expect(store.pushDraft({ summary: { caption: '更新画面' } }).document.palette).toEqual(active.document.palette);
    expect(store.pushDraft({ palette: { key: 'low-key' } }).document.palette).toEqual({ key: 'low-key', swatches: [] });
    expect(store.pushDraft({ palette: { key: 'auto', saturation: 'auto', swatches: [] } }).document).not.toHaveProperty('palette');
  });

  it('推送待审核建议时遵循模式选择，保留正式条目和草案并隔离语义稿', () => {
    const store = new StateStore(dataDir);
    const draft = store.pushDraft({ elements }).document;
    const items: CritiqueItem[] = [
      { id: 'saved', op: 'fix', label: '正式修正', comment: '保留轮廓', status: 'open', actualBbox: [0, 0, 16, 16] },
    ];
    const { document } = store.sync({ document: { ...draft, critique: { ...draft.critique, items } } }, 'test');
    const critiqueSuggestions = draftInput.parse({
      critiqueSuggestions: [{ op: 'move', label: '待审建议标题', rationale: '待审建议理由', bbox: [0, 0, 16, 16],
        rotation: 12, targetBbox: [3, 4, 19, 20], targetRotation: 24, targetFacingYaw: 36, severity: 'high' }],
    }).critiqueSuggestions!;
    expect(store.pushDraft({ keepMode: true, critiqueSuggestions }).document.mode).toBe('draft');
    expect(store.pushDraft({ summary: {}, critiqueSuggestions }).document.mode).toBe('draft');
    expect(store.pushDraft({ critiqueSuggestions }).document.mode).toBe('critique');
    store.sync({ document: { ...store.state.document }, annotatedPngBase64: pngBase64 }, 'test');
    const state = store.pushDraft({ critiqueSuggestions });
    expect(state.document.mode).toBe('critique');
    expect(state.annotatedPngStale).toBe(false);
    expect(state.document.critique.items).toEqual(document.critique.items);
    expect(state.document.draftElements).toEqual(document.draftElements);
    expect(state.document.critique.suggestions).toEqual([expect.objectContaining({
      id: expect.stringMatching(/^sug/), actualBbox: [0, 0, 16, 16], actualRotation: 12,
      targetBbox: [3, 4, 19, 20], targetRotation: 24, targetFacingYaw: 36, severity: 'high', comment: '',
    })]);
    const context = readFileSync(store.contextPath, 'utf8');
    expect(context).toMatch(/1 条 AI 诊断建议/);
    expect(context).toContain('保留轮廓');
    expect(context).not.toContain('待审建议标题');
    expect(context).not.toContain('待审建议理由');
    expect(new StateStore(dataDir).state.document).toEqual(state.document);
    expect(store.pushDraft({ critiqueSuggestions: [] }).document.critique).not.toHaveProperty('suggestions');
  });

  it.each(['bbox', 'targetBbox'])('拒绝建议中的退化 %s 且维持旧版本', field => {
    const store = new StateStore(dataDir);
    const input = draftInput.parse({ critiqueSuggestions: [{ op: 'move', label: '诊断建议', bbox: [0, 0, 16, 16],
      [field]: [1, 1, 1, 2] }] });
    expect(() => store.pushDraft(input)).toThrow(field);
    expect(store.state.revision).toBe(0);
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

  it('独立记录布局变更并持久化，语言、模型预设和补传 PNG 只更新总版本', () => {
    const store = new StateStore(dataDir);
    const start = store.pushDraft({ elements });
    expect(start.layoutRevision).toBe(1);
    const save = (edit: Partial<typeof start.document> = {}, annotatedPngBase64?: string) =>
      store.sync({ document: { ...store.state.document, ...edit }, annotatedPngBase64 }, 'user');
    expect(save({ locale: 'en' })).toMatchObject({ revision: 2, layoutRevision: 1 });
    expect(save({ promptProfile: { targetModel: 'flux', promptLanguage: 'en' } })).toMatchObject({ revision: 3, layoutRevision: 1 });
    expect(save({}, pngBase64)).toMatchObject({ revision: 4, layoutRevision: 1, annotatedPngStale: false });
    expect(save({ draftElements: start.document.draftElements.map(element => ({ ...element, bbox: [12, 14, 34, 36] })) }).layoutRevision).toBe(2);
    expect(save({ palette: { key: 'low-key', swatches: [{ hex: '#335577', role: 'dominant' }] } }).layoutRevision).toBe(3);
    expect(save({ camera: { lens: 'wide' } }).layoutRevision).toBe(4);
    expect(new StateStore(dataDir).state).toMatchObject({ revision: 7, layoutRevision: 4 });
  });

  it('隐式旧版本保存 MOSS 提示词，同时保留用户的新布局与评审框', () => {
    const store = new StateStore(dataDir);
    const { document } = store.pushDraft({ elements, vectors: [vector], summary: { caption: '本地构图' } });
    const beforeRead = readFileSync(store.statePath, 'utf8');
    expect(store.markAgentReadLayout()).toBe(1);
    expect(readFileSync(store.statePath, 'utf8')).toBe(beforeRead);
    const item: CritiqueItem = { id: 'moved-item', op: 'fix', label: '边缘', comment: '', actualBbox: [24, 32, 60, 72], status: 'open' };
    const moved = store.sync({ document: {
      ...document, draftElements: [{ ...document.draftElements[0], bbox: [24, 32, 60, 72] }, document.draftElements[1]],
      critique: { ...document.critique, items: [item], strategy: 'reference-remix' },
    } }, 'user');
    const positivePrompt = JSON.stringify({
      width: 128, height: 192, summary: { meta: ['旧构图'], caption: '旧构图' },
      items: [{ label: '旧位置', caption: '', bbox: [0, 0, 16, 16] }],
    });
    const synced = store.syncPromptFromAgent({ positivePrompt, advanceRound: true, markItemsResolved: true });
    expect(synced).toMatchObject({ revision: moved.revision + 1, layoutRevision: moved.layoutRevision });
    expect(hasLayoutChanged(moved.document, synced.document)).toBe(false);
    expect(synced.document.critique.sourceContext).toMatchObject({
      positivePrompt, basedOnOlderLayout: true, hasMossLayout: true, basedOnLayoutRevision: 1,
      basedOnLayout: buildLayoutSnapshotPreview(document, 1),
    });
    expect(synced.document.critique.history?.at(-1)).toMatchObject({ positivePrompt, round: 2 });
    expect(synced.document.critique.history?.at(-1)).not.toHaveProperty('basedOnOlderLayout');
    expect(synced.document.critique.history?.at(-1)).not.toHaveProperty('basedOnLayout');
    expect(synced.document.critique.history?.at(-1)).not.toHaveProperty('basedOnLayoutRevision');
    expect(new StateStore(dataDir).state.document.critique.sourceContext?.basedOnOlderLayout).toBe(true);
    expect(store.syncPromptFromAgent({ positivePrompt }).document.critique.sourceContext?.basedOnOlderLayout).toBe(true);
  });

  it('显式版本优先于最近读取，当前版本可清除陈旧标记并刷新 MOSS 蓝图', () => {
    const store = new StateStore(dataDir);
    const pushed = store.pushDraft({ elements });
    const positivePrompt = JSON.stringify({ width: 128, height: 192, items: [{ label: 'MOSS', bbox: [0, 0, 16, 16] }] });
    expect(store.syncPromptFromAgent({ positivePrompt: '构图提示词' }).layoutRevision).toBe(pushed.layoutRevision);
    const stale = store.syncPromptFromAgent({ positivePrompt, basedOnLayoutRevision: 0 });
    expect(stale.document.critique.sourceContext?.basedOnOlderLayout).toBe(true);
    expect(hasLayoutChanged(pushed.document, stale.document)).toBe(false);
    const fresh = store.syncPromptFromAgent({ positivePrompt, basedOnLayoutRevision: pushed.layoutRevision });
    expect(fresh.layoutRevision).toBe(2);
    expect(fresh.document.critique.sourceContext).not.toHaveProperty('basedOnOlderLayout');
    expect(fresh.document.critique.sourceContext).not.toHaveProperty('basedOnLayout');
    expect(fresh.document.critique.sourceContext).not.toHaveProperty('basedOnLayoutRevision');
    expect(fresh.document.draftElements[0].label).toBe('MOSS');
    expect(fresh.document.canvas).toMatchObject({ width: 128, height: 192 });
    const followUp = store.syncPromptFromAgent({ positivePrompt: '延续新构图' });
    expect(followUp.layoutRevision).toBe(fresh.layoutRevision);
    expect(followUp.document.critique.sourceContext).not.toHaveProperty('basedOnOlderLayout');
  });

  it('旧版存档的布局版本从零开始，读取时保留既有画板版本', () => {
    const originalStore = new StateStore(dataDir);
    const legacy = originalStore.pushDraft({ elements });
    const { layoutRevision: _layoutRevision, ...legacyState } = legacy;
    writeFileSync(originalStore.statePath, JSON.stringify(legacyState));
    const store = new StateStore(dataDir);
    expect(store.state).toMatchObject({ revision: legacy.revision, layoutRevision: 0, document: { schemaVersion: '0.1' } });
    expect(store.state.document.draftElements).toEqual(legacy.document.draftElements);
    expect(store.markAgentReadLayout()).toBe(0);
    expect(JSON.parse(readFileSync(store.statePath, 'utf8'))).not.toHaveProperty('layoutRevision');
    const next = store.sync({ document: { ...legacy.document, summary: { ...legacy.document.summary, caption: '已调整' } } }, 'user');
    expect(next).toMatchObject({ revision: legacy.revision + 1, layoutRevision: 1 });
    expect(JSON.parse(readFileSync(store.statePath, 'utf8'))).toMatchObject({ layoutRevision: 1 });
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

  const moveSuggestion = { op: 'move', label: '移动主体', bbox: [4, 8, 20, 32], targetBbox: [40, 48, 60, 64] } as const;
  const pushMove = (store: StateStore) => store.pushDraft(draftInput.parse({ critiqueSuggestions: [moveSuggestion] }));

  it('仅推送色板或提示词配置保持评审模式，几何更新进入草案模式', () => {
    const store = new StateStore(dataDir);
    expect(pushMove(store).document.mode).toBe('critique');
    expect(store.pushDraft({ palette: { key: 'low-key' } }).document.mode).toBe('critique');
    expect(store.pushDraft({ promptProfile: { targetModel: 'flux' } }).document.mode).toBe('critique');
    expect(store.pushDraft({}).document.mode).toBe('critique');
    expect(store.pushDraft({ vectors: [] }).document.mode).toBe('draft');
    expect(pushMove(store).document.mode).toBe('critique');
    expect(store.pushDraft({ canvas: { width: 512, height: 512 } }).document.mode).toBe('draft');
  });

  it('推送和同步 MOSS 蓝图时投影待审框，显式覆盖建议使用新画幅坐标', () => {
    const store = new StateStore(dataDir);
    store.pushDraft({ canvas: { width: 128, height: 128 } });
    pushMove(store);
    const doc = store.state.document;
    const suggestion = doc.critique.suggestions![0];
    const item: CritiqueItem = { ...suggestion, id: 'accepted', status: 'open' };
    store.sync({ document: { ...doc, critique: { ...doc.critique, items: [item] },
      vectors: [{ id: 'anchored', kind: 'gaze', label: '', comment: '', from: [4, 8], to: [64, 64],
        fromAnchor: { elementId: item.id, relX: 0, relY: 0 } }] } }, '测试');
    const resized = store.pushDraft({ canvas: { width: 256, height: 64 } }).document;
    expect(resized.critique.suggestions?.[0]).toMatchObject({ actualBbox: [8, 4, 40, 16], targetBbox: [80, 24, 120, 32] });
    expect(resized.critique.items[0]).toMatchObject({ actualBbox: [8, 4, 40, 16], targetBbox: [80, 24, 120, 32] });
    expect(resized.vectors?.[0].from).toEqual([8, 4]);
    const positivePrompt = JSON.stringify({ width: 128, height: 128, items: [{ label: '主体', bbox: [0, 0, 64, 64] }] });
    const synced = store.syncPromptFromAgent({ positivePrompt }).document;
    expect(synced.canvas).toMatchObject({ width: 128, height: 128 });
    expect(synced.critique.suggestions?.[0]).toMatchObject({ actualBbox: moveSuggestion.bbox, targetBbox: moveSuggestion.targetBbox });
    expect(synced.critique.items[0]).toMatchObject({ actualBbox: moveSuggestion.bbox, targetBbox: moveSuggestion.targetBbox });
    expect(synced.vectors?.[0].from).toEqual([4, 8]);
    const replaced = store.pushDraft(draftInput.parse({ canvas: { width: 64, height: 64 }, critiqueSuggestions: [moveSuggestion] }));
    expect(replaced.document.critique.suggestions?.[0]?.actualBbox).toEqual(moveSuggestion.bbox);
  });

  it('建议回写保留新框位置和 AI 最近读取版本，显式版本可覆盖', () => {
    const store = new StateStore(dataDir);
    const initial = store.pushDraft({ elements: [{ label: '主体', bbox: [0, 0, 16, 16] }] });
    const readRevision = store.markAgentReadLayout(initial.layoutRevision);
    const moved = store.sync({ document: { ...initial.document, draftElements: [
      { ...initial.document.draftElements[0], bbox: [24, 32, 60, 72] },
    ] } }, 'user');
    const suggested = pushMove(store);
    const oldLayout = buildLayoutSnapshotPreview(initial.document, readRevision);
    expect(suggested.document.draftElements).toEqual(moved.document.draftElements);
    expect(suggested.document.mode).toBe('critique');
    expect(suggested.document.critique.suggestionsMeta).toEqual({
      basedOnOlderLayout: true, basedOnLayoutRevision: readRevision, basedOnLayout: oldLayout,
    });
    const prompt = store.syncPromptFromAgent({ positivePrompt: '旧构图的提示词' });
    expect(prompt.document.critique.sourceContext).toMatchObject({
      basedOnOlderLayout: true, basedOnLayoutRevision: readRevision, basedOnLayout: oldLayout,
    });
    const fresh = store.pushDraft(draftInput.parse({ critiqueSuggestions: [moveSuggestion], basedOnLayoutRevision: suggested.layoutRevision }));
    expect(fresh.document.critique.suggestionsMeta).toBeUndefined();
    expect(fresh.document.critique.suggestions).toHaveLength(1);
  });

  it('在用户缩小画幅后仍接收旧画幅内的建议，按新画幅换算坐标', () => {
    const store = new StateStore(dataDir);
    const initial = store.pushDraft({ canvas: { width: 128, height: 128 } });
    const readRevision = store.markAgentReadLayout();
    const canvas = { ...initial.document.canvas, width: 64, height: 64 };
    store.sync({ document: { ...initial.document, canvas } }, 'user');
    const { document } = store.pushDraft({
      critiqueSuggestions: [{ op: 'move', label: '主体', bbox: [40, 80, 60, 100], targetBbox: [60, 80, 120, 100] }],
    });
    expect(document.canvas).toEqual(canvas);
    expect(document.critique.suggestions?.[0]).toMatchObject({ actualBbox: [20, 40, 30, 50], targetBbox: [30, 40, 60, 50] });
    expect(document.critique.suggestionsMeta?.basedOnLayout).toEqual(buildLayoutSnapshotPreview(initial.document, readRevision));
  });

  it('只缓存最近 16 个布局版本，淘汰后仍保留陈旧版本号', () => {
    const store = new StateStore(dataDir);
    for (let i = 1; i <= 16; i++) store.pushDraft({ summary: { caption: String(i) } });
    const stale = store.syncPromptFromAgent({ positivePrompt: '旧词', basedOnLayoutRevision: 0 });
    expect(stale.document.critique.sourceContext).toMatchObject({ basedOnOlderLayout: true, basedOnLayoutRevision: 0 });
    expect(stale.document.critique.sourceContext).not.toHaveProperty('basedOnLayout');
    const recent = store.syncPromptFromAgent({ positivePrompt: '仍有快照', basedOnLayoutRevision: 1 });
    expect(recent.document.critique.sourceContext?.basedOnLayout).toMatchObject({ layoutRevision: 1 });
  });

  it.each(['advanceRound', 'markItemsResolved', 'clear', 'accept'] as const)('执行 %s 后清空建议与旧布局元数据', action => {
    const store = new StateStore(dataDir);
    store.markAgentReadLayout();
    store.setMode('critique');
    const { document } = pushMove(store);
    expect(document.critique.suggestionsMeta?.basedOnOlderLayout).toBe(true);
    const next = action === 'accept'
      ? store.sync({ document: { ...document, critique: acceptAllCritiqueSuggestions(document.critique).critique } }, 'user')
      : action === 'clear' ? store.pushDraft({ critiqueSuggestions: [] })
        : store.syncPromptFromAgent({ positivePrompt: '新提示词', [action]: true });
    expect(next.document.critique.suggestions).toBeUndefined();
    expect(next.document.critique.suggestionsMeta).toBeUndefined();
  });

  it.each([
    [{ bbox: [-1, 0, 8, 8] }, 'bbox'],
    [{ targetBbox: [0, 0, 20000, 12] }, 'targetBbox'],
    [{ targetBbox: undefined }, 'targetBbox'],
  ])('拒绝越界或缺少目标框的建议 %j', (patch, field) => {
    const store = new StateStore(dataDir);
    expect(() => store.pushDraft(draftInput.parse({ critiqueSuggestions: [{ ...moveSuggestion, ...patch }] }))).toThrow(field);
    expect(store.state.revision).toBe(0);
  });

  it('拒绝空白和超长建议标题，并剥离非移动建议的目标框与角度', () => {
    const store = new StateStore(dataDir);
    for (const label of ['', '   ', '字'.repeat(501)]) {
      expect(() => draftInput.parse({ critiqueSuggestions: [{ ...moveSuggestion, label }] })).toThrow();
    }
    const result = store.pushDraft(draftInput.parse({ critiqueSuggestions: [
      { ...moveSuggestion, op: 'fix', targetBbox: [-1, 0, 4, 4], targetRotation: 45 },
    ] })).document.critique.suggestions?.[0];
    expect(result).toBeDefined();
    expect(result).not.toHaveProperty('targetBbox');
    expect(result).not.toHaveProperty('targetRotation');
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
