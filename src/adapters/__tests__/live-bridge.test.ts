import { afterEach, expect, it, vi } from 'vitest';
import { createInitialDocument } from '../../core/schema';
import { connectLiveBridge } from '../live-bridge';

afterEach(() => vi.unstubAllGlobals());

it.each(['/', '/atelier-board/'])('在 %s 下相对解析接口并在保存成功后通知同源父窗口', async prefix => {
  const page = new URL('http://127.0.0.1:4173' + prefix + '?lang=zh');
  vi.stubGlobal('location', page);
  const parent = { location: page, postMessage: vi.fn() };
  vi.stubGlobal('window', { parent });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ mode: 'local-bridge' }))
    .mockResolvedValueOnce(Response.json({ revision: 1 }))
    .mockResolvedValueOnce(Response.json({ revision: 2 }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  vi.stubGlobal('fetch', fetch);
  const openEvents = vi.fn();
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor(url: string) { super(); openEvents(url); }
    close() {}
  });
  const channel = (await connectLiveBridge())!;
  const unsubscribe = channel.subscribeRemote(vi.fn());
  const api = page.origin + prefix + 'api/';
  expect(openEvents).toHaveBeenCalledWith(api + 'events');
  expect(await channel.pullState()).toEqual({ revision: 1 });
  const document = createInitialDocument();
  document.mode = prefix === '/' ? 'draft' : 'critique';
  const payload = { document, wireDocument: document };
  expect(await channel.submitToStudio(payload, { attach: true, annotatedPngBase64: 'png' })).toMatchObject({ revision: 2 });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['health', 'state', 'state'].map(path => api + path));
  expect(JSON.parse(fetch.mock.calls[2][1]?.body as string)).toMatchObject({ submitted: true, annotatedPngBase64: 'png' });
  expect(parent.postMessage).toHaveBeenCalledWith({
    type: 'atelier-board:submit', revision: 2, attach: true, mode: document.mode,
    prompt: expect.stringContaining(document.mode === 'draft' ? '最新构图草案' : '最新出图差异评审'),
  }, page.origin);
  expect(parent.postMessage.mock.invocationCallOrder[0]).toBeGreaterThan(fetch.mock.invocationCallOrder[2]);
  await expect(channel.submitToStudio(payload, {})).rejects.toThrow('远端更新');
  expect(parent.postMessage).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it.each(['draft', 'critique'] as const)('posts the English %s submission after saving', async mode => {
  const page = new URL('http://localhost:4173/atelier-board/?lang=en');
  const postMessage = vi.fn();
  vi.stubGlobal('location', page);
  vi.stubGlobal('window', { parent: { location: page, postMessage } });
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ mode: 'local-bridge' }))
    .mockResolvedValueOnce(Response.json({ revision: 1 })));
  const channel = (await connectLiveBridge())!;
  const document = { ...createInitialDocument(undefined, 'en'), mode };
  await expect(channel.submitToStudio({ document, wireDocument: document }, {})).resolves.toMatchObject({
    revision: 1, message: 'Submitted to Local Bridge',
  });
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: 'atelier-board:submit',
    prompt: expect.stringContaining(mode === 'critique' ? 'latest critique' : 'latest draft layout'),
  }), page.origin);
});

it('跨域父窗口无法读取时仍返回已保存的提交结果', async () => {
  vi.stubGlobal('location', new URL('http://localhost:4173/atelier-board/'));
  const postMessage = vi.fn();
  const parent = {
    get location() { throw new DOMException('父窗口跨域', 'SecurityError'); },
    postMessage,
  };
  vi.stubGlobal('window', { parent });
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ mode: 'local-bridge' }))
    .mockResolvedValueOnce(Response.json({ revision: 1 })));
  const channel = (await connectLiveBridge())!;
  const document = createInitialDocument();
  await expect(channel.submitToStudio({ document, wireDocument: document }, {})).resolves.toMatchObject({ revision: 1 });
  expect(postMessage).not.toHaveBeenCalled();
});

it.each(['zh', 'en'] as const)('在 %s 下为 HTTP 413 报告同步数据量限制', async locale => {
  vi.stubGlobal('location', new URL('http://localhost:4173/atelier-board/'));
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ mode: 'local-bridge' }))
    .mockResolvedValueOnce(new Response(null, { status: 413 })));
  const channel = (await connectLiveBridge(() => locale))!;
  await expect(channel.pushState(createInitialDocument(), {})).rejects.toThrow('64 MiB');
});
