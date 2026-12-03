import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { version } from '../package.json';
import { UNCHANGED_IMAGE_REF } from '../src/adapters/port';
import { effectiveCritiqueStrategy, hasActivePalette, resolveBoardLocale } from '../src/core/schema';
import { buildSemanticContext } from '../src/core/semantic-lens';
import { startLocalBridge } from './local-bridge';
import { agentPromptInput, draftInput, isMossLayout, isRegionalLayout, pushDraftDescription, resolveDefaultDataDir, RevisionConflict, StateStore, syncInput, type BoardState } from './state-store';

const resourceUri = 'ui://atelier-board/app.html';
const resourceMeta = { ui: { prefersBorder: false, permissions: { clipboardWrite: {} } } };
const appOnly = { ui: { visibility: ['app'] } };

const openToolMeta = {
  ui: { resourceUri },
  'ui/resourceUri': resourceUri,
  'openai/ui': {
    entrypoints: [{ type: 'global' }, { type: 'thread' }],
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

function statusOf({ revision, lastSubmittedAt, annotatedPngStale, referenceSheetStale }: BoardState) {
  return { revision, lastSubmittedAt, annotatedPngStale, referenceSheetStale };
}

function boardSummary(state: BoardState, bridgeUrl?: string): CallToolResult {
  const { document, lastUpdatedAt } = state;
  const { mode, canvas, outputIntent, critique, draftElements } = document;
  const context = buildSemanticContext(document);
  const maxLength = 12_000;
  const more = resolveBoardLocale(document.locale) === 'en'
    ? '…Call get_board_state for the full semantic context.' : '…完整语义稿可通过 get_board_state 获取。';
  const summary = context.length > maxLength
    ? `${context.slice(0, maxLength)}\n\n${more}`
    : context;
  return {
    content: [{ type: 'text', text: bridgeUrl ? `${summary}\n\nLocal Bridge: ${bridgeUrl}` : summary }],
    structuredContent: {
      ...statusOf(state), lastUpdatedAt, bridgeUrl,
      document: {
        schemaVersion: document.schemaVersion, mode, canvas, outputIntent,
        ...(document.locale && { locale: document.locale }),
        draftElementCount: draftElements.length,
        sketchCount: document.sketches?.length ?? 0,
        hasPalette: hasActivePalette(document.palette),
        critique: {
          round: critique.round, imageName: critique.imageName?.slice(0, 512),
          imageNaturalWidth: critique.imageNaturalWidth, imageNaturalHeight: critique.imageNaturalHeight,
          hasImage: Boolean(critique.imageDataUrl), itemCount: critique.items.length,
          suggestionCount: critique.suggestions?.length ?? 0,
          historyCount: critique.history?.length ?? 0,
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
    title: 'Open Atelier Board',
    description: 'Open the interactive Atelier Board UI (or switch its active mode) and return a lightweight composition summary and bridge URL. Use this first to open or switch the board; call get_board_state instead when you need the full semantic brief, file paths, or rendered PNG images.',
    inputSchema: z.object({ mode: z.enum(['draft', 'critique']).optional().describe('Board mode to open (draft or critique). Omit to keep the current mode.') }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    ...(registerAppTools && { _meta: openToolMeta }),
  }, ({ mode }) => boardSummary(store.setMode(mode), bridgeUrl));

  mcp.registerTool('push_draft_to_board', {
    title: 'Push Draft or Suggestions to Board',
    description: pushDraftDescription,
    inputSchema: draftInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, input => boardSummary(store.pushDraft(input), bridgeUrl));

  mcp.registerTool('sync_prompt_to_board', {
    title: 'Sync Finalized Prompt to Board',
    description: 'Save a finalized positive/negative prompt and generation parameters (model, LoRAs, sampler, steps, seed) as the board baseline, optionally advancing the critique round or updating the MOSS Ghost Blueprint. Use this after prompt synthesis or critique review; use push_draft_to_board to modify layout boxes or suggest defects.',
    inputSchema: agentPromptInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, input => boardSummary(store.syncPromptFromAgent(input), bridgeUrl));

  mcp.registerTool('get_board_state', {
    title: 'Get Board State and Images',
    description: 'Read the full semantic brief, saved disk file paths, and optional inline PNG images (annotated canvas, multi-reference collage, and restoration target). Use this after user canvas edits or when inspecting rendered PNGs; use open_atelier_board to open or switch the UI.',
    inputSchema: z.object({ includeImage: z.boolean().optional().describe('Include available rendered PNG images inline. Defaults to true.') }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    const english = resolveBoardLocale(document.locale) === 'en';
    const t = (zh: string, en: string) => english ? en : zh;
    const fileLine = (zh: string, en: string, path: string) => english ? `- ${en}: ${path}` : `- ${zh}：${path}`;
    const restoreTargetPath = document.mode === 'critique' && effectiveCritiqueStrategy(document.critique) === 'iterative-restore'
      ? targetImagePath : undefined;
    const referenceSheetPath = document.references?.length ? referenceSheetPngPath : undefined;
    const regionalFile = isRegionalLayout(document)
      ? fileLine('通用区域 JSON', 'Regional Area JSON', store.regionalPath)
        + (existsSync(store.regionalPath) ? '' : t('（尚未落盘，请查看区域校验结果）', ' (not written, see regional validation)'))
      : undefined;
    const files = [
      fileLine('工程状态', 'Board project state', store.statePath),
      fileLine('语义稿', 'Semantic context', store.contextPath),
      ...(isMossLayout(document) ? [fileLine('MOSS 单行 JSON', 'MOSS single-line JSON', store.mossPath)
        + (existsSync(store.mossPath) ? '' : t('（尚未落盘，请查看 MOSS 校验结果）', ' (not written, see MOSS validation)'))] : []),
      ...(regionalFile ? [regionalFile] : []),
      ...(regionalFile && existsSync(store.comfyWorkflowPath)
        ? [fileLine('ComfyUI 原生区域工作流', 'Native ComfyUI Regional Workflow', store.comfyWorkflowPath)] : []),
      ...(annotatedPngPath ? [fileLine('最近导出的标注图', 'Latest annotated image', annotatedPngPath)] : []),
      ...(annotatedPngStale ? [t('- 注意：最近导出的标注图尚未反映最新坐标变更，请以最新语义坐标文本为准。', '- The latest annotated image is out of date. Use the coordinates in the semantic context.')] : []),
      ...(restoreTargetPath ? [fileLine('复原目标图', 'Restoration target image', restoreTargetPath)] : []),
      ...(referenceSheetPath ? [fileLine('多图参考拼版', 'Reference collage', referenceSheetPath)] : []),
      ...(referenceSheetPath && referenceSheetStale ? [t('- 注意：最近导出的参考拼版尚未反映最新素材取用，请以参考取用清单为准。', '- The reference collage is out of date. Use the current reference checklist.')] : []),
      ...(agentPromptNote ? [fileLine('AI 回写备注', 'AI revision note', agentPromptNote)] : []),
      ...(lastSubmittedAt ? [fileLine('最近提交', 'Last submitted', lastSubmittedAt)] : []),
    ];
    const content: CallToolResult['content'] = [{
      type: 'text',
      text: `${buildSemanticContext(document)}\n\n### ${t(`落盘文件（版本 ${revision}）`, `Saved files (revision ${revision})`)}\n${files.join('\n')}`,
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
            const reason = size > maxImageBytes ? t('单图 3 MiB 上限', '3 MiB per-image cap') : t('剩余总字节预算', 'remaining total byte budget');
            content.push({ type: 'text', text: t(`${label}超出内联体积限制（${reason}），可按需读取磁盘文件：${path}`,
              `${label} exceeds the inline size limit (${reason}). Read the file directly: ${path}`) });
            return;
          }
          bytes = Buffer.alloc(size);
          let offset = 0;
          while (offset < size) {
            const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
            if (!bytesRead) throw new Error(t('文件读取期间发生变化', 'File changed while reading'));
            offset += bytesRead;
          }
          if (!size || (await file.stat()).size !== size) throw new Error(t('文件为空或读取期间发生变化', 'File is empty or changed while reading'));
        } finally {
          await file.close();
        }
        remainingBytes -= bytes.length;
        return { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') };
      } catch (error) {
        const detail = (error as NodeJS.ErrnoException).code ?? (error as Error).message;
        content.push({ type: 'text', text: t(`${label}读取失败（${detail}）：${path}`, `Could not read ${label} (${detail}): ${path}`) });
      }
    }
    if (includeImage) {
      const target = await imageBlock(restoreTargetPath, t('目标图', 'restoration target'));
      const annotated = await imageBlock(annotatedPngPath, t('标注图', 'annotated image'));
      const referenceSheet = await imageBlock(referenceSheetPath, t('多图参考拼版', 'reference collage'));
      const images = [
        { image: target, label: t('目标复原原图', 'Original restoration target') },
        { image: annotated, label: target ? (annotatedPngStale ? t('最近导出的带框标注图', 'Latest exported image with annotations') : t('本轮带框标注图', 'Annotated image for this round')) : t('主画布构图/拼贴标注图', 'Annotated main canvas') },
        { image: referenceSheet, label: t('多图参考拼版', 'Reference collage') },
      ].flatMap(({ image, label }) => image ? [{ image, label }] : []);
      if (target || referenceSheet) {
        content.push({ type: 'text', text: images.map(({ label }, index) =>
          (images.length > 1 ? t(`图 ${index + 1}：`, `Image ${index + 1}: `) : '') + label + t('。', '.')).join(english ? ' ' : '') });
      }
      content.push(...images.map(({ image }) => image));
    }
    return { content };
  }

  if (!registerAppTools) return mcp;

  mcp.registerTool('app_get_state', {
    title: 'Internal App State Fetch',
    description: '[Internal UI bridge] Fetch the serialized board document and cached image hashes for the embedded MCP App frontend. Intended only for frontend synchronization; AI agents should call get_board_state instead.',
    inputSchema: z.object({
      knownRevision: z.number().int().nonnegative().optional().describe('Last known board revision for lightweight delta checks.'),
      knownImageHash: z.string().optional().describe('Hash of the cached primary Critique image held by the UI.'),
      knownTargetImageHash: z.string().optional().describe('Hash of the cached restoration target image held by the UI.'),
      knownReferenceHashes: z.record(z.string(), z.string()).optional().describe('Map of reference asset IDs to cached image hashes held by the UI.'),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    title: 'Internal App State Sync',
    description: '[Internal UI bridge] Persist serialized board document edits and rendered PNG snapshots submitted by the embedded MCP App frontend, notifying connected clients. Intended only for frontend synchronization; AI agents should call push_draft_to_board or sync_prompt_to_board instead.',
    inputSchema: syncInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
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
  const explicit = option('--data-dir');
  const htmlOverride = process.env.ATELIER_BOARD_HTML || option('--html');
  const htmlPath = htmlOverride
    ? resolve(htmlOverride)
    : fileURLToPath(new URL(import.meta.url.endsWith('.mjs') ? '../../dist-singlefile/index.html' : '../dist-singlefile/index.html', import.meta.url));
  const port = Number(option('--http-port') ?? '4173');
  const bridgeOnly = process.argv.slice(2).includes('--bridge-only');
  const noAppTools = process.argv.slice(2).includes('--no-app-tools');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--http-port 必须是 0 到 65535 的整数');
  if (bridgeOnly && port === 0) {
    throw new Error('--bridge-only 不能与 --http-port=0 同时使用 / --bridge-only cannot be used with --http-port=0');
  }

  let dataDir = resolveDefaultDataDir(explicit);
  if (explicit === undefined && !process.env.ATELIER_BOARD_DATA_DIR
    && !lstatSync(join(dataDir, 'atelier-state.json'), { throwIfNoEntry: false })) {
    const legacyDir = resolve('.atelier-board-data');
    try {
      readFileSync(join(legacyDir, 'atelier-state.json'));
      dataDir = legacyDir;
    } catch {
      // 仅沿用可读取的旧存档。
    }
  }
  const store = new StateStore(dataDir);
  async function launchBridge() {
    if (!port && !noAppTools) return;
    const lastPort = port === 4173 ? port + 9 : port;
    const candidates = Array.from({ length: lastPort - port + 1 }, (_, index) => port + index);
    if (port && (port === 4173 || noAppTools)) candidates.push(0);
    for (const candidate of candidates) {
      try {
        const bridge = await startLocalBridge(store, htmlPath, candidate);
        if (bridgeOnly) console.error(`Atelier Board Local Bridge: ${bridge.url}`);
        return bridge;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE' && candidate !== candidates.at(-1)) continue;
        if (bridgeOnly || noAppTools) throw error;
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
      registerAppTools: !noAppTools,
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
