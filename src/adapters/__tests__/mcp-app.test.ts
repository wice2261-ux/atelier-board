import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSubmissionContent, connectMcpApp } from '../mcp-app';
import { ClipboardFileAdapter } from '../clipboard-file';
import { createInitialDocument } from '../../core/schema';
import { version } from '../../../package.json';

const host = vi.hoisted(() => ({
  constructorArgs: vi.fn(),
  sendMessage: vi.fn(),
  updateModelContext: vi.fn(),
  connect: vi.fn(),
  close: vi.fn(),
  callServerTool: vi.fn(),
  downloadFile: vi.fn(),
  getHostCapabilities: vi.fn(),
}));

vi.mock('@modelcontextprotocol/ext-apps', () => ({
  App: class {
    constructor(...args: unknown[]) { host.constructorArgs(...args); }
    sendMessage = host.sendMessage;
    updateModelContext = host.updateModelContext;
    connect = host.connect;
    close = host.close;
    callServerTool = host.callServerTool;
    downloadFile = host.downloadFile;
    getHostCapabilities = host.getHostCapabilities;
    getHostContext() { return undefined; }
  },
  applyDocumentTheme: vi.fn(),
  applyHostStyleVariables: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('window', { parent: {} });
  host.connect.mockResolvedValue(undefined);
  host.close.mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllGlobals());

describe('MCP App 适配器', () => {
  it('顶层窗口不发起宿主握手', async () => {
    window.parent = window;
    expect(await connectMcpApp()).toBeUndefined();
    expect(host.connect).not.toHaveBeenCalled();
  });

  it('第一次握手失败后以 2500ms 超时重试一次', async () => {
    host.connect.mockRejectedValueOnce(new Error('握手超时'));
    expect((await connectMcpApp())?.mode).toBe('mcp-app');
    expect(host.connect.mock.calls).toEqual([
      [undefined, { timeout: 2500 }],
      [undefined, { timeout: 2500 }],
    ]);
    expect(host.close).toHaveBeenCalledTimes(1);
  });

  it('保留轻量状态中的桥接地址并发送已缓存图片的哈希', async () => {
    const status = { revision: 4, bridgeUrl: 'http://127.0.0.1:4173' };
    host.callServerTool.mockResolvedValue({ structuredContent: status });
    const channel = await connectMcpApp();
    const hashes = { knownImageHash: '0123456789abcdef', knownTargetImageHash: 'fedcba9876543210' };
    expect(await channel?.pullState(4, hashes)).toEqual(status);
    expect(host.callServerTool).toHaveBeenCalledWith({
      name: 'app_get_state',
      arguments: { knownRevision: 4, ...hashes },
    });
  });

  it('labels inline submission images in English', () => {
    const doc = createInitialDocument(undefined, 'en');
    const result = buildSubmissionContent(doc, 'AQ==', 'Ag==');
    expect(result.slice(1)).toEqual([
      { type: 'text', text: 'Image 1: Annotated composition and collage.' },
      { type: 'image', mimeType: 'image/png', data: 'AQ==' },
      { type: 'text', text: 'Image 2: Reference Collage (reference-sheet.png).' },
      { type: 'image', mimeType: 'image/png', data: 'Ag==' },
    ]);
  });

  it('以项目版本向宿主握手', async () => {
    await connectMcpApp();
    expect(host.constructorArgs).toHaveBeenCalledWith({ name: 'Atelier Board', version }, {});
  });

  it.each([
    { attach: false, image: true },
    { attach: true, image: true },
    { attach: false, image: false },
    { attach: true, image: false },
  ])('无参考拼版时按宿主能力提交附件（附加 $attach，图像 $image）', async ({ attach, image }) => {
    host.getHostCapabilities.mockReturnValue({ message: { image }, updateModelContext: { image } });
    host.callServerTool.mockResolvedValue({ structuredContent: { revision: 1 } });
    host.sendMessage.mockResolvedValue({});
    const channel = await connectMcpApp();
    const doc = createInitialDocument(undefined, 'en');
    doc.mode = 'critique';
    doc.critique.strategy = 'iterative-restore';
    doc.critique.targetImageDataUrl = 'data:image/png;base64,AQ==';
    await channel!.submitToStudio({ document: doc, wireDocument: doc }, { attach, annotatedPngBase64: 'Ag==' });
    const send = attach ? host.updateModelContext : host.sendMessage;
    expect(send).toHaveBeenCalledTimes(1);
    const { content } = send.mock.calls[0][0];
    expect(content.filter((entry: { type: string }) => entry.type === 'image')).toEqual(image ? [
      { type: 'image', mimeType: 'image/png', data: 'AQ==' },
      { type: 'image', mimeType: 'image/png', data: 'Ag==' },
    ] : []);
    if (!image) expect(content).toHaveLength(1);
  });

  it('遵守单图与总附件字节预算', () => {
    const doc = createInitialDocument(undefined, 'en');
    doc.mode = 'critique';
    doc.critique.strategy = 'iterative-restore';
    const target = Buffer.alloc(3 * 1024 * 1024).toString('base64');
    const oversized = Buffer.alloc(3 * 1024 * 1024 + 1).toString('base64');
    const reference = Buffer.alloc(2 * 1024 * 1024).toString('base64');
    doc.critique.targetImageDataUrl = `data:image/png;base64,${target}`;
    const content = buildSubmissionContent(doc, oversized, reference);
    expect(content.filter(entry => entry.type === 'image').map(entry => entry.data.length))
      .toEqual([target.length, reference.length]);
    expect(buildSubmissionContent(doc, 'AQ==', reference).filter(entry => entry.type === 'image').map(entry => entry.data.length))
      .toEqual([target.length, 4]);
  });

  it('将工程导出交给支持下载的宿主', async () => {
    host.getHostCapabilities.mockReturnValue({ downloadFile: {} });
    host.downloadFile.mockResolvedValue({});
    const channel = await connectMcpApp();
    const doc = createInitialDocument();
    await new ClipboardFileAdapter().exportDocument(doc, channel?.downloadFile);
    expect(host.downloadFile).toHaveBeenCalledWith({
      contents: [{ type: 'resource', resource: {
        uri: 'file:///board.atelier.json',
        mimeType: 'application/json',
        text: JSON.stringify(doc, null, 2),
      } }],
    });
  });
  it('使用内嵌二进制资源通过宿主导出 PNG', async () => {
    vi.stubGlobal('FileReader', class {
      result?: string;
      onload?: () => void;
      async readAsDataURL(blob: Blob) {
        this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
        this.onload?.();
      }
    });
    host.getHostCapabilities.mockReturnValue({ downloadFile: {} });
    host.downloadFile.mockResolvedValue({});
    const channel = await connectMcpApp();
    const png = new Blob([Uint8Array.of(137, 80, 78, 71)], { type: 'image/png' });
    await new ClipboardFileAdapter().downloadSnapshot(png, channel?.downloadFile);
    expect(host.downloadFile).toHaveBeenCalledWith({
      contents: [{ type: 'resource', resource: {
        uri: 'file:///annotated.png', mimeType: 'image/png', blob: 'iVBORw==',
      } }],
    });
  });

  it('宿主不支持下载时点击浏览器下载链接', async () => {
    const link = { click: vi.fn(), remove: vi.fn(), download: '', href: '' };
    vi.stubGlobal('document', { createElement: () => link, body: { append: vi.fn() } });
    vi.stubGlobal('window', { parent: {}, setTimeout: (callback: () => void) => callback() });
    const channel = await connectMcpApp();
    await new ClipboardFileAdapter().downloadSnapshot(new Blob(), channel?.downloadFile);
    expect(link.download).toBe('annotated.png');
    expect(link.href).toMatch(/^blob:/);
    expect(link.click).toHaveBeenCalledTimes(1);
    expect(host.downloadFile).not.toHaveBeenCalled();
  });
});
