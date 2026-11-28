import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { version } from '../package.json';
import { UNCHANGED_IMAGE_REF } from '../src/adapters/port';
import { effectiveCritiqueStrategy } from '../src/core/schema';
import { buildSemanticContext } from '../src/core/semantic-lens';
import { startLocalBridge } from './local-bridge';
import { agentPromptInput, draftInput, isMossLayout, isRegionalLayout, RevisionConflict, StateStore, syncInput, type BoardState } from './state-store';

const resourceUri = 'ui://atelier-board/app.html';
const resourceMeta = { ui: { prefersBorder: false, permissions: { clipboardWrite: {} } } };
const appOnly = { ui: { visibility: ['app'] } };

const openToolMeta = {
  ui: { resourceUri },
  'ui/resourceUri': resourceUri,
  'openai/ui': {
    entrypoints: {
      sidebar: { enabled: true, title: 'Atelier Board' },
      panel: { enabled: true, title: 'Atelier Board' },
    },
  },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'Atelier Board' },
      { type: 'global', title: 'Atelier Board' },
    ],
  },
};

function option(key: string): string | undefined {
  const args = process.argv.slice(2);
  const index = args.findIndex(arg => arg === key || arg.startsWith(`${key}=`));
  if (index === -1) return undefined;
  const value = args[index] === key ? args[index + 1] : args[index].slice(key.length + 1);
  if (!value || value.startsWith('--')) throw new Error(`${key} 需要参数值`);
  return value;
}

function statusOf({ revision, lastSubmittedAt, referenceSheetStale }: BoardState) {
  return { revision, lastSubmittedAt, referenceSheetStale };
}

function boardSummary(state: BoardState, bridgeUrl?: string): CallToolResult {
  const { document, lastUpdatedAt } = state;
  const { mode, canvas, outputIntent, critique, draftElements } = document;
  const context = buildSemanticContext(document);
  const maxLength = 12_000;
  const summary = context.length > maxLength
    ? `${context.slice(0, maxLength)}\n\n…完整语义稿可通过 get_board_state 获取。`
    : context;
  return {
    content: [{ type: 'text', text: bridgeUrl ? `${summary}\n\nLocal Bridge: ${bridgeUrl}` : summary }],
    structuredContent: {
      ...statusOf(state), lastUpdatedAt, bridgeUrl,
      document: {
        schemaVersion: document.schemaVersion, mode, canvas, outputIntent,
        draftElementCount: draftElements.length,
        critique: {
          round: critique.round, imageName: critique.imageName?.slice(0, 512),
          imageNaturalWidth: critique.imageNaturalWidth, imageNaturalHeight: critique.imageNaturalHeight,
          hasImage: Boolean(critique.imageDataUrl), itemCount: critique.items.length,
          targetImageName: critique.targetImageName?.slice(0, 512),
        },
      },
    },
  };
}

function imageHashOf(image: string): string {
  return createHash('sha256').update(image).digest('hex').slice(0, 16);
}

function imageHasher() {
  let previous: string | undefined;
  let hash: string | undefined;
  return (image: string | undefined) => {
    if (image !== previous) {
      previous = image;
      hash = image ? imageHashOf(image) : undefined;
    }
    return hash;
  };
}

export function createMcpServer(store: StateStore, htmlPath: string, bridgeUrl?: string,
  options: { registerAppTools?: boolean } = {},
) {
  const registerAppTools = options.registerAppTools !== false;
  const hashImage = imageHasher();
  const hashTarget = imageHasher();
  let cachedReferenceHashes = new Map<string, { imageDataUrl: string; hash: string }>();
  const mcp = new McpServer({ name: 'atelier-board', version });
  if (registerAppTools) mcp.registerResource('Atelier Board', resourceUri, { mimeType: RESOURCE_MIME_TYPE, _meta: resourceMeta }, async () => ({
    contents: [{ uri: resourceUri, mimeType: RESOURCE_MIME_TYPE, _meta: resourceMeta, text: await readFile(htmlPath, 'utf8') }],
  }));

  mcp.registerTool('open_atelier_board', {
    description: '打开画板并读取当前构图或差异评审摘要。',
    inputSchema: z.object({ mode: z.enum(['draft', 'critique']).optional() }),
    ...(registerAppTools && { _meta: openToolMeta }),
  }, ({ mode }) => boardSummary(store.setMode(mode), bridgeUrl));

  mcp.registerTool('push_draft_to_board', {
    description: '推送构图草案，接受 MOSS JSON 或绝对像素坐标的结构化元素。未提供的字段沿用当前草案。',
    inputSchema: draftInput,
  }, input => boardSummary(store.pushDraft(input), bridgeUrl));

  mcp.registerTool('sync_prompt_to_board', {
    description: '将最新完整提示词回写为画板基底，可进入下一轮并更新 MOSS 幽灵蓝图。',
    inputSchema: agentPromptInput,
  }, input => boardSummary(store.syncPromptFromAgent(input), bridgeUrl));

  mcp.registerTool('get_board_state', {
    description: '读取最新画板语义稿和落盘路径，可附带 PNG 标注图及目标复原原图或多图参考拼版。',
    inputSchema: z.object({ includeImage: z.boolean().optional() }),
  }, async ({ includeImage }) => {
    let state = store.state;
    if (includeImage === false) return readBoardState(state, false);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await readBoardState(state, true);
      const latest = store.state;
      if (latest === state) return result;
      state = latest;
    }
    return readBoardState(state, false);
  });

  async function readBoardState(state: BoardState, includeImage: boolean): Promise<CallToolResult> {
    const { document, revision, annotatedPngPath, annotatedPngStale, targetImagePath, lastSubmittedAt, agentPromptNote,
      referenceSheetPngPath, referenceSheetStale } = state;
    const restoreTargetPath = document.mode === 'critique' && effectiveCritiqueStrategy(document.critique) === 'iterative-restore'
      ? targetImagePath : undefined;
    const referenceSheetPath = document.references?.length ? referenceSheetPngPath : undefined;
    const regionalFile = isRegionalLayout(document)
      ? `- 通用区域 JSON：${store.regionalPath}${existsSync(store.regionalPath) ? '' : '（尚未落盘，请查看区域校验结果）'}`
      : undefined;
    const files = [
      `- 工程状态：${store.statePath}`,
      `- 语义稿：${store.contextPath}`,
      ...(isMossLayout(document) ? [`- MOSS 单行 JSON：${store.mossPath}`] : []),
      ...(regionalFile ? [regionalFile] : []),
      ...(annotatedPngPath ? [`- 最近导出的标注图：${annotatedPngPath}`] : []),
      ...(annotatedPngStale ? ['- 注意：最近导出的标注图尚未反映最新坐标变更，请以最新语义坐标文本为准。'] : []),
      ...(restoreTargetPath ? [`- 复原目标图：${restoreTargetPath}`] : []),
      ...(referenceSheetPath ? [`- 多图参考拼版：${referenceSheetPath}`] : []),
      ...(referenceSheetPath && referenceSheetStale ? ['- 注意：最近导出的参考拼版尚未反映最新素材取用，请以参考取用清单为准。'] : []),
      ...(agentPromptNote ? [`- AI 回写备注：${agentPromptNote}`] : []),
      ...(lastSubmittedAt ? [`- 最近提交：${lastSubmittedAt}`] : []),
    ];
    const content: CallToolResult['content'] = [{
      type: 'text',
      text: `${buildSemanticContext(document)}\n\n### 落盘文件（版本 ${revision}）\n${files.join('\n')}`,
    }];
    const maxImageBytes = 3 * 1024 * 1024;
    let remainingBytes = 5 * 1024 * 1024;
    async function imageBlock(path: string | undefined, label: string): Promise<Extract<CallToolResult['content'][number], { type: 'image' }> | undefined> {
      if (!path) return;
      try {
        const file = await open(path, 'r');
        let bytes: Buffer;
        try {
          const limit = Math.min(maxImageBytes, remainingBytes);
          const size = (await file.stat()).size;
          if (size > limit) {
            const reason = size > maxImageBytes ? '单图 3 MiB 上限' : '剩余总字节预算';
            content.push({ type: 'text', text: label + '超出内联体积限制（' + reason + '），可按需读取磁盘文件：' + path });
            return;
          }
          bytes = Buffer.alloc(size);
          let offset = 0;
          while (offset < size) {
            const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
            if (!bytesRead) throw new Error('文件读取期间发生变化');
            offset += bytesRead;
          }
          if (!size || (await file.stat()).size !== size) throw new Error('文件为空或读取期间发生变化');
        } finally {
          await file.close();
        }
        remainingBytes -= bytes.length;
        return { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') };
      } catch (error) {
        const detail = (error as NodeJS.ErrnoException).code ?? (error as Error).message;
        content.push({ type: 'text', text: label + '读取失败（' + detail + '）：' + path });
      }
    }
    if (includeImage) {
      const target = await imageBlock(restoreTargetPath, '目标图');
      const annotated = await imageBlock(annotatedPngPath, '标注图');
      const referenceSheet = await imageBlock(referenceSheetPath, '多图参考拼版');
      const images = [
        { image: target, label: '目标复原原图' },
        { image: annotated, label: target ? (annotatedPngStale ? '最近导出的带框标注图' : '本轮带框标注图') : '主画布构图/拼贴标注图' },
        { image: referenceSheet, label: '多图参考拼版' },
      ].flatMap(({ image, label }) => image ? [{ image, label }] : []);
      if (target || referenceSheet) {
        content.push({ type: 'text', text: images.map(({ label }, index) =>
          (images.length > 1 ? '图 ' + (index + 1) + '：' : '') + label + '。').join('') });
      }
      content.push(...images.map(({ image }) => image));
    }
    return { content };
  }

  if (!registerAppTools) return mcp;

  mcp.registerTool('app_get_state', {
    description: '读取画板的完整状态，或在已知版本未变化时只返回状态元信息。',
    inputSchema: z.object({
      knownRevision: z.number().int().nonnegative().optional(),
      knownImageHash: z.string().optional(),
      knownTargetImageHash: z.string().optional(),
      knownReferenceHashes: z.record(z.string(), z.string()).optional(),
    }),
    _meta: appOnly,
  }, ({ knownRevision, knownImageHash, knownTargetImageHash, knownReferenceHashes }) => {
    const state = store.state;
    const status = { ...statusOf(state), bridgeUrl };
    if (knownRevision === state.revision) return { content: [], structuredContent: status };

    const { document } = state;
    const { critique } = document;
    const imageHash = hashImage(critique.imageDataUrl);
    const targetImageHash = hashTarget(critique.targetImageDataUrl);
    const references = document.references ?? [];
    cachedReferenceHashes = new Map(references.map(({ id, imageDataUrl }) => {
      const cached = cachedReferenceHashes.get(id);
      return [id, cached?.imageDataUrl === imageDataUrl ? cached : { imageDataUrl, hash: imageHashOf(imageDataUrl) }];
    }));
    const referenceHashes = references.length
      ? Object.fromEntries(Array.from(cachedReferenceHashes, ([id, { hash }]) => [id, hash]))
      : undefined;
    return {
      content: [],
      structuredContent: {
        ...status, imageHash, targetImageHash, referenceHashes,
        document: {
          ...document,
          critique: {
            ...critique,
            imageDataUrl: imageHash && imageHash === knownImageHash ? UNCHANGED_IMAGE_REF : critique.imageDataUrl,
            targetImageDataUrl: targetImageHash && targetImageHash === knownTargetImageHash ? UNCHANGED_IMAGE_REF : critique.targetImageDataUrl,
          },
          references: references.map(asset => ({
            ...asset,
            imageDataUrl: referenceHashes?.[asset.id] === knownReferenceHashes?.[asset.id] ? UNCHANGED_IMAGE_REF : asset.imageDataUrl,
          })),
        },
      },
    };
  });

  mcp.registerTool('app_sync_state', {
    description: '保存应用端画板状态，按需提交标注图与多图参考拼版并通知其他客户端。',
    inputSchema: syncInput,
    _meta: appOnly,
  }, input => {
    try {
      return { content: [], structuredContent: statusOf(store.sync(input, 'mcp-app')) };
    } catch (error) {
      if (!(error instanceof RevisionConflict)) throw error;
      return {
        isError: true,
        content: [{ type: 'text', text: error.message }],
        structuredContent: { conflict: true, revision: error.revision },
      };
    }
  });

  return mcp;
}

async function main() {
  const dataDir = option('--data-dir');
  const htmlOverride = process.env.ATELIER_BOARD_HTML || option('--html');
  const htmlPath = htmlOverride
    ? resolve(htmlOverride)
    : fileURLToPath(new URL(import.meta.url.endsWith('.mjs') ? '../../dist-singlefile/index.html' : '../dist-singlefile/index.html', import.meta.url));
  const port = Number(option('--http-port') ?? '4173');
  const bridgeOnly = process.argv.slice(2).includes('--bridge-only');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--http-port 必须是 0 到 65535 的整数');

  const store = new StateStore(dataDir);
  async function launchBridge() {
    if (!port) return;
    const lastPort = port === 4173 ? port + 9 : port;
    for (let candidate = port; candidate <= lastPort; candidate++) {
      try {
        const bridge = await startLocalBridge(store, htmlPath, candidate);
        if (bridgeOnly) console.error(`Atelier Board Local Bridge: ${bridge.url}`);
        return bridge;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE' && candidate < lastPort) continue;
        if (bridgeOnly) throw error;
        console.error('Atelier Board Local Bridge 启动失败', error);
        return;
      }
    }
  }

  let bridge: Awaited<ReturnType<typeof launchBridge>>;
  let mcp: McpServer | undefined;
  let stopping = false;
  const startup = (async () => {
    bridge = await launchBridge();
    if (bridgeOnly || stopping) return;
    mcp = createMcpServer(store, htmlPath, bridge?.url, {
      registerAppTools: !process.argv.slice(2).includes('--no-app-tools'),
    });
    await mcp.connect(new StdioServerTransport());
  })();

  function shutdown() {
    if (stopping) return;
    stopping = true;
    void startup.catch(() => {}).then(async () => {
      const results = await Promise.allSettled([bridge?.close(), mcp?.close()]);
      for (const result of results) {
        if (result.status === 'rejected') {
          console.error('Atelier Board 关闭失败', result.reason);
          process.exitCode = 1;
        }
      }
    });
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  if (!bridgeOnly) {
    process.stdin.on('end', shutdown);
    process.stdin.on('close', shutdown);
  }
  try {
    await startup;
    if (!bridgeOnly && (process.stdin.readableEnded || process.stdin.destroyed)) shutdown();
  } catch (error) {
    shutdown();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
