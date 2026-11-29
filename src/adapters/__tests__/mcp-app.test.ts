import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSubmissionContent, connectMcpApp } from '../mcp-app';
import { ClipboardFileAdapter } from '../clipboard-file';
import { createInitialDocument } from '../../core/schema';

const host = vi.hoisted(() => ({
  connect: vi.fn(),
  close: vi.fn(),
  callServerTool: vi.fn(),
  downloadFile: vi.fn(),
  getHostCapabilities: vi.fn(),
}));

vi.mock('@modelcontextprotocol/ext-apps', () => ({
  App: class {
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
