import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import type { ContentBlock } from '@modelcontextprotocol/sdk/types.js';
import { effectiveCritiqueStrategy, type AtelierBoardDocument } from '../core/schema';
import { buildCompactSubmissionSummary } from '../core/semantic-lens';
import { SyncConflictError, type HostDownload, type RealtimeChannel, type RealtimeReceipt, type RealtimeState } from './port';

function readBlobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
    reader.onerror = () => reject(new Error('无法读取要下载的文件'));
    reader.readAsDataURL(blob);
  });
}

export function buildSubmissionContent(
  document: AtelierBoardDocument,
  annotatedPngBase64: string | undefined,
  referenceSheetPngBase64: string | undefined,
): ContentBlock[] {
  const content: ContentBlock[] = [{ type: 'text', text: buildCompactSubmissionSummary(document) }];
  if (!referenceSheetPngBase64) return content;
  const target = document.mode === 'critique' && effectiveCritiqueStrategy(document.critique) === 'iterative-restore'
    ? document.critique.targetImageDataUrl?.split(',', 2)[1] : undefined;
  const annotated = { label: target ? '本轮标注图' : '主画布构图/拼贴标注图', data: annotatedPngBase64 };
  const images = target ? [{ label: '目标复原原图', data: target }, annotated]
    : [annotated, { label: '多图参考拼版（reference-sheet.png）', data: referenceSheetPngBase64 }];
  const maxImageBytes = 3 * 1024 * 1024;
  let remainingBytes = 5 * 1024 * 1024;
  let number = 0;
  for (const { label, data } of images) {
    if (!data) continue;
    const bytes = Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
    if (bytes > Math.min(maxImageBytes, remainingBytes)) {
      content.push({ type: 'text', text: `${label}超出内联体积限制，可通过 get_board_state 查询落盘路径。` });
      continue;
    }
    remainingBytes -= bytes;
    content.push({ type: 'text', text: `图 ${++number}：${label}。` }, { type: 'image', mimeType: 'image/png', data });
  }
  return content;
}

export async function connectMcpApp(): Promise<RealtimeChannel | undefined> {
  if (window.parent === window) return;
  const listeners = new Set<() => void>();

  async function connectOnce() {
    const app = new App({ name: 'Atelier Board', version: '0.2.0' }, {});
    app.ontoolinput = () => listeners.forEach(listener => listener());
    app.ontoolresult = () => listeners.forEach(listener => listener());
    app.onhostcontextchanged = context => {
      if (context.theme) applyDocumentTheme(context.theme);
      if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
    };
    try {
      await app.connect(undefined, { timeout: 2500 });
      return app;
    } catch {
      await app.close().catch(() => {});
    }
  }

  const app = await connectOnce() ?? await connectOnce();
  if (!app) return;
  const host = app.getHostContext();
  if (host?.theme) applyDocumentTheme(host.theme);
  if (host?.styles?.variables) applyHostStyleVariables(host.styles.variables);
  const capabilities = app.getHostCapabilities();
  const downloadFile: HostDownload | undefined = capabilities?.downloadFile && typeof app.downloadFile === 'function'
    ? async (blob, name) => {
      const mimeType = blob.type || 'application/octet-stream';
      const data = mimeType === 'application/json' ? { text: await blob.text() } : { blob: await readBlobBase64(blob) };
      const result = await app.downloadFile({ contents: [{
        type: 'resource',
        resource: { uri: `file:///${encodeURIComponent(name)}`, mimeType, ...data },
      }] });
      if (result.isError) throw new Error('宿主未完成文件下载');
    } : undefined;

  const call = async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const result = await app.callServerTool({ name, arguments: args });
    if (result.structuredContent && typeof result.structuredContent === 'object' && 'conflict' in result.structuredContent && result.structuredContent.conflict) throw new SyncConflictError();
    if (result.isError || !result.structuredContent) {
      const detail = result.content?.find(block => block.type === 'text');
      throw new Error(detail?.text || '画室服务请求失败');
    }
    return result.structuredContent as T;
  };

  const pushState: RealtimeChannel['pushState'] = (document, options) =>
    call<RealtimeReceipt>('app_sync_state', { document, ...options });
  return {
    mode: 'mcp-app',
    status: 'connected',
    canAttach: Boolean(capabilities?.updateModelContext),
    downloadFile,
    pullState(knownRevision, hashes) {
      return call<RealtimeState>('app_get_state', {
        ...(knownRevision === undefined ? {} : { knownRevision }),
        ...hashes,
      });
    },
    pushState,
    async submitToStudio({ document, wireDocument, referenceSheetPngBase64 }, options) {
      const { attach, ...sync } = options;
      const receipt = await pushState(wireDocument, { ...sync, submitted: true });
      const contentFor = (supportsImage: boolean) => buildSubmissionContent(document,
        sync.annotatedPngBase64, supportsImage ? referenceSheetPngBase64 : undefined);
      try {
        if (attach && capabilities?.updateModelContext) {
          await app.updateModelContext({ content: contentFor(Boolean(capabilities.updateModelContext.image)) });
          return { ...receipt, message: '已附加到下条消息' };
        }
        if (capabilities?.message) {
          const result = await app.sendMessage({ role: 'user', content: contentFor(Boolean(capabilities.message.image)) });
          if (result.isError) throw new Error('发送失败');
          return { ...receipt, message: '已发送到画室对话' };
        }
      } catch {
        return { ...receipt, message: '已提交到画室，宿主消息发送失败', deliveryFailed: true };
      }
      return { ...receipt, message: '已提交，画室可通过 get_board_state 读取' };
    },
    subscribeRemote(listener) {
      listeners.add(listener);
      // 侧边栏通过工具结果立即刷新，并定期检查浏览器端产生的版本。
      const timer = window.setInterval(listener, 1800);
      return () => { listeners.delete(listener); window.clearInterval(timer); };
    },
    close: () => { void app.close(); },
  };
}

