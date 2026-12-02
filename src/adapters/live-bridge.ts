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
    if (!response.ok) throw new Error(getLocale() === 'en' ? 'Local Bridge request failed' : 'Local Bridge 请求失败');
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
      const english = resolveBoardLocale(wireDocument.locale) === 'en';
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
              ? english
                ? 'I submitted the latest critique on Atelier Board. Please call get_board_state to read the annotated image and semantic context, then continue reviewing.'
                : '我已在 Atelier Board 提交了最新出图差异评审，请调用 get_board_state 读取最新标注图与语义稿，继续分析并给出修改方案。'
              : english
                ? 'I submitted the latest draft layout on Atelier Board. Please call get_board_state to read the annotated image and semantic context, then continue discussing the layout and generate a prompt.'
                : '我已在 Atelier Board 提交了最新构图草案，请调用 get_board_state 读取最新标注图与语义稿，继续讨论并生成提示词。',
          }, location.origin);
        }
      } catch {
        // 父页面无法访问时，保留已保存的提交结果。
      }
      return { ...receipt, message: english ? 'Submitted to Local Bridge' : '已提交到 Local Bridge' };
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
