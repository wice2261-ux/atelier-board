import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { RevisionConflict, StateStore, syncInput } from './state-store';

const MAX_INFLIGHT_WRITES = 4;
const MAX_INFLIGHT_BYTES = 128 * 1024 * 1024;
const MAX_SSE_CLIENTS = 32;
const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const SSE_INTERVAL_MS = 15_000;

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function json(response: ServerResponse, status: number, body: object) {
  if (response.headersSent || response.writableEnded || response.destroyed) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...([413, 429, 503].includes(status) && { Connection: 'close' }),
  });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage, reserve: (length: number) => void): Promise<unknown> {
  const limit = MAX_REQUEST_BYTES;
  if (Number(request.headers['content-length']) > limit) {
    throw new RequestError(413, '画板数据超过 64 MiB');
  }
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, '请使用 application/json');
  }
  reserve(Number(request.headers['content-length']) || 0);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += data.length;
    if (length > limit) {
      request.resume();
      throw new RequestError(413, '画板数据超过 64 MiB');
    }
    reserve(length);
    chunks.push(data);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new RequestError(400, '请求 JSON 无效'); }
}

export interface BridgeHandlerOptions {
  /** 挂载前缀，空字符串表示根路径。 */
  prefix?: string;
  /** 允许同源页面嵌入画板。 */
  allowSameOriginFrame?: boolean;
}

export function createBridgeHandler(store: StateStore, htmlPath: string, options: BridgeHandlerOptions = {}) {
  const prefix = (options.prefix ?? '').replace(/\/+$/, '');
  const streams = new Map<ServerResponse, { close: () => void; ping: () => void }>();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let inflightWrites = 0;
  let inflightBytes = 0;
  let closed = false;
  async function handler(request: IncomingMessage, response: ServerResponse) {
    const [pathname, ...query] = (request.url ?? '').split('?');
    const path = pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : undefined;
    let abortStream: (() => void) | undefined;
    try {
      const host = request.headers.host;
      const origin = request.headers.origin;
      if (!host || !/^(\[::1\]|127\.0\.0\.1|localhost)(:\d+)?$/i.test(host) ||
          (origin !== undefined && origin !== `http://${host}` && origin !== `https://${host}`)) {
        json(response, 403, { error: 'Local Bridge 仅接受本机同源请求' });
        return;
      }

      if (closed) {
        json(response, 503, { error: '画板桥接已关闭' });
      } else if (request.method === 'GET' && prefix && pathname === prefix) {
        response.writeHead(302, { Location: [`${prefix}/`, ...query].join('?') });
        response.end();
      } else if (request.method === 'GET' && path === '/') {
        const html = await readFile(htmlPath);
        if (response.headersSent || response.writableEnded || response.destroyed) return;
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': options.allowSameOriginFrame ? 'SAMEORIGIN' : 'DENY',
          'Content-Security-Policy': options.allowSameOriginFrame ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
        });
        response.end(html);
      } else if (request.method === 'GET' && path === '/api/health') {
        json(response, 200, { ok: true, mode: 'local-bridge', revision: store.state.revision });
      } else if (request.method === 'GET' && path === '/api/state') {
        const { document, revision, layoutRevision = 0, lastSubmittedAt, annotatedPngStale, referenceSheetStale,
          sketchControlPngStale, maskControlPngStale, sketchControlPngPath, maskControlPngPath } = store.state;
        json(response, 200, { document, revision, layoutRevision, lastSubmittedAt, annotatedPngStale, referenceSheetStale,
          sketchControlPngStale, maskControlPngStale,
          ...(sketchControlPngPath && { sketchControlPngSaved: true }),
          ...(maskControlPngPath && { maskControlPngSaved: true }),
        });
      } else if (request.method === 'POST' && path === '/api/state') {
        if (inflightWrites >= MAX_INFLIGHT_WRITES) throw new RequestError(503, '同步请求过多，请稍后重试');
        inflightWrites++;
        let reserved = 0;
        try {
          const parsed = syncInput.safeParse(await readJson(request, length => {
            const extra = Math.max(0, length - reserved);
            if (inflightBytes + extra > MAX_INFLIGHT_BYTES) throw new RequestError(413, '同步请求总数据量超过 128 MiB');
            reserved += extra;
            inflightBytes += extra;
          }));
          if (!parsed.success) throw new RequestError(400, '同步参数无效');
          const { revision, layoutRevision = 0, lastSubmittedAt, annotatedPngStale, referenceSheetStale,
            sketchControlPngStale, maskControlPngStale, sketchControlPngPath, maskControlPngPath } = store.sync(parsed.data, 'local-bridge');
          json(response, 200, { revision, layoutRevision, lastSubmittedAt, annotatedPngStale, referenceSheetStale,
            sketchControlPngStale, maskControlPngStale,
            ...(sketchControlPngPath && { sketchControlPngSaved: true }),
            ...(maskControlPngPath && { maskControlPngSaved: true }),
          });
        } finally {
          inflightBytes -= reserved;
          inflightWrites--;
        }
      } else if (request.method === 'GET' && path === '/api/events') {
        if (streams.size >= MAX_SSE_CLIENTS) throw new RequestError(503, '画板事件连接已满，请稍后重试');
        let unsubscribe: (() => void) | undefined;
        let backpressureTimer: ReturnType<typeof setTimeout> | undefined;
        let pendingEvent: string | undefined;
        function cleanup() {
          if (!streams.delete(response)) return;
          unsubscribe?.();
          clearTimeout(backpressureTimer);
          response.off('drain', onDrain);
          request.off('error', abort);
          response.off('error', abort);
          if (!streams.size) {
            clearInterval(heartbeat);
            heartbeat = undefined;
          }
        }
        function abort() {
          cleanup();
          if (!response.destroyed && !response.writableEnded) response.destroy();
        }
        function onDrain() {
          clearTimeout(backpressureTimer);
          backpressureTimer = undefined;
          const data = pendingEvent;
          pendingEvent = undefined;
          if (data) safeWrite(data, true);
        }
        function safeWrite(data: string, isEvent = false) {
          if (!streams.has(response) || response.writableEnded || response.destroyed) return;
          if (backpressureTimer) {
            if (isEvent) pendingEvent = data;
            return;
          }
          try {
            if (response.write(data) === false) {
              backpressureTimer = setTimeout(abort, SSE_INTERVAL_MS).unref();
              response.once('drain', onDrain);
            }
          } catch { abort(); }
        }
        function sendEvent(event: { revision: number; source: string }) {
          safeWrite('event: state\ndata: ' + JSON.stringify(event) + '\n\n', true);
        }
        streams.set(response, {
          ping: () => safeWrite(': ping\n\n'),
          close: () => {
            if (backpressureTimer) return abort();
            cleanup();
            if (!response.destroyed && !response.writableEnded) response.end();
          },
        });
        abortStream = abort;
        request.on('error', abort);
        response.on('error', abort);
        response.once('close', cleanup);
        response.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        const initialRevision = store.state.revision;
        unsubscribe = store.subscribe(sendEvent);
        heartbeat ??= setInterval(() => {
          store.reloadIfChangedOnDisk();
          for (const stream of streams.values()) stream.ping();
        }, SSE_INTERVAL_MS).unref();
        sendEvent({ revision: initialRevision, source: 'bridge' });
      } else {
        json(response, 404, { error: '接口不存在' });
      }
    } catch (error) {
      if (abortStream) {
        abortStream();
        return;
      }
      if (response.writableEnded || response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof RevisionConflict) {
        json(response, 409, { error: error.message, revision: error.revision });
      } else if (error instanceof RequestError) {
        json(response, error.status, { error: error.message });
      } else {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        const status = path === '/' && code === 'ENOENT' ? 404 : code ? 500 : 400;
        if (status === 500) console.error('Local Bridge 请求失败', error);
        const message = status === 500 ? '画板文件读写失败' : error instanceof Error ? error.message : '请求失败';
        json(response, status, { error: message });
      }
    }
  }

  function close() {
    closed = true;
    for (const stream of streams.values()) stream.close();
  }
  return { handler, close };
}

export async function startLocalBridge(store: StateStore, htmlPath: string, port: number) {
  const bridge = createBridgeHandler(store, htmlPath);
  const server = createServer(bridge.handler);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : port}`;
  let closing: Promise<void> | undefined;
  function close() {
    return closing ??= new Promise<void>((resolve, reject) => {
      bridge.close();
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections?.();
    });
  }
  return { url, close };
}
