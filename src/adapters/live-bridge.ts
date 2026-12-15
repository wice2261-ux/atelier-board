import { translateCore } from '../i18n/registry';
import { resolveBoardLocale, type BoardLocale } from '../core/schema';
import { SyncConflictError, SyncPayloadTooLargeError, type RealtimeChannel, type RealtimeReceipt, type RealtimeState } from './port';

export async function connectLiveBridge(getLocale: () => BoardLocale = resolveBoardLocale): Promise<RealtimeChannel | undefined> {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  const endpoint = (path: string) => new URL(path, location.href).toString();
  try {
    const response = await fetch(endpoint('api/health'), { signal: AbortSignal.timeout(1200) });
    if (!response.ok || (await response.json()).mode !== 'local-bridge') return;
  } catch {
    return;
  }

  const source = crypto.randomUUID();
  let events: EventSource | undefined;
  async function request<T>(path: string, options?: RequestInit): Promise<T> {
    const response = await fetch(endpoint(path), { cache: 'no-store', ...options });
    if (response.status === 409) throw new SyncConflictError(getLocale());
    if (response.status === 413) throw new SyncPayloadTooLargeError(getLocale());
    if (!response.ok) throw new Error(translateCore(getLocale(), 'bridge.requestFailed'));
    return await response.json() as T;
  }
  const pushState: RealtimeChannel['pushState'] = (document, options) => request<RealtimeReceipt>('api/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ document, ...options, source }),
  });

  return {
    mode: 'local-bridge',
    status: 'connected',
    canAttach: false,
    pullState: () => request<RealtimeState>('api/state'),
    pushState,
    async submitToStudio({ wireDocument }, options) {
      const locale = resolveBoardLocale(wireDocument.locale);
      const { attach: _attach, ...sync } = options;
      const receipt = await pushState(wireDocument, { ...sync, submitted: true });
      try {
        if (window.parent && window.parent !== window && window.parent.location.origin === location.origin) {
          window.parent.postMessage({
            type: 'atelier-board:submit',
            revision: receipt.revision,
            attach: Boolean(options.attach),
            mode: wireDocument.mode,
            prompt: wireDocument.mode === 'critique'
              ? translateCore(locale, 'bridge.submitCritique')
              : translateCore(locale, 'bridge.submitDraft'),
          }, location.origin);
        }
      } catch {
        // 父页面无法访问时，保留已保存的提交结果。
      }
      return { ...receipt, message: translateCore(locale, 'bridge.submittedLocal') };
    },
    subscribeRemote(listener) {
      const stream = events = new EventSource(endpoint('api/events'));
      function onState(event: Event) {
        const update = JSON.parse((event as MessageEvent<string>).data) as { revision: number; source?: string };
        if (update.source !== source) listener(update.revision);
      }
      const onOpen = () => listener();
      stream.addEventListener('state', onState);
      stream.addEventListener('open', onOpen);
      return () => {
        stream.removeEventListener('state', onState);
        stream.removeEventListener('open', onOpen);
        stream.close();
      };
    },
    close() { events?.close(); },
  };
}
