import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { version } from '../../package.json';
import { UNCHANGED_IMAGE_REF } from '../../src/adapters/port';
import type { CritiqueItem } from '../../src/core/schema';
import { createMcpServer } from '../mcp-server';
import { toDshJsonSchema } from '../dsh-runtime';
import { StateStore, syncPromptDescription } from '../state-store';
import { fixturePng } from './png-fixture';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const referenceSheetPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const mib = 1024 * 1024;
const bridgeUrl = 'http://127.0.0.1:4173';
const references = [
  { id: 'background', code: 'A', name: '背景.png', naturalWidth: 1, naturalHeight: 1, imageDataUrl: `data:image/png;base64,${png}` },
  { id: 'portrait', code: 'B', name: '角色.jpg', naturalWidth: 1, naturalHeight: 1, imageDataUrl: 'data:image/jpeg;base64,AA==' },
];

async function expectVectorEndpointSchema(client: Client) {
  const { tools } = await client.listTools();
  const draft = tools.find(({ name }) => name === 'push_draft_to_board');
  for (const endpoint of ['from', 'to']) {
    const path = `properties.vectors.items.properties.${endpoint}`;
    expect(draft?.inputSchema).toHaveProperty(path, expect.objectContaining({
      type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' },
      description: expect.stringContaining('top-left origin'),
    }));
    expect(draft?.inputSchema).not.toHaveProperty(`${path}.prefixItems`);
  }
}

const businessTools = ['get_board_state', 'open_atelier_board', 'push_draft_to_board', 'sync_prompt_to_board'];

it('独立桥接拒绝显式端口 0', () => {
  const child = spawnSync(process.execPath, ['--import', 'tsx', 'server/mcp-server.ts', '--bridge-only', '--http-port=0'],
    { encoding: 'utf8', timeout: 5000 });
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('--bridge-only cannot be used with --http-port=0');
});

async function expectBusinessToolsOnly(client: Client) {
  const { tools } = await client.listTools();
  expect(tools.map(({ name }) => name).sort()).toEqual(businessTools);
  expect(tools.find(({ name }) => name === 'open_atelier_board')?._meta).toBeUndefined();
  expect(tools.find(({ name }) => name === 'sync_prompt_to_board')?.description).toBe(syncPromptDescription);
  expect(tools.find(({ name }) => name === 'get_board_state')?.annotations?.readOnlyHint).toBe(true);
  expect(client.getServerCapabilities()?.resources).toBeUndefined();
  expect(client.getServerVersion()).toEqual({ name: 'atelier-board', version });
}

it.runIf(process.env.ATELIER_BOARD_SMOKE_STDIO === '1').each([true, false])('打包产物通过 stdio 公布标准端点数组（应用端工具：%s）', async registerAppTools => {
  const root = resolve('work_temp');
  mkdirSync(root, { recursive: true });
  const fixture = mkdtempSync(join(root, 'mcp-stdio-tests-'));
  const client = new Client({ name: 'atelier-stdio-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [process.env.ATELIER_BOARD_SMOKE_SERVER ?? resolve('release', 'atelier-board-v' + version, 'server/dist/mcp-server.mjs'), '--http-port', '0', '--data-dir', fixture,
      ...registerAppTools ? [] : ['--no-app-tools']],
  });
  try {
    await client.connect(transport);
    await expectVectorEndpointSchema(client);
    if (!registerAppTools) await expectBusinessToolsOnly(client);
  } finally {
    try { await client.close(); }
    finally { rmSync(fixture, { force: true, recursive: true }); }
  }
});

describe('画板 MCP 下行协议', () => {
  let store: StateStore;
  let client: Client;
  let server: ReturnType<typeof createMcpServer>;

  let testRoot: string;

  beforeAll(() => {
    const root = resolve('work_temp');
    mkdirSync(root, { recursive: true });
    testRoot = mkdtempSync(join(root, 'mcp-server-tests-'));
  });

  afterAll(() => {
    rmSync(testRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const directory = mkdtempSync(join(testRoot, 'fixture-'));
    store = new StateStore(directory);
    server = createMcpServer(store, join(directory, 'app.html'), bridgeUrl);
    client = new Client({ name: 'atelier-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client?.close();
    await server?.close();
    if (store) rmSync(store.dataDir, { recursive: true, force: true });
  });

  it('韩文画板可通过 MCP 写入自定义提示词语言', async () => {
    store.sync({ document: { ...store.state.document, locale: 'ko' } }, 'test');
    const promptProfile = { targetModel: 'auto', promptLanguage: 'custom', customPromptLanguage: '한국어' };
    const result = await client.callTool({ name: 'push_draft_to_board', arguments: { promptProfile } });
    expect(store.state.document).toMatchObject({ locale: 'ko', promptProfile });
    expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining('한국어') }]);
    const files = await client.callTool({ name: 'get_board_state', arguments: {} });
    expect(files.content).toMatchObject([{ type: 'text', text: expect.stringContaining('저장된 파일') }]);
  });

  it('通过 MCP 回写区域构图和中文提示词并返回历史条数', async () => {
    const push = await client.callTool({ name: 'push_draft_to_board', arguments: {
      outputIntent: 'regional-area',
      promptProfile: { targetModel: 'custom', customModel: '海岸模型', promptLanguage: 'zh' },
      elements: [{ kind: 'region', label: '灯塔', caption: '雾中的灯塔', bbox: [0, 0, 64, 128], strength: 1.25 }],
    } });
    expect(push.content).toMatchObject([{ type: 'text', text: expect.stringContaining('海岸模型') }]);
    expect(push.content).toMatchObject([{ type: 'text', text: expect.stringContaining('strength=1.25') }]);
    expect(push.structuredContent).toMatchObject({ document: { critique: { historyCount: 0 } } });
    await client.callTool({ name: 'open_atelier_board', arguments: { mode: 'critique' } });
    const sync = await client.callTool({ name: 'sync_prompt_to_board', arguments: { positivePrompt: '暮色中的灯塔' } });
    expect(sync.content).toMatchObject([{ type: 'text', text: expect.stringContaining('暮色中的灯塔') }]);
    expect(sync.structuredContent).toMatchObject({ document: { critique: { historyCount: 1 } } });
  });

  it.each([
    { readTool: 'get_board_state', locale: 'zh', placementNotice: '基于较早布局' },
    { readTool: 'open_atelier_board', locale: 'en', placementNotice: 'based on an older layout' },
  ] as const)('$readTool 读取后的应用端拖动会阻止旧 MOSS 覆盖', async ({ readTool, locale, placementNotice }) => {
    const seed = store.state.document;
    const { document, revision } = store.sync({ document: { ...seed, locale, draftElements: [
      { id: 'box', kind: 'subject', label: 'Subject', caption: '', bbox: [0, 0, 32, 32], zIndex: 0, locked: false },
    ] } }, 'app');
    const read = await client.callTool({ name: readTool, arguments: readTool === 'get_board_state' ? { includeImage: false } : {} });
    if (readTool === 'get_board_state') {
      expect(read.content).toMatchObject([{ text: expect.stringContaining('布局版本：1') }]);
    } else {
      expect(read.structuredContent).toMatchObject({ layoutRevision: 1 });
    }
    const movedElements = [{ ...document.draftElements[0], bbox: [64, 48, 112, 96] }];
    const move = await client.callTool({ name: 'app_sync_state', arguments: {
      document: { ...document, draftElements: movedElements }, baseRevision: revision,
    } });
    expect(move.structuredContent).toMatchObject({ revision: revision + 1, layoutRevision: 2 });
    const poll = await client.callTool({ name: 'app_get_state', arguments: { knownRevision: revision + 1 } });
    expect(poll.structuredContent).toMatchObject({ layoutRevision: 2 });

    const suggestions = await client.callTool({ name: 'push_draft_to_board', arguments: {
      keepMode: true, critiqueSuggestions: [{ op: 'fix', label: 'Subject', bbox: [0, 0, 32, 32] }],
    } });
    expect(suggestions.structuredContent).toMatchObject({ layoutRevision: 2, staleSuggestionsBasedOnOldLayout: true });
    const notice = locale === 'en' ? 'with an earlier layout preview attached.' : '并附带旧版构图对照。';
    expect(suggestions.content).toMatchObject([{ text: expect.stringContaining(notice) }]);
    const appState = await client.callTool({ name: 'app_get_state', arguments: {} });
    const older = { layoutRevision: 1, mode: 'draft', boxes: [{ id: 'box', bbox: [0, 0, 32, 32] }] };
    expect(appState.structuredContent).toMatchObject({ document: {
      draftElements: movedElements,
      critique: { suggestionsMeta: { basedOnLayoutRevision: 1, basedOnLayout: older } },
    } });

    const positivePrompt = JSON.stringify({ width: 128, height: 192, items: [{ label: 'Old layout', bbox: [0, 0, 16, 16] }] });
    const stale = await client.callTool({ name: 'sync_prompt_to_board', arguments: { positivePrompt } });
    expect(stale.structuredContent).toMatchObject({ layoutRevision: 2, staleBasedOnOldLayout: true });
    expect(stale.content).toMatchObject([{ text: expect.stringContaining(placementNotice) }]);
    expect(store.state.document.draftElements).toEqual(movedElements);
    expect(store.state.document.critique.sourceContext).toMatchObject({ basedOnOlderLayout: true, positivePrompt, basedOnLayout: older });

    const fresh = await client.callTool({ name: 'sync_prompt_to_board', arguments: {
      positivePrompt, basedOnLayoutRevision: 2, advanceRound: true,
    } });
    expect(fresh.structuredContent).toMatchObject({ layoutRevision: 3 });
    expect(fresh.structuredContent).not.toHaveProperty('staleBasedOnOldLayout');
    expect(fresh.structuredContent).not.toHaveProperty('staleSuggestionsBasedOnOldLayout');
    expect(fresh.content).toMatchObject([{ text: expect.not.stringContaining(placementNotice) }]);
    expect(store.state.document.draftElements[0].label).toBe('Old layout');
  });

  it('uses the saved English locale for semantic context and file paths', async () => {
    store.sync({ document: { ...store.state.document, locale: 'en' }, annotatedPngBase64: png }, 'test');
    const { locale: _locale, ...legacyBoard } = store.state.document;
    store.sync({ document: legacyBoard }, 'legacy-client');
    store.pushDraft({ summary: { caption: 'Lighthouse at dusk' } });
    store.syncPromptFromAgent({ positivePrompt: 'Lighthouse at dusk', note: 'Preserve the light' });
    expect(new StateStore(store.dataDir).state.document.locale).toBe('en');
    const result = await client.callTool({ name: 'get_board_state', arguments: { includeImage: false } });
    expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining('Lighthouse at dusk') }]);
    expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining(`Semantic context: ${store.contextPath}`) }]);
    expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining(`Latest annotated image: ${store.pngPath}`) }]);
    expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining('AI revision note: Preserve the light') }]);
    expect(JSON.stringify(result.content)).not.toMatch(/\p{Script=Han}/u);
  });

  it('禁用应用端工具时只暴露四项业务能力与浏览器地址', async () => {
    const standalone = createMcpServer(store, '', bridgeUrl, { registerAppTools: false });
    const stdioClient = new Client({ name: 'stdio', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await standalone.connect(serverTransport);
      await stdioClient.connect(clientTransport);
      await expectBusinessToolsOnly(stdioClient);
      const open = await stdioClient.callTool({ name: 'open_atelier_board' });
      expect(open.structuredContent).toMatchObject({ bridgeUrl });
    } finally {
      await stdioClient.close();
      await standalone.close();
    }
  });

  it('桥接端口被占用时为禁用应用端工具的宿主分配可访问的端口', async () => {
    const occupied = createServer();
    await new Promise<void>((resolve, reject) => {
      occupied.once('error', reject);
      occupied.listen(0, '127.0.0.1', resolve);
    });
    const address = occupied.address();
    if (!address || typeof address === 'string') throw new Error('测试服务器未监听 TCP');
    const stdioClient = new Client({ name: 'bridge-fallback', version: '1.0.0' });
    try {
      await stdioClient.connect(new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', resolve('server/mcp-server.ts'), '--no-app-tools',
          '--http-port', String(address.port), '--data-dir', store.dataDir],
      }));
      const result = await stdioClient.callTool({ name: 'open_atelier_board' });
      const { bridgeUrl } = (result.structuredContent ?? {}) as { bridgeUrl?: string };
      const url = new URL('/api/health', bridgeUrl);
      expect(Number(url.port)).toBeGreaterThan(0);
      expect(Number(url.port)).not.toBe(address.port);
      expect((await fetch(url)).status).toBe(200);
    } finally {
      try { await stdioClient.close(); }
      finally { await new Promise<void>(resolve => occupied.close(() => resolve())); }
    }
  }, 10_000);

  it('新用户目录没有存档时沿用工作目录中的旧存档', async () => {
    const legacy = new StateStore(join(store.dataDir, '.atelier-board-data'));
    legacy.pushDraft({ summary: { caption: '旧版画板内容' } });
    const userHome = join(store.dataDir, 'user');
    const stdioClient = new Client({ name: 'legacy-data-dir', version: '1.0.0' });
    try {
      await stdioClient.connect(new StdioClientTransport({
        command: process.execPath,
        args: ['--import', 'tsx', resolve('server/mcp-server.ts'), '--http-port=0'],
        cwd: store.dataDir,
        env: { ATELIER_BOARD_DATA_DIR: '', LOCALAPPDATA: userHome, HOME: userHome, XDG_DATA_HOME: userHome },
      }));
      const result = await stdioClient.callTool({ name: 'get_board_state' });
      expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining('旧版画板内容') }]);
      expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining(legacy.statePath) }]);
    } finally {
      await stdioClient.close();
    }
  }, 10_000);

  it('同时公布 Antigravity 与 Codex 的画板入口', async () => {
    const { tools } = await client.listTools();
    const open = tools.find(({ name }) => name === 'open_atelier_board');
    expect(open?._meta).toMatchObject({
      ui: { resourceUri: 'ui://atelier-board/app.html' },
      'ui/resourceUri': 'ui://atelier-board/app.html',
      'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane' }, { type: 'global' }] },
      'openai/ui': {
        entrypoints: [{ type: 'global' }, { type: 'thread' }],
      },
    });
    expect(tools.filter(tool => !tool.name.startsWith('app_')).map(tool => tool.name).sort()).toEqual([
      'get_board_state', 'open_atelier_board', 'push_draft_to_board', 'sync_prompt_to_board',
    ]);
    for (const tool of tools) {
      if (tool.name !== 'open_atelier_board') expect(tool._meta?.ui ?? {}).not.toHaveProperty('resourceUri');
      expect(() => toDshJsonSchema(tool.inputSchema, tool.name)).not.toThrow();
    }
    for (const tool of tools.filter(({ name }) => name.startsWith('app_'))) {
      expect(tool._meta).toMatchObject({ ui: { visibility: ['app'] } });
    }
    const invalidHashes = await client.callTool({ name: 'app_get_state', arguments: {
      knownReferenceHashes: { background: 42 },
    } });
    expect(invalidHashes.isError).toBe(true);
  });

  it.each(['zh', 'en'] as const)('提示 %s 用户检查未落盘的 MOSS 校验结果', async locale => {
    store.sync({ document: { ...store.state.document, locale } }, '测试');
    store.pushDraft({ outputIntent: 'moss-layout-json', canvas: { width: 1001, height: 1001 },
      elements: [{ bbox: [0, 0, 64, 64], label: '主体' }] });
    const result = await client.callTool({ name: 'get_board_state', arguments: { includeImage: false } });
    expect(result.content).toMatchObject([{ type: 'text', text: expect.stringContaining(locale === 'zh'
      ? '尚未落盘，请查看 MOSS 校验结果' : '(not written, see MOSS validation)') }]);
  });

  function seedImages() {
    const document = { ...store.state.document, mode: 'critique' };
    const imageDataUrl = 'data:image/jpeg;base64,AA==';
    const targetImageDataUrl = `data:image/png;base64,${png}`;
    store.sync({ document: { ...document, critique: { ...document.critique, strategy: 'iterative-restore', imageDataUrl, targetImageDataUrl } },
      annotatedPngBase64: png }, 'test');
    return { imageDataUrl, targetImageDataUrl };
  }

  function seedReferenceSheet() {
    store.sync({
      document: { ...store.state.document, references },
      annotatedPngBase64: png, referenceSheetPngBase64: referenceSheetPng,
    }, 'test');
  }

  it('按图像哈希独立去重，并在版本相同时继续返回桥接地址', async () => {
    const { imageDataUrl, targetImageDataUrl } = seedImages();
    const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
    const initial = await client.callTool({ name: 'app_get_state', arguments: {} });
    expect(initial.structuredContent).toMatchObject({
      revision: 1, bridgeUrl, imageHash: hash(imageDataUrl), targetImageHash: hash(targetImageDataUrl),
      document: { critique: { imageDataUrl, targetImageDataUrl } },
    });
    const partial = await client.callTool({ name: 'app_get_state', arguments: {
      knownImageHash: hash(imageDataUrl), knownTargetImageHash: '0000000000000000',
    } });
    expect(partial.structuredContent).toMatchObject({
      document: { critique: { imageDataUrl: UNCHANGED_IMAGE_REF, targetImageDataUrl } },
    });
    const both = await client.callTool({ name: 'app_get_state', arguments: {
      knownImageHash: hash(imageDataUrl), knownTargetImageHash: hash(targetImageDataUrl),
    } });
    expect(both.structuredContent).toMatchObject({
      document: { critique: { imageDataUrl: UNCHANGED_IMAGE_REF, targetImageDataUrl: UNCHANGED_IMAGE_REF } },
    });
    const unchanged = await client.callTool({ name: 'app_get_state', arguments: { knownRevision: 1 } });
    expect(unchanged.structuredContent).toMatchObject({ revision: 1, bridgeUrl });
    expect(unchanged.structuredContent).not.toHaveProperty('document');
    expect(store.state.document.critique).toMatchObject({ imageDataUrl, targetImageDataUrl });

    const document = store.state.document;
    const replacement = 'data:image/jpeg;base64,AQ==';
    store.sync({ document: { ...document, critique: { ...document.critique, imageDataUrl: replacement } } }, 'test');
    const updated = await client.callTool({ name: 'app_get_state', arguments: {
      knownRevision: 1, knownImageHash: hash(imageDataUrl), knownTargetImageHash: hash(targetImageDataUrl),
    } });
    expect(updated.structuredContent).toMatchObject({
      revision: 2, imageHash: hash(replacement), targetImageHash: hash(targetImageDataUrl),
      document: { critique: { imageDataUrl: replacement, targetImageDataUrl: UNCHANGED_IMAGE_REF } },
    });
  });

  it('按素材 ID 与短哈希独立去重下行参考图', async () => {
    seedReferenceSheet();
    const referenceHashes = Object.fromEntries(references.map(({ id, imageDataUrl }) => [
      id, createHash('sha256').update(imageDataUrl).digest('hex').slice(0, 16),
    ]));
    const initial = await client.callTool({ name: 'app_get_state', arguments: {} });
    expect(initial.structuredContent).toMatchObject({
      referenceHashes, referenceSheetStale: false, document: { references },
    });
    const replacement = { ...references[1], imageDataUrl: 'data:image/jpeg;base64,AQ==' };
    const document = { ...store.state.document, references: [references[0], replacement] };
    store.sync({ document }, 'test');
    const updated = await client.callTool({ name: 'app_get_state', arguments: {
      knownRevision: 1, knownReferenceHashes: referenceHashes,
    } });
    expect(updated.structuredContent).toMatchObject({
      revision: 2, annotatedPngStale: true, referenceSheetStale: true,
      referenceHashes: {
        [references[0].id]: referenceHashes[references[0].id],
        [replacement.id]: createHash('sha256').update(replacement.imageDataUrl).digest('hex').slice(0, 16),
      },
      document: { references: [{ ...references[0], imageDataUrl: UNCHANGED_IMAGE_REF }, replacement] },
    });
    const unchanged = await client.callTool({ name: 'app_get_state', arguments: { knownRevision: 2 } });
    expect(unchanged.structuredContent).toMatchObject({ revision: 2, annotatedPngStale: true, referenceSheetStale: true });
    expect(unchanged.structuredContent).not.toHaveProperty('document');
    expect(store.state.document.references).toEqual(document.references);
  });

  it('通过实时协议往返评审裁剪、无预设维度和多根源图箭头', async () => {
    seedReferenceSheet();
    const [asset] = references;
    const item: CritiqueItem = {
      id: 'crop', op: 'add', label: '袖口纹理', comment: '保留边缘线条', actualBbox: [20, 30, 200, 300], status: 'open',
      referenceAssetId: asset.id,
      reference: {
        assetId: asset.id, role: 'none', visible: true, opacity: 0.6, cropBbox: [0, 0, 0.5, 0.75],
        sourceVectors: [
          { kind: 'light', from: [0, 0], to: [0.8, 0.5], depthHint: 'toward-camera' },
          { kind: 'gaze', from: [0.8, 0.9], to: [0.1, 0.9], depthHint: 'away-from-camera' },
        ],
      },
    };
    const before = store.state.document;
    const wireReferences = [{ ...asset, imageDataUrl: UNCHANGED_IMAGE_REF }, references[1]];
    const sync = await client.callTool({ name: 'app_sync_state', arguments: {
      baseRevision: 1,
      document: { ...before, mode: 'critique', references: wireReferences, critique: { ...before.critique, items: [item] } },
    } });
    expect(sync.isError).toBeFalsy();
    expect(sync.structuredContent).toMatchObject({ revision: 2, annotatedPngStale: true, referenceSheetStale: true });

    const read = await client.callTool({ name: 'app_get_state', arguments: {
      knownRevision: 1,
      knownReferenceHashes: { [asset.id]: createHash('sha256').update(asset.imageDataUrl).digest('hex').slice(0, 16) },
    } });
    expect(read.structuredContent).toMatchObject({
      revision: 2, document: { mode: 'critique', references: wireReferences, critique: { items: [item] } },
    });

    const semantic = await client.callTool({ name: 'get_board_state', arguments: { includeImage: false } });
    const [{ text }] = semantic.content as Array<{ text: string }>;
    expect(text).toContain('袖口纹理 [参考 Ref A]');
    expect(text).toContain('挑刺项 #1 袖口纹理 [ADD] · 裁剪区：局部区');
    expect(text).toMatch(/源图箭头（主光来向）：.*冲向镜头/);
    expect(text).toMatch(/源图箭头（视线 \/ 朝向）：.*远离镜头/);
  });

  it('按顺序返回主画布标注图和多图参考拼版，允许只读取文字', async () => {
    seedReferenceSheet();
    const result = await client.callTool({ name: 'get_board_state', arguments: {} });
    expect(result.content).toEqual([
      expect.objectContaining({ type: 'text', text: expect.stringContaining(`- 多图参考拼版：${store.referenceSheetPath}`) }),
      expect.objectContaining({ type: 'text', text: expect.stringMatching(/图 1：主画布.*图 2：多图参考拼版/) }),
      { type: 'image', mimeType: 'image/png', data: png },
      { type: 'image', mimeType: 'image/png', data: referenceSheetPng },
    ]);
    const textOnly = await client.callTool({ name: 'get_board_state', arguments: { includeImage: false } });
    expect(textOnly.content).toEqual((result.content as unknown[]).slice(0, 1));
  });

  it.each([
    { locale: 'zh', sketch: '纯净草图控制图（ControlNet）：', mask: '纯净遮罩图（Inpaint / Regional Mask）：',
      staleSketch: '纯净草图控制图已过时。', staleMask: '纯净遮罩图已过时。' },
    { locale: 'en', sketch: 'Clean sketch control map (ControlNet): ', mask: 'Clean mask map (Inpaint / Regional Mask): ',
      staleSketch: 'The clean sketch control map is out of date.', staleMask: 'The clean mask map is out of date.' },
  ])('通过应用同步接收控制图，业务工具仅列出文件路径（$locale）', async ({ locale, sketch, mask, staleSketch, staleMask }) => {
    const { document } = store.pushDraft({
      elements: [{ label: 'Subject', bbox: [8, 8, 88, 88] }],
      sketches: [{ points: [{ x: 10, y: 10 }, { x: 100, y: 100 }] }],
    });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    const saved = await client.callTool({ name: 'app_sync_state', arguments: {
      document: { ...document, locale, references }, annotatedPngBase64: png, referenceSheetPngBase64: referenceSheetPng,
      sketchControlPngBase64: control, maskControlPngBase64: control,
      sketchControlOptions: { includeFlow: true }, maskControlOptions: { scope: 'all', includeClosedContours: true },
    } });
    expect(saved.isError).toBeUndefined();
    expect(saved.structuredContent).toMatchObject({
      sketchControlPngStale: false, maskControlPngStale: false, sketchControlPngSaved: true, maskControlPngSaved: true,
    });
    const initial = await client.callTool({ name: 'get_board_state', arguments: { includeImage: false } });
    expect(initial.content).toHaveLength(1);
    expect(initial.content).toMatchObject([{ type: 'text', text: expect.stringContaining(`- ${sketch}${store.sketchControlPath}`) }]);
    expect(initial.content).toMatchObject([{ type: 'text', text: expect.stringContaining(`- ${mask}${store.maskControlPath}`) }]);
    expect(JSON.stringify(initial.content)).not.toContain(staleSketch);
    expect(JSON.stringify(initial.content)).not.toContain(staleMask);

    await client.callTool({ name: 'push_draft_to_board', arguments: {
      sketches: [{ kind: 'contour', points: [{ x: 10, y: 10 }, { x: 120, y: 10 }, { x: 120, y: 140 }, { x: 10, y: 10 }] }],
    } });
    const poll = await client.callTool({ name: 'app_get_state', arguments: { knownRevision: store.state.revision } });
    expect(poll.structuredContent).toMatchObject({
      sketchControlPngStale: true, maskControlPngStale: true, sketchControlPngSaved: true, maskControlPngSaved: true,
    });
    const read = await client.callTool({ name: 'get_board_state', arguments: { includeImage: true } });
    const content = read.content as Array<{ type: string; text?: string; data?: string }>;
    for (const line of [`- ${sketch}${store.sketchControlPath}`, `- ${mask}${store.maskControlPath}`, staleSketch, staleMask]) {
      expect(content[0].text).toContain(line);
    }
    expect(content.filter(block => block.type === 'image').map(block => block.data)).toEqual([png, referenceSheetPng]);
  });

  it('读取双图期间同步新版本时，重新读取对应的语义稿和双图', async () => {
    seedReferenceSheet();
    const original = store.state;
    const readState = vi.spyOn(store, 'state', 'get');
    const update = new Promise<void>((resolve, reject) => {
      readState.mockImplementationOnce(() => {
        Promise.resolve().then(() => {
          store.sync({
            document: { ...original.document },
            annotatedPngBase64: referenceSheetPng, referenceSheetPngBase64: png,
          }, 'test');
        }).then(resolve, reject);
        return original;
      });
    });
    try {
      const [result] = await Promise.all([client.callTool({ name: 'get_board_state', arguments: {} }), update]);
      expect(store.state.revision).toBe(original.revision + 1);
      expect(result.content).toEqual([
        expect.objectContaining({ type: 'text', text: expect.stringContaining(`落盘文件（版本 ${original.revision + 1}）`) }),
        expect.objectContaining({ type: 'text' }),
        { type: 'image', mimeType: 'image/png', data: referenceSheetPng },
        { type: 'image', mimeType: 'image/png', data: png },
      ]);
    } finally {
      readState.mockRestore();
    }
  });

  it('复原策略按顺序内联目标原图、标注图和预算内的参考拼版', async () => {
    seedImages();
    seedReferenceSheet();
    const result = await client.callTool({ name: 'get_board_state', arguments: {} });
    expect(result.content).toEqual([
      expect.objectContaining({ type: 'text', text: expect.stringContaining(`- 多图参考拼版：${store.referenceSheetPath}`) }),
      expect.objectContaining({ type: 'text', text: expect.stringContaining('图 1：目标复原原图。图 2：本轮带框标注图。') }),
      { type: 'image', mimeType: 'image/png', data: png },
      { type: 'image', mimeType: 'image/png', data: png },
      { type: 'image', mimeType: 'image/png', data: referenceSheetPng },
    ]);
  });

  it.each(['超限', '读取失败'])('复原目标图%s时继续内联参考拼版并说明原因', async failure => {
    seedImages();
    seedReferenceSheet();
    if (failure === '超限') writeFileSync(store.targetPath, Buffer.alloc(3 * mib + 1));
    else unlinkSync(store.targetPath);
    const result = await client.callTool({ name: 'get_board_state', arguments: {} });
    const content = result.content as Array<{ type: string; text?: string; data?: string }>;
    expect(content.filter(block => block.type === 'image').map(block => block.data)).toEqual([png, referenceSheetPng]);
    const reason = failure === '超限' ? '单图 3 MiB 上限' : '读取失败（ENOENT）';
    expect(content.some(block => block.text?.includes(reason))).toBe(true);
  });

  it.each(['reference-remix', 'incremental', 'draft'] as const)('在 %s 下保留目标数据但仅返回标注图', async mode => {
    const { targetImageDataUrl } = seedImages();
    const document = store.state.document;
    if (mode === 'draft') store.setMode('draft');
    else store.sync({ document: { ...document, critique: {
      ...document.critique, strategy: mode, sourceContext: { source: 'manual', positivePrompt: 'poster' },
    } } }, 'test');
    const result = await client.callTool({ name: 'get_board_state', arguments: {} });
    expect(store.state.document.critique.targetImageDataUrl).toBe(targetImageDataUrl);
    expect(result.content).toEqual([
      expect.objectContaining({ type: 'text' }),
      { type: 'image', mimeType: 'image/png', data: png },
    ]);
    expect(JSON.stringify(result.content)).not.toContain('target-reference.png');
  });

  it('在工具列表中公开固定长度的标准 bbox 数组', async () => {
    const { tools } = await client.listTools();
    const draft = tools.find(({ name }) => name === 'push_draft_to_board');
    expect(draft?.inputSchema).toMatchObject({
      properties: {
        elements: {
          items: {
            properties: {
              bbox: {
                type: 'array', minItems: 4, maxItems: 4,
                items: { type: 'number' }, description: expect.stringContaining('top-left origin'),
              },
            },
          },
        },
      },
    });
    expect(draft?.inputSchema).not.toHaveProperty('properties.elements.items.properties.bbox.prefixItems');
  });

  it('在工具列表中公开固定长度的标准端点数组', async () => {
    await expectVectorEndpointSchema(client);
  });

  it('推送摄影、朝向、锚定矢量和草图，并返回语义稿与草图计数', async () => {
    const push = await client.callTool({ name: 'push_draft_to_board', arguments: {
      camera: { lens: 'telephoto', focusElementIndex: 1, horizon: { enabled: true, y: 0.4, vanishingPointX: 0.7 } },
      elements: [{ label: '灯塔', bbox: [0, 0, 64, 128], facingYaw: 45 }],
      vectors: [{ label: '晨光', kind: 'light', from: [0, 0], to: [16, 32], toElementIndex: 1, lightQuality: 'soft' }],
      sketches: [{ label: '海岸动线', points: [{ x: 0, y: 0 }, { x: 16, y: 32 }] }],
    } });
    expect(push.isError).toBeFalsy();
    expect(push.structuredContent).toMatchObject({ document: { draftElementCount: 1, sketchCount: 1 } });
    expect(push.content).toEqual([expect.objectContaining({ type: 'text', text: expect.stringMatching(/摄影与透视[\s\S]*主体水平朝向[\s\S]*海岸动线/) })]);
    const { document } = store.state;
    expect(document.camera?.focusElementId).toBe(document.draftElements[0].id);
    expect(document.vectors?.[0]).toMatchObject({
      lightQuality: 'soft', toAnchor: { elementId: document.draftElements[0].id, relX: 0.25, relY: 0.25 },
    });
  });

  it('报告通用区域 JSON 落盘路径与校验失败时的未落盘状态', async () => {
    const input = { outputIntent: 'regional-area', canvas: { width: 80, height: 80 },
      elements: [{ label: '主体', caption: 'A pine tree', bbox: [16, 16, 80, 80] }] };
    const push = await client.callTool({ name: 'push_draft_to_board', arguments: input });
    expect(push.isError).toBeFalsy();
    expect(push.structuredContent).toMatchObject({ document: { outputIntent: 'regional-area' } });
    const getStateText = async () => {
      const result = await client.callTool({ name: 'get_board_state', arguments: { includeImage: false } });
      const content = result.content as Array<{ type: string; text?: string }>;
      return content.flatMap(item => item.text?.split('\n') ?? []);
    };
    const pathLine = `- 通用区域 JSON：${store.regionalPath}`;
    const workflowLine = `- ComfyUI 原生区域工作流：${store.comfyWorkflowPath}`;
    expect(await getStateText()).toContain(pathLine);
    expect(await getStateText()).toContain(workflowLine);

    store.pushDraft({ canvas: { width: 72, height: 80 } });
    expect(await getStateText()).toContain(`${pathLine}（尚未落盘，请查看区域校验结果）`);
    expect(await getStateText()).not.toContain(workflowLine);
    store.setMode('critique');
    expect((await getStateText()).filter(line => line.includes('通用区域 JSON：'))).toHaveLength(0);
  });

  it('通过原有工具报告有效色板与待审核建议数量', async () => {
    const { tools } = await client.listTools();
    const modelTools = tools.filter(tool => !(tool._meta?.ui as { visibility?: string[] } | undefined)?.visibility?.includes('app'));
    expect(modelTools.map(tool => tool.name).sort()).toEqual(businessTools);
    const result = await client.callTool({ name: 'push_draft_to_board', arguments: {
      palette: { saturation: 'muted' },
      critiqueSuggestions: [{ op: 'fix', label: '边缘诊断', bbox: [0, 0, 8, 8] }],
    } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      document: { mode: 'critique', hasPalette: true, critique: { itemCount: 0, suggestionCount: 1 } },
    });
    const cleared = await client.callTool({ name: 'push_draft_to_board', arguments: {
      palette: {}, critiqueSuggestions: [],
    } });
    expect(cleared.structuredContent).toMatchObject({
      document: { hasPalette: false, critique: { suggestionCount: 0 } },
    });
  });

  it.each([[10, 0, 0, 10], [0, 10, 10, 0], [0, 0, 0, 10], [0, 0, 10, 0]])
    ('拒绝倒置或退化的 bbox（%i, %i, %i, %i）', async (...bbox) => {
      const result = await client.callTool({
        name: 'push_draft_to_board', arguments: { elements: [{ label: '无效画框', bbox }] },
      });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([expect.objectContaining({ text: expect.stringContaining('bbox 必须满足 x1 < x2 且 y1 < y2') })]);
      expect(store.state.revision).toBe(0);
    });

  it.each([
    [3 * mib, 2 * mib, 2, undefined],
    [3 * mib, 2 * mib + 1, 1, '标注图'],
    [3 * mib + 1, 2 * mib, 1, '目标图'],
  ])('按原始字节限制附图（%i、%i）', async (targetSize, annotatedSize, count, skipped) => {
    seedImages();
    writeFileSync(store.targetPath, Buffer.alloc(targetSize));
    writeFileSync(store.pngPath, Buffer.alloc(annotatedSize));
    const result = await client.callTool({ name: 'get_board_state', arguments: {} });
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content.filter(block => block.type === 'image')).toHaveLength(count);
    const lines = content.flatMap(block => block.text?.split('\n') ?? []);
    const hints = lines.filter(line => line.includes('超出内联体积限制'));
    if (skipped) expect(hints).toEqual([expect.stringContaining(skipped === '目标图' ? store.targetPath : store.pngPath)]);
    else expect(hints).toHaveLength(0);
  });

  it.each([
    [3 * mib, 2 * mib, 2, undefined],
    [3 * mib, 2 * mib + 1, 1, 'reference-sheet.png'],
    [3 * mib + 1, 2 * mib, 1, 'annotated.png'],
  ])('标注图与参考拼版共用内联预算，控制图不占用预算（%i、%i）', async (annotatedSize, referenceSheetSize, count, skipped) => {
    const { document } = store.pushDraft({
      elements: [{ label: '主体', bbox: [8, 8, 88, 88] }],
      sketches: [{ points: [{ x: 10, y: 10 }, { x: 100, y: 100 }] }],
    });
    const control = fixturePng(document.canvas.width, document.canvas.height);
    store.sync({
      document: { ...document, references }, annotatedPngBase64: png, referenceSheetPngBase64: referenceSheetPng,
      sketchControlPngBase64: control, maskControlPngBase64: control,
    }, '测试');
    writeFileSync(store.pngPath, Buffer.alloc(annotatedSize));
    writeFileSync(store.referenceSheetPath, Buffer.alloc(referenceSheetSize));
    const result = await client.callTool({ name: 'get_board_state', arguments: {} });
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content.filter(block => block.type === 'image')).toHaveLength(count);
    const hints = content.flatMap(block => block.text?.split('\n') ?? []).filter(line => line.includes('超出内联体积限制'));
    expect(hints).toEqual(skipped ? [expect.stringContaining(join(store.dataDir, skipped))] : []);
  });
});
