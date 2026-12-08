import { EventEmitter } from 'node:events';
import { createServer, get, request, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBridgeHandler, startLocalBridge } from '../local-bridge';
import { createInitialDocument } from '../../src/core/schema';
import type { StateEvent, StateStore } from '../state-store';

const servers = vi.hoisted(() => new Set<Server>());
vi.mock('node:http', async importOriginal => {
  const http = await importOriginal<typeof import('node:http')>();
  return {
    ...http,
    createServer: (handler: RequestListener) => {
      const server = http.createServer(handler);
      servers.add(server);
      return server;
    },
  };
});

afterEach(async () => {
  for (const server of servers) {
    if (!server.listening) continue;
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  servers.clear();
});

function fixture() {
  const unsubscribe = vi.fn();
  const subscribe = vi.fn<(listener: (event: StateEvent) => void) => () => void>(() => unsubscribe);
  const reloadIfChangedOnDisk = vi.fn();
  const store = { state: { revision: 1 }, subscribe, reloadIfChangedOnDisk } as unknown as StateStore;
  return { store, subscribe, unsubscribe, reloadIfChangedOnDisk };
}

function captureSseRequest() {
  const [server] = servers;
  const receive = server.listeners('request')[0] as (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  const req = Object.assign(new EventEmitter(), {
    method: 'GET', url: '/api/events', headers: { host: 'localhost' },
  });
  const res = Object.assign(new EventEmitter(), {
    headersSent: false, writableEnded: false, destroyed: false,
    writeHead: vi.fn(() => {
      if (res.headersSent) throw new Error('响应头已发送');
      res.headersSent = true;
    }),
    write: vi.fn(),
    end: vi.fn(),
    destroy: vi.fn(() => { res.destroyed = true; }),
  });
  return { req, res, receive: () => receive(req as unknown as IncomingMessage, res as unknown as ServerResponse) };
}

describe('本地桥接', () => {
  it('分配真实端口并仅接受本机 Host 和同源请求', async () => {
    const { store } = fixture();
    const bridge = await startLocalBridge(store, 'index.html', 0);
    const url = new URL('/api/health', bridge.url);
    expect(Number(url.port)).toBeGreaterThan(0);
    const status = (host: string, origin: string) => new Promise<number | undefined>((resolve, reject) => {
      get(url, { headers: { host, origin } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    const local = `[::1]:${url.port}`;
    try {
      expect(await status(local, `http://${local}`)).toBe(200);
      expect(await status(local, url.origin)).toBe(403);
      expect(await status('example.test', 'http://example.test')).toBe(403);
    } finally {
      await bridge.close();
    }
  });
  it('在挂载前缀内提供首页、状态和实时事件，并保留重定向查询字符串', async () => {
    const { store, subscribe, unsubscribe } = fixture();
    const document = createInitialDocument();
    const sync = vi.fn(() => ({
      revision: 2, layoutRevision: 1, annotatedPngStale: false, sketchControlPngStale: false, maskControlPngStale: true,
      sketchControlPngPath: 'sketch-control.png', maskControlPngPath: 'inpaint-mask.png',
    }));
    Object.assign(store.state, { document, annotatedPngStale: true, sketchControlPngStale: true, sketchControlPngPath: 'sketch-control.png' });
    Object.assign(store, { sync });
    const bridge = createBridgeHandler(store, 'index.html', { prefix: '/atelier-board/', allowSameOriginFrame: true });
    const server = createServer(bridge.handler);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('测试服务器未监听 TCP');
    const origin = `http://127.0.0.1:${address.port}`;
    const url = `${origin}/atelier-board`;
    try {
      const redirect = await fetch(`${url}?lang=zh&filter=a?b`, { redirect: 'manual' });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get('location')).toBe('/atelier-board/?lang=zh&filter=a?b');
      const html = await fetch(`${url}/`);
      expect(html.status).toBe(200);
      expect(html.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      expect(html.headers.get('content-security-policy')).toBe("frame-ancestors 'self'");
      expect(await html.text()).toContain('<html');
      expect((await fetch(`${origin}/api/health`)).status).toBe(404);
      expect((await fetch(`${url}-other/api/health`)).status).toBe(404);
      expect((await fetch(`${url}/api/health`, { headers: { Origin: 'http://example.test' } })).status).toBe(403);
      const health = await fetch(`${url}/api/health`, { headers: { Origin: origin.replace('http:', 'https:') } });
      expect(await health.json()).toEqual({ ok: true, mode: 'local-bridge', revision: 1 });
      expect(await (await fetch(`${url}/api/state`)).json()).toEqual({
        document, revision: 1, layoutRevision: 0, annotatedPngStale: true, sketchControlPngStale: true, sketchControlPngSaved: true,
      });

      const events = await fetch(`${url}/api/events`);
      expect(events.headers.get('content-type')).toContain('text/event-stream');
      const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
      expect((await reader.read()).value).toContain('"revision":1');
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
      const saved = await fetch(`${url}/api/state`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ document, baseRevision: 1, submitted: true, sketchControlPngBase64: png, maskControlPngBase64: png }),
      });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toEqual({
        revision: 2, layoutRevision: 1, annotatedPngStale: false, sketchControlPngStale: false, maskControlPngStale: true,
        sketchControlPngSaved: true, maskControlPngSaved: true,
      });
      expect(sync).toHaveBeenCalledWith(expect.objectContaining({
        baseRevision: 1, submitted: true, sketchControlPngBase64: png, maskControlPngBase64: png,
      }), 'local-bridge');
      subscribe.mock.calls[0][0]({ revision: 2, source: 'local-bridge' });
      expect((await reader.read()).value).toContain('"revision":2');
      bridge.close();
      expect(await reader.read()).toMatchObject({ done: true });
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      bridge.close();
    }
  });

  it('关闭活跃 SSE 连接，注销订阅并释放端口，且可以重复关闭', async () => {
    const { store, unsubscribe } = fixture();
    const bridge = await startLocalBridge(store, 'index.html', 0);
    const stream = await new Promise<IncomingMessage>((resolve, reject) => {
      get(`${bridge.url}/api/events`, resolve).on('error', reject);
    });
    const closed = new Promise<void>(resolve => stream.once('close', resolve));
    stream.resume();
    await Promise.all([bridge.close(), bridge.close(), closed]);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    const reopened = await startLocalBridge(store, 'index.html', Number(new URL(bridge.url).port));
    await reopened.close();
  });

  it.each(['req', 'res'] as const)('SSE 的 %s 错误会清理订阅且禁止后续写入', async emitter => {
    const { store, subscribe, unsubscribe } = fixture();
    const bridge = await startLocalBridge(store, 'index.html', 0);
    const socket = captureSseRequest();
    await socket.receive();
    expect(socket.res.write).toHaveBeenCalledTimes(1);
    socket[emitter].emit('error', new Error('连接中断'));
    socket.res.emit('close');
    subscribe.mock.calls[0][0]({ revision: 2, source: 'test' });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(socket.res.write).toHaveBeenCalledTimes(1);
    await bridge.close();
  });

  it('SSE 写入抛错后销毁连接并清理订阅', async () => {
    const { store, subscribe, unsubscribe } = fixture();
    const bridge = await startLocalBridge(store, 'index.html', 0);
    const socket = captureSseRequest();
    await socket.receive();
    socket.res.write.mockImplementationOnce(() => { throw new Error('写入失败'); });
    expect(() => subscribe.mock.calls[0][0]({ revision: 2, source: 'test' })).not.toThrow();
    expect(socket.res.destroy).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await bridge.close();
  });

  it('每次心跳检查外部状态，关闭时清理心跳', async () => {
    const { store, reloadIfChangedOnDisk } = fixture();
    const bridge = await startLocalBridge(store, 'index.html', 0);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const socket = captureSseRequest();
      await socket.receive();
      vi.advanceTimersByTime(15_000);
      expect(reloadIfChangedOnDisk).toHaveBeenCalledTimes(1);
      expect(socket.res.write).toHaveBeenLastCalledWith(': ping\n\n');
      await bridge.close();
      vi.advanceTimersByTime(15_000);
      expect(reloadIfChangedOnDisk).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('响应头发送后捕获异常时直接销毁连接', async () => {
    const { store, subscribe } = fixture();
    subscribe.mockImplementationOnce(() => { throw new Error('订阅失败'); });
    const bridge = await startLocalBridge(store, 'index.html', 0);
    const socket = captureSseRequest();
    await expect(socket.receive()).resolves.toBeUndefined();
    expect(socket.res.writeHead).toHaveBeenCalledTimes(1);
    expect(socket.res.destroy).toHaveBeenCalledTimes(1);
    await bridge.close();
  });

  it('在读取请求体前拒绝超限 Content-Length，并关闭连接', async () => {
    const { store } = fixture();
    const bridge = await startLocalBridge(store, 'index.html', 0);
    const result = await new Promise<IncomingMessage>((resolve, reject) => {
      const outgoing = request(`${bridge.url}/api/state`, {
        method: 'POST',
        headers: { 'content-length': 64 * 1024 * 1024 + 1, 'content-type': 'application/json' },
      }, resolve);
      outgoing.on('error', reject);
      outgoing.end();
    });
    expect(result.statusCode).toBe(413);
    expect(result.headers.connection).toBe('close');
    result.resume();
    await bridge.close();
  });

  it('首页禁止嵌入 iframe', async () => {
    const { store } = fixture();
    const bridge = await startLocalBridge(store, 'index.html', 0);
    const response = await fetch(bridge.url);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    await response.text();
    await bridge.close();
  });
});

it('限制并发写入，解析失败或连接中止后立即归还配额', async () => {
  const { store } = fixture();
  const bridge = await startLocalBridge(store, 'index.html', 0);
  function holdWrite(length?: number, body?: Buffer) {
    const socket = captureSseRequest();
    let finish!: (value: Buffer | PromiseLike<Buffer>) => void;
    const incoming = new Promise<Buffer>(resolve => { finish = resolve; });
    Object.assign(socket.req, {
      method: 'POST', url: '/api/state',
      headers: { host: 'localhost', 'content-type': 'application/json', 'content-length': length },
      iterator: async function* () { yield body ?? await incoming; },
    });
    return { ...socket, finish, done: socket.receive() };
  }

  const stalled = Array.from({ length: 4 }, () => holdWrite());
  try {
    const refused = holdWrite(undefined, Buffer.from('{}'));
    await refused.done;
    expect(refused.res.writeHead).toHaveBeenCalledWith(503, expect.any(Object));
    const error = Promise.reject(new Error('读取中止'));
    stalled[0].finish(error);
    await stalled[0].done;
    const malformed = holdWrite(undefined, Buffer.from('{'));
    await malformed.done;
    expect(malformed.res.writeHead).toHaveBeenCalledWith(400, expect.any(Object));
  } finally {
    stalled.slice(1).forEach(write => write.finish(Buffer.from('{')));
    await Promise.all(stalled.map(write => write.done));
    await bridge.close();
  }
});

it('合计已声明与实际接收的流量，拒绝超过共享请求体预算', async () => {
  const { store } = fixture();
  const bridge = await startLocalBridge(store, 'index.html', 0);
  const limit = 64 * 1024 * 1024;
  const waiters: Array<() => void> = [];
  function send(length?: number, hold = false) {
    const socket = captureSseRequest();
    Object.assign(socket.req, {
      method: 'POST', url: '/api/state',
      headers: { host: 'localhost', 'content-type': 'application/json', 'content-length': length },
      iterator: async function* () {
        if (hold) await new Promise<void>(resolve => { waiters.push(resolve); });
        yield Buffer.from('{');
      },
    });
    return { ...socket, done: socket.receive() };
  }
  const first = send(limit, true);
  const second = send(limit, true);
  try {
    for (const length of [undefined, 1]) {
      const refused = send(length);
      await refused.done;
      expect(refused.res.writeHead).toHaveBeenCalledWith(413, expect.any(Object));
    }
    waiters[0]();
    await first.done;
    const retry = send(limit);
    await retry.done;
    expect(retry.res.writeHead).toHaveBeenCalledWith(400, expect.any(Object));
  } finally {
    waiters.forEach(release => release());
    await Promise.all([first.done, second.done]);
    await bridge.close();
  }
});

it('限制 SSE 客户端数量，并让全部连接共用一个轮询定时器', async () => {
  const { store, reloadIfChangedOnDisk } = fixture();
  const bridge = await startLocalBridge(store, 'index.html', 0);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const clients = Array.from({ length: 33 }, captureSseRequest);
    await Promise.all(clients.map(socket => socket.receive()));
    expect(clients[32].res.writeHead).toHaveBeenCalledWith(503, expect.any(Object));
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(15_000);
    expect(reloadIfChangedOnDisk).toHaveBeenCalledTimes(1);
    clients.slice(0, 32).forEach(socket => socket.res.emit('close'));
    expect(vi.getTimerCount()).toBe(0);
    await captureSseRequest().receive();
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    await bridge.close();
    vi.useRealTimers();
  }
});

it('SSE 背压时合并版本，排空后补发最新事件并断开持续阻塞的客户端', async () => {
  const { store, subscribe, unsubscribe } = fixture();
  const bridge = await startLocalBridge(store, 'index.html', 0);
  vi.useFakeTimers();
  try {
    const socket = captureSseRequest();
    socket.res.write.mockReturnValueOnce(false);
    await socket.receive();
    const send = subscribe.mock.calls[0][0];
    send({ revision: 2, source: '测试' });
    send({ revision: 3, source: '测试' });
    expect(socket.res.write).toHaveBeenCalledTimes(1);
    socket.res.emit('drain');
    expect(socket.res.write).toHaveBeenCalledTimes(2);
    expect(socket.res.write).toHaveBeenLastCalledWith(expect.stringContaining('"revision":3'));
    socket.res.write.mockReturnValueOnce(false);
    send({ revision: 4, source: '测试' });
    vi.advanceTimersByTime(15_000);
    expect(socket.res.destroy).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await bridge.close();
    vi.useRealTimers();
  }
});
