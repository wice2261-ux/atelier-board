import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createDshRuntime, toDshJsonSchema } from '../dsh-runtime';
import { StateStore } from '../state-store';
import { fixturePng } from './png-fixture';

let fixture: string;
const pluginRoot = resolve('plugins/dsh-atelier-board');

beforeEach(() => {
  const workTemp = resolve('work_temp');
  mkdirSync(workTemp, { recursive: true });
  fixture = mkdtempSync(join(workTemp, 'dsh-plugin-tests-'));
});

afterEach(() => rmSync(fixture, { recursive: true, force: true }));

const dshSchemaKeywords = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title',
]);

function expectDshSchema(value: unknown, path: string): void {
  expect(value, path).not.toBeNull();
  expect(typeof value, path).toBe('object');
  expect(Object.getPrototypeOf(value), path).toBe(Object.prototype);
  const schema = value as Record<string, unknown>;
  const keys = Object.keys(schema);
  expect(keys.length, path).toBeGreaterThan(0);
  expect(keys.filter(key => !dshSchemaKeywords.has(key)), path).toEqual([]);

  if (schema.type === 'object' || Object.hasOwn(schema, 'properties')) {
    expect(schema.additionalProperties, path).toBe(false);
    expect(schema.properties, path).not.toBeNull();
    expect(typeof schema.properties, path).toBe('object');
    expect(Object.getPrototypeOf(schema.properties), path).toBe(Object.prototype);
    for (const [name, property] of Object.entries(schema.properties as Record<string, unknown>)) {
      expectDshSchema(property, `${path}.properties.${name}`);
    }
  }
  if (Object.hasOwn(schema, 'items')) expectDshSchema(schema.items, `${path}.items`);
}

describe('DeepSeek Harness 原生画板插件', () => {
  it.each(['$ref', 'anyOf', 'oneOf', 'allOf', 'prefixItems', 'patternProperties'])('报告不支持的结构 %s 与精确字段路径', keyword => {
    const schema = { type: 'object', properties: { elements: { type: 'array', items: {
      type: 'object', properties: { bbox: { [keyword]: [] } },
    } } } };
    expect(() => toDshJsonSchema(schema, 'push_draft_to_board.parameters'))
      .toThrow('push_draft_to_board.parameters.elements[].bbox：DSH 不支持 JSON Schema 关键字 ' + keyword);
  });

  it('将白名单外的长度和数值约束追加到描述并去重', () => {
    const schema = toDshJsonSchema({ type: 'array', minItems: 2, maxItems: 4, description: '坐标。至少 2 项。',
      items: { type: 'number', minimum: 0, exclusiveMinimum: -1 } }, 'tool.parameters');
    expect(schema).toEqual({ type: 'array', description: '坐标。至少 2 项。 最多 4 项。',
      items: { type: 'number', description: '最小值 0。 须大于 -1。' } });
    expect(toDshJsonSchema({ type: 'string', minLength: 1 }, 'tool.parameters'))
      .toMatchObject({ description: '至少 1 个字符。' });
  });

  it('四个工具的输入与输出 JSON Schema 递归符合 DSH 白名单', () => {
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    try {
      expect(runtime.tools).toHaveLength(4);
      const [, , push, sync] = runtime.tools;
      expect(push.parameters).toMatchObject({ properties: {
        basedOnLayoutRevision: { type: 'integer', description: expect.stringContaining('Minimum: 0') },
        promptProfile: { type: 'object', required: ['targetModel'], properties: {
          targetModel: { type: 'string', enum: ['auto', 'flux', 'qwen-image', 'sdxl-illustrious', 'novelai', 'midjourney', 'custom'] },
          customModel: { type: 'string' },
          promptLanguage: { type: 'string', enum: ['en', 'zh', 'auto', 'custom'] },
        } },
        camera: { properties: {
          shotSize: { type: 'string' }, angle: { type: 'string' }, lens: { type: 'string' }, dof: { type: 'string' },
          focusElementIndex: { type: 'integer' },
          horizon: { properties: {
            enabled: { type: 'boolean' }, y: { type: 'number' }, rollDeg: { type: 'number' }, vanishingPointX: { type: 'number' },
          } },
        } },
        elements: { items: { properties: { strength: { type: 'number' }, facingYaw: { type: 'number' } } } },
        vectors: { items: { properties: {
          fromElementIndex: { type: 'integer' }, toElementIndex: { type: 'integer' },
          lightTemp: { type: 'string' }, lightQuality: { type: 'string' }, lightColor: { type: 'string' },
        } } },
        sketches: { items: { properties: {
          kind: { type: 'string' }, label: { type: 'string' }, comment: { type: 'string' }, color: { type: 'string' },
          points: { type: 'array', items: { properties: { x: { type: 'number' }, y: { type: 'number' } } } },
        } } },
        palette: { type: 'object', properties: {
          key: { enum: ['auto', 'high-key', 'mid-key', 'low-key', 'chiaroscuro'] },
          saturation: { enum: ['auto', 'muted', 'natural', 'vibrant'] },
          swatches: { type: 'array', items: { required: ['hex', 'role'], properties: {
            hex: { type: 'string' }, role: { enum: ['dominant', 'secondary', 'accent'] },
            weight: { type: 'number' }, name: { type: 'string' },
          } } },
        } },
        critiqueSuggestions: { type: 'array', items: { required: ['op', 'label', 'bbox'], properties: {
          bbox: { type: 'array', items: { type: 'number' } },
          targetBbox: { type: 'array', items: { type: 'number' } },
          severity: { enum: ['high', 'medium', 'low'] },
        } } },
      } });
      expect(sync.parameters).toMatchObject({ required: ['positivePrompt'], properties: {
        positivePrompt: { description: expect.stringContaining('English, Chinese, or mixed') },
        basedOnLayoutRevision: { type: 'integer', description: expect.stringContaining('Minimum: 0') },
      } });
      for (const { name, parameters, output } of runtime.tools) {
        expectDshSchema(parameters, `${name}.parameters`);
        expectDshSchema(output.schema, `${name}.output.schema`);
        expect(output.schema).toEqual({
          type: 'object', additionalProperties: false, required: ['revision', 'text'],
          properties: { revision: { type: 'integer', description: expect.stringContaining('Minimum: 0') }, text: { type: 'string' } },
        });
      }
    } finally {
      runtime.close();
    }
  });

  it.each([
    { locale: 'zh', versionText: '布局版本：1', placementNotice: '基于较早布局' },
    { locale: 'en', versionText: 'Layout revision: 1', placementNotice: 'based on an older layout' },
  ] as const)('读取后由另一实例移动框位时，DSH 保留新布局并用 $locale 提醒', async ({ locale, versionText, placementNotice }) => {
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    try {
      const [, read, push, sync] = runtime.tools;
      const editor = new StateStore(fixture);
      const seed = editor.state.document;
      const { document } = editor.sync({ document: { ...seed, locale, draftElements: [
        { id: 'box', kind: 'subject', label: 'Subject', caption: '', bbox: [0, 0, 32, 32], zIndex: 0, locked: false },
      ] } }, 'editor');
      expect((await read.execute({ includeImage: false })).text).toContain(versionText);
      const draftElements = [{ ...document.draftElements[0], bbox: [64, 48, 112, 96] }];
      const moved = editor.sync({ document: { ...document, draftElements } }, 'editor');
      const args = { keepMode: true, critiqueSuggestions: [{ op: 'fix', label: 'Subject', bbox: [0, 0, 32, 32] }] };
      await expect(push.execute({ ...args, basedOnLayoutRevision: -1 })).rejects.toThrow('basedOnLayoutRevision');
      const proposed = await push.execute({ ...args, basedOnLayoutRevision: 1 });
      expect(proposed.text).toContain(locale === 'en' ? 'with an earlier layout preview attached.' : '并附带旧版构图对照。');
      const earlier = { layoutRevision: 1, boxes: [{ id: 'box', bbox: [0, 0, 32, 32] }] };
      expect(editor.state.document.critique.suggestionsMeta).toMatchObject({
        basedOnOlderLayout: true, basedOnLayoutRevision: 1, basedOnLayout: earlier,
      });
      const positivePrompt = JSON.stringify({ width: 128, height: 192, items: [{ label: 'MOSS', bbox: [0, 0, 16, 16] }] });
      await expect(sync.execute({ positivePrompt, basedOnLayoutRevision: -1 })).rejects.toThrow('basedOnLayoutRevision');
      const stale = await sync.execute({ positivePrompt });
      expect(stale.text).toContain(placementNotice);
      expect(editor.state).toMatchObject({ layoutRevision: moved.layoutRevision, document: {
        draftElements, critique: { sourceContext: { basedOnOlderLayout: true, positivePrompt, basedOnLayout: earlier } },
      } });
      const fresh = await sync.execute({ positivePrompt, basedOnLayoutRevision: moved.layoutRevision, advanceRound: true });
      expect(fresh.text).not.toContain(placementNotice);
      expect(editor.state.document.critique.sourceContext).not.toHaveProperty('basedOnOlderLayout');
      expect(editor.state.document.draftElements[0].label).toBe('MOSS');
    } finally {
      runtime.close();
    }
  });

  it('暴露四个工具，校验 JSON Schema 并回写构图和生成参数', async () => {
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    const [open, read, push, sync] = runtime.tools;
    expect(runtime.tools.map(tool => tool.name)).toEqual([
      'open_atelier_board', 'get_board_state', 'push_draft_to_board', 'sync_prompt_to_board',
    ]);
    const draft = {
      summary: { caption: '雾中的海边' },
      promptProfile: { targetModel: 'flux', promptLanguage: 'zh' },
      camera: { focusElementIndex: 1, horizon: { enabled: true, y: 0.5, vanishingPointX: 0.7 } },
      elements: [{ label: '灯塔', bbox: [0, 0, 64, 128], rotation: 25, strength: 1.25, facingYaw: 45 }],
      vectors: [{ label: '光束', kind: 'light', from: [0, 0], to: [16, 32], fromElementIndex: 1, toElementIndex: 1,
        lightQuality: 'soft', lightTemp: 'warm', lightColor: '#FFCC88' }],
      sketches: [{ points: [{ x: 0, y: 0 }, { x: 16, y: 32 }] }],
      palette: { swatches: [{ hex: '#ffcc88', role: 'dominant' }] },
      critiqueSuggestions: [{ op: 'fix', label: '光斑', severity: 'low', bbox: [0, 0, 64, 128] }],
    };
    const prompt = {
      positivePrompt: '雾中的灯塔', negativePrompt: 'heavy rain',
      model: '测试模型', loras: [{ name: '测试风格', strengthModel: 0.5 }],
      sampler: 'euler', scheduler: 'simple', steps: 20, cfg: 1.5, guidance: 3.5, seed: 42, shift: 2,
      note: '本轮保留灯塔', advanceRound: true, clearSourceParams: true,
    };
    const cases = [
      { tool: open, args: { mode: 'critique' }, invalid: { mode: 'other' }, snippet: 'DSH 左侧栏' },
      { tool: push, args: draft, invalid: { vectors: [{ ...draft.vectors[0], to: ['0', 32] }] }, snippet: '雾中的海边' },
      { tool: sync, args: prompt, invalid: { ...prompt, steps: '20' }, snippet: '雾中的海边' },
      { tool: read, args: { includeImage: true }, invalid: { includeImage: 'true' }, snippet: '可直接用文件读取工具查看' },
    ];
    const revisions = [];
    for (const { tool, args, invalid, snippet } of cases) {
      expect(tool.timeoutMs).toBe(60_000);
      const schema = z.fromJSONSchema(tool.parameters);
      expect(schema.safeParse(args).success).toBe(true);
      expect(schema.safeParse(invalid).success).toBe(false);
      await expect(tool.execute(invalid)).rejects.toThrow('画板工具参数无效');
      const output = await tool.execute(args);
      expect(z.fromJSONSchema(tool.output.schema).safeParse(output).success).toBe(true);
      expect(tool.output.render(args, output)).toEqual([{ type: 'text', text: expect.stringContaining(snippet) }]);
      revisions.push(output.revision);
      if (tool === push) {
        expect(new StateStore(fixture).state.document.critique.suggestions?.[0]).toMatchObject({
          op: 'fix', label: '光斑', severity: 'low', actualBbox: [0, 0, 64, 128],
        });
      }
    }
    expect(revisions).toEqual([1, 2, 3, 3]);
    const shortVector = { vectors: [{ ...draft.vectors[0], to: [0] }] };
    expect(z.fromJSONSchema(push.parameters).safeParse(shortVector).success).toBe(true);
    await expect(push.execute(shortVector)).rejects.toThrow('画板工具参数无效');
    await expect(push.execute({ critiqueSuggestions: [{ ...draft.critiqueSuggestions[0], bbox: [0, 0, 64] }] }))
      .rejects.toThrow('critiqueSuggestions.0.bbox');
    await expect(push.execute({ palette: { swatches: [{ ...draft.palette.swatches[0], hex: '#FG1234' }] } }))
      .rejects.toThrow('palette.swatches.0.hex');
    expect(push.parameters).toMatchObject({ properties: { elements: { items: { properties: {
      rotation: { type: 'number', description: expect.stringContaining('rotation in degrees') },
    } } } } });
    await expect(push.execute({ elements: [{ ...draft.elements[0], rotation: 181 }] }))
      .rejects.toThrow('elements.0.rotation');
    await expect(push.execute({ elements: [{ ...draft.elements[0], strength: 2.01 }] }))
      .rejects.toThrow('elements.0.strength');
    await expect(push.execute({ extra: true })).rejects.toThrow('画板工具参数无效');
    await expect(sync.execute({ positivePrompt: '  ' })).rejects.toThrow('画板工具参数无效');
    const store = new StateStore(fixture);
    expect(store.state.document.promptProfile).toEqual(draft.promptProfile);
    expect(store.state.document.draftElements[0]).toMatchObject(draft.elements[0]);
    expect(store.state.document.palette?.swatches).toEqual([{ hex: '#FFCC88', role: 'dominant' }]);
    expect(store.state.document.critique.suggestions).toBeUndefined();
    const { note, advanceRound: _advanceRound, clearSourceParams: _clearSourceParams, ...params } = prompt;
    expect(store.state.document.critique.sourceContext).toMatchObject(params);
    expect(store.state.document.critique.round).toBe(2);
    const { text } = await read.execute({});
    for (const path of [store.statePath, store.contextPath, store.mossPath, store.regionalPath]) expect(text).toContain(path);
    expect(text).toContain(note);
    runtime.close();
  });

  it.each(['zh', 'en'] as const)('提示 %s 用户检查未落盘的 MOSS 校验结果', async locale => {
    const store = new StateStore(fixture);
    store.sync({ document: { ...store.state.document, locale } }, '测试');
    store.pushDraft({ outputIntent: 'moss-layout-json', canvas: { width: 1001, height: 1001 },
      elements: [{ bbox: [0, 0, 64, 64], label: '主体' }] });
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    try {
      const read = runtime.tools.find(tool => tool.name === 'get_board_state')!;
      const { text } = await read.execute({});
      expect(text).toContain(locale === 'zh' ? '尚未落盘，请查看 MOSS 校验结果' : '(not written, see MOSS validation)');
    } finally {
      runtime.close();
    }
  });

  it('列出三个 PNG 的落盘路径并提示过期图像', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const imageDataUrl = `data:image/png;base64,${png}`;
    const store = new StateStore(fixture);
    const { document } = store.state;
    store.sync({
      document: {
        ...document,
        critique: { ...document.critique, targetImageDataUrl: imageDataUrl },
        references: [{ id: 'reference', code: 'A', name: '参考.png', naturalWidth: 1, naturalHeight: 1, imageDataUrl }],
      },
      annotatedPngBase64: png, referenceSheetPngBase64: png, submitted: true,
    }, '测试');
    const submitted = store.state.document;
    store.sync({
      document: { ...submitted, references: [{ ...submitted.references![0], name: '新参考.png' }] },
    }, '测试');
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    const [, read] = runtime.tools;
    const { text } = await read.execute({});
    for (const path of [store.pngPath, store.targetPath, store.referenceSheetPath]) expect(text).toContain(path);
    expect(text).toContain('标注图尚未反映最新画板变更');
    expect(text).toContain('参考拼版尚未反映最新素材取用');
    expect(text).toContain('最近提交');
    runtime.close();
  });

  it.each([
    { locale: 'zh', sketch: '纯净草图控制图（ControlNet）：', mask: '纯净遮罩图（Inpaint / Regional Mask）：',
      staleSketch: '纯净草图控制图已过时。', staleMask: '纯净遮罩图已过时。' },
    { locale: 'en', sketch: 'Clean sketch control map (ControlNet): ', mask: 'Clean mask map (Inpaint / Regional Mask): ',
      staleSketch: 'The clean sketch control map is out of date.', staleMask: 'The clean mask map is out of date.' },
  ] as const)('在 DSH 中以文本列出控制图路径和过期提示（$locale）', async ({ locale, sketch, mask, staleSketch, staleMask }) => {
    const store = new StateStore(fixture);
    const { document } = store.pushDraft({
      elements: [{ label: 'Subject', bbox: [8, 8, 88, 88] }],
      sketches: [{ points: [{ x: 10, y: 10 }, { x: 100, y: 100 }] }],
    });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    store.sync({ document: { ...document, locale }, sketchControlPngBase64: control, maskControlPngBase64: control }, '测试');
    store.pushDraft({ sketches: [{ kind: 'contour', points: [{ x: 10, y: 10 }, { x: 120, y: 10 }, { x: 120, y: 140 }, { x: 10, y: 10 }] }] });
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    try {
      const [, read] = runtime.tools;
      for (const includeImage of [true, false]) {
        const args = { includeImage };
        const output = await read.execute(args);
        expect(read.output.render(args, output)).toEqual([{ type: 'text', text: output.text }]);
        for (const line of [`- ${sketch}${store.sketchControlPath}`, `- ${mask}${store.maskControlPath}`, staleSketch, staleMask]) {
          expect(output.text).toContain(line);
        }
      }
    } finally {
      runtime.close();
    }
  });

  it.each(['zh', 'en'] as const)('启动时为旧区域项目补写工作流并通过 DSH 暴露路径（%s）', async locale => {
    const oldStore = new StateStore(fixture);
    const { document, revision } = oldStore.pushDraft({ outputIntent: 'regional-area',
      elements: [{ label: 'Region', caption: 'clouds', bbox: [0, 0, 64, 64] }],
    });
    writeFileSync(oldStore.statePath, JSON.stringify({ ...oldStore.state, document: { ...document, locale } }));
    rmSync(oldStore.comfyWorkflowPath);
    const original = readFileSync(oldStore.statePath, 'utf8');
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    try {
      expect(readFileSync(oldStore.comfyWorkflowPath, 'utf8')).toContain('ConditioningSetArea');
      expect(readFileSync(oldStore.statePath, 'utf8')).toBe(original);
      const { text, revision: readRevision } = await runtime.tools[1].execute({ includeImage: false });
      expect(readRevision).toBe(revision);
      expect(text).toContain(locale === 'zh'
        ? `ComfyUI 原生区域工作流：${oldStore.comfyWorkflowPath}`
        : `Native ComfyUI Regional Workflow: ${oldStore.comfyWorkflowPath}`);
    } finally {
      runtime.close();
    }
  });

  it('summarizes the saved English board and lists file paths in English', async () => {
    const runtime = createDshRuntime({ dataDir: fixture, htmlPath: 'index.html' });
    const store = new StateStore(fixture);
    store.sync({ document: { ...store.state.document, locale: 'en' } }, 'test');
    const [open, read, push] = runtime.tools;
    try {
      await push.execute({ summary: { caption: 'Lighthouse at dusk' } });
      const { text: summary } = await open.execute({});
      expect(summary).toContain('Board revision');
      expect(summary).toContain('DSH sidebar');
      const { text } = await read.execute({});
      expect(text).toContain('Lighthouse at dusk');
      expect(text).toContain('Saved files');
      expect(text).toContain(`Semantic context: ${store.contextPath}`);
      expect(text).not.toMatch(/\p{Script=Han}/u);
    } finally {
      runtime.close();
    }
  });

  it('注册并释放 Host 路由、工作流 Skill 与原生工具', async () => {
    const skillDir = join(fixture, 'skills', 'atelier-board-workflow');
    mkdirSync(skillDir, { recursive: true });
    copyFileSync(resolve('docs/SKILL_TEMPLATE.md'), join(skillDir, 'SKILL.md'));
    // 用真实 Host 源码与运行内核生成内存包，使测试无需预先构建发布产物。
    const { outputFiles: [host] } = await build({
      entryPoints: [join(pluginRoot, 'lib', 'index.js')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      write: false,
      define: { 'import.meta.url': JSON.stringify(pathToFileURL(join(fixture, 'lib', 'index.js')).href) },
      plugins: [{
        name: 'dsh-runtime-fixture',
        setup(builder) {
          builder.onResolve({ filter: /^\.\/runtime\.mjs$/ }, () => ({ path: resolve('server/dsh-runtime.ts') }));
        },
      }],
    });
    const url = `data:text/javascript;base64,${Buffer.from(host.contents).toString('base64')}`;
    const { name, inject, apply } = await import(/* @vite-ignore */ url);
    expect(name).toBe('atelier-board');
    expect(inject).toEqual(['webServer', 'skills', 'tools']);
    const disposers: Array<() => void> = [];
    const dispose = vi.fn();
    const ctx = {
      effect: (setup: () => () => void) => { disposers.push(setup()); },
      webServer: { register: vi.fn((_route: unknown) => dispose) },
      skills: { registerProvider: vi.fn((_factory: () => { list(): Promise<unknown[]>; get(candidate: unknown): Promise<unknown> }) => dispose) },
      tools: { register: vi.fn((_tool: unknown) => dispose) },
    };
    apply(ctx, { dataDir: join(fixture, 'data') });
    expect(ctx.webServer.register).toHaveBeenCalledWith({
      kind: 'prefix', path: '/atelier-board', handler: expect.any(Function),
    });
    expect(ctx.tools.register.mock.calls.map(([tool]) => tool)).toEqual([
      'open_atelier_board', 'get_board_state', 'push_draft_to_board', 'sync_prompt_to_board',
    ].map(name => expect.objectContaining({ name })));
    const provider = ctx.skills.registerProvider.mock.calls[0][0]();
    const candidates = await provider.list();
    expect(candidates).toEqual([expect.objectContaining({
      name: 'atelier-board-workflow', rank: 600, source: 'bundled', provider: 'atelier-board',
      invocation: { modelInvocable: true, userInvocable: true },
    })]);
    await expect(provider.get(candidates[0])).resolves.toMatchObject({
      content: expect.stringContaining('# Atelier Board — Universal Agent Workflow Skill'),
    });
    for (const cleanup of disposers.reverse()) cleanup();
    expect(dispose).toHaveBeenCalledTimes(6);
  });

  it('加载浏览器模块并仅将同源画板 iframe 的提交带入 DSH 输入框', async () => {
    const frame = { postMessage: vi.fn() };
    const origin = 'http://127.0.0.1:4173';
    const ref = { current: { contentWindow: frame } };
    const hooks: Array<() => void> = [];
    const react = {
      createElement: (tag: string, props: object) => ({ tag, props }),
      useRef: () => ref,
      useState: (setup: () => string) => [setup()],
      useEffect: (setup: () => () => void) => { hooks.push(setup()); },
    };
    const load = vi.fn((_module: { id: string; factory: (require: (module: string) => unknown) => unknown }) => undefined);
    const window = {
      __ModuleLoader__: { load }, location: { origin }, navigator: { language: 'en-US' },
      addEventListener: vi.fn((_event: string, _listener: (event: object) => Promise<void> | undefined) => undefined),
      removeEventListener: vi.fn(),
    };
    const reportError = vi.fn();
    runInNewContext(readFileSync(join(pluginRoot, 'lib', 'client.js'), 'utf8'), { window, console: { error: reportError } });
    const [module] = load.mock.calls[0];
    expect(module.id).toBe('dsh-atelier-board');
    const plugin = module.factory(() => react) as {
      isPlugin: boolean;
      inject: string[];
      apply(ctx: unknown): void;
    };
    expect(plugin.isPlugin).toBe(true);
    expect(plugin.inject).toEqual(['slots', 'uiWorkspace']);
    const register = vi.fn((_slot: object, _component: () => unknown) => undefined);
    const startSession = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const localeOn = vi.fn((_event: string, _listener: (value: { active: string }) => void) => undefined);
    plugin.apply({
      inject: (_services: string[], setup: (ctx: unknown) => void) => setup({
        locale: { getSnapshot: () => ({ active: 'zh' }) }, on: localeOn,
      }),
      slots: { register, inject: (_name: string, setup: () => void) => setup() },
      uiWorkspace: { startSession },
    });
    expect(register).toHaveBeenCalledWith({
      name: 'sidebar.panellist', id: 'atelier-board', order: 7, label: expect.any(Function),
    }, expect.any(Function));
    expect(register).toHaveBeenCalledWith({ name: 'main', key: 'atelier-board' }, expect.any(Function));
    const [, panel] = register.mock.calls[1];
    expect(panel()).toMatchObject({
      tag: 'iframe', props: { src: '/atelier-board/?lang=zh', title: 'Atelier Board' },
    });
    const [[localeEvent, onLocale]] = localeOn.mock.calls;
    expect(localeEvent).toBe('locale/change');
    onLocale({ active: 'ko-KR' });
    expect(frame.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'atelier-board:locale', lang: 'ko-kr' }, origin);
    frame.postMessage.mockClear();
    onLocale({ active: 'en' });
    expect(frame.postMessage).toHaveBeenCalledExactlyOnceWith({ type: 'atelier-board:locale', lang: 'en' }, origin);
    const [, onMessage] = window.addEventListener.mock.calls[0];
    const data = { type: 'atelier-board:submit', revision: 1, prompt: '请调用 get_board_state 读取画板' };
    await onMessage({ origin: 'https://other.example', source: frame, data });
    await onMessage({ origin, source: {}, data });
    expect(startSession).not.toHaveBeenCalled();
    const submit = (revision: number) => onMessage({ origin, source: frame, data: { ...data, revision } });
    let finish!: () => void;
    startSession.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const first = submit(1);
    const duplicate = submit(1);
    const next = submit(2);
    await Promise.resolve();
    expect(startSession).toHaveBeenCalledExactlyOnceWith(undefined, { prompt: data.prompt });
    finish();
    await Promise.all([first, duplicate, next]);
    expect(startSession).toHaveBeenCalledTimes(2);

    startSession.mockRejectedValueOnce(new Error('暂时失败'));
    await submit(3);
    await submit(3);
    await submit(2);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(startSession).toHaveBeenCalledTimes(4);
    hooks[0]();
    onLocale({ active: 'zh' });
    expect(frame.postMessage).toHaveBeenCalledTimes(1);
    expect(window.removeEventListener).toHaveBeenCalledWith('message', onMessage);
  });
});
