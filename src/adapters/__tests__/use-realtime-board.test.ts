import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialDocument, type AtelierBoardDocument, type DraftElement, type ReferenceAsset } from '../../core/schema';
import { buildSubmissionContent } from '../mcp-app';
import { connectLiveBridge } from '../live-bridge';
import { connectMcpApp } from '../mcp-app';
import { SyncConflictError, SyncPayloadTooLargeError, UNCHANGED_IMAGE_REF, type RealtimeChannel, type RealtimeState } from '../port';
import { restoreRemoteImages, useRealtimeBoard } from '../use-realtime-board';

describe('远端画板图片缓存', () => {
  const imageDataUrl = 'data:image/png;base64,AA==';
  const targetImageDataUrl = 'data:image/png;base64,BB==';
  const imageHash = '0123456789abcdef';
  const targetImageHash = 'fedcba9876543210';
  const cache = { imageDataUrl, targetImageDataUrl, knownImageHash: imageHash, knownTargetImageHash: targetImageHash };
  const doc = createInitialDocument();
  const wire = { ...doc, critique: {
    ...doc.critique, imageDataUrl: UNCHANGED_IMAGE_REF, targetImageDataUrl: UNCHANGED_IMAGE_REF,
  } };

  it('独立还原底图和目标图，保持远端文档不可变', () => {
    const restored = restoreRemoteImages(wire, { imageHash, targetImageHash }, cache);
    expect(restored.critique).toMatchObject({ imageDataUrl, targetImageDataUrl });
    expect(wire.critique.imageDataUrl).toBe(UNCHANGED_IMAGE_REF);
  });

  it('拒绝使用哈希不匹配的缓存', () => {
    expect(() => restoreRemoteImages(wire, { imageHash: targetImageHash, targetImageHash }, cache)).toThrow();
  });

  it('按素材 ID 和哈希还原参考图，保留其他新图', () => {
    const first: ReferenceAsset = { id: 'ref-a', code: 'A', name: '背景', imageDataUrl, naturalWidth: 10, naturalHeight: 20 };
    const second: ReferenceAsset = { ...first, id: 'ref-b', code: 'B', imageDataUrl: targetImageDataUrl };
    const document = { ...doc, references: [{ ...first, imageDataUrl: UNCHANGED_IMAGE_REF }, second] };
    const hashes = { 'ref-a': imageHash, 'ref-b': targetImageHash };
    const local = { references: new Map([['ref-a', imageDataUrl]]), knownReferenceHashes: hashes };
    const restored = restoreRemoteImages(document, { referenceHashes: hashes }, local);
    expect(restored.references).toEqual([first, second]);
    expect(restored.references?.[1]).toBe(second);
    expect(document.references[0].imageDataUrl).toBe(UNCHANGED_IMAGE_REF);
    expect(() => restoreRemoteImages(document, { referenceHashes: { 'ref-a': targetImageHash } }, local)).toThrow('缓存不一致');
  });

  it('参考素材提交时按主画布和拼版顺序附图，迭代复原保留目标对比', () => {
    const images = (content: ReturnType<typeof buildSubmissionContent>) => content.flatMap(block => block.type === 'image' ? [block.data] : []);
    expect(images(buildSubmissionContent(doc, 'AA==', 'BB=='))).toEqual(['AA==', 'BB==']);
    const restore = { ...doc, mode: 'critique' as const, critique: { ...doc.critique, strategy: 'iterative-restore' as const, targetImageDataUrl } };
    expect(images(buildSubmissionContent(restore, 'AA==', 'CC=='))).toEqual(['BB==', 'AA==', 'CC==']);
    expect(images(buildSubmissionContent(doc, 'A'.repeat(4 * 1024 * 1024 + 4), 'BB=='))).toEqual(['BB==']);
  });

  it('远端发送完整图片或清除图片时不读取缓存', () => {
    const next = { ...doc, critique: { ...doc.critique, imageDataUrl: targetImageDataUrl } };
    expect(restoreRemoteImages(next, { imageHash: targetImageHash }, cache)).toBe(next);
  });
});

const hooks = vi.hoisted(() => {
  type Slot = { value?: unknown; deps?: readonly unknown[]; cleanup?: () => void };
  const slots: Slot[] = [];
  let index = 0;
  let effects: (() => void)[] = [];
  const next = () => slots[index++] ?? (slots[index - 1] = {});
  function changed(slot: Slot, deps: readonly unknown[]) {
    const result = !slot.deps || deps.some((dep, i) => !Object.is(dep, slot.deps?.[i]));
    slot.deps = deps;
    return result;
  }
  return {
    render<T>(render: () => T) {
      index = 0;
      effects = [];
      const result = render();
      effects.forEach(effect => effect());
      return result;
    },
    reset() {
      slots.forEach(slot => slot.cleanup?.());
      slots.length = 0;
    },
    useState(initial: unknown) {
      const slot = next();
      if (!('value' in slot)) slot.value = initial;
      return [slot.value, (value: unknown) => {
        slot.value = typeof value === 'function' ? value(slot.value) : value;
      }];
    },
    useRef(initial: unknown) {
      const slot = next();
      return slot.value ??= { current: initial };
    },
    useCallback(callback: unknown, deps: readonly unknown[]) {
      const slot = next();
      if (changed(slot, deps)) slot.value = callback;
      return slot.value;
    },
    useEffect(effect: () => (() => void) | undefined, deps: readonly unknown[]) {
      const slot = next();
      if (changed(slot, deps)) effects.push(() => {
        slot.cleanup?.();
        slot.cleanup = effect();
      });
    },
  };
});

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...hooks }));
vi.mock('../live-bridge', () => ({ connectLiveBridge: vi.fn() }));
vi.mock('../mcp-app', async importOriginal => ({
  ...await importOriginal<typeof import('../mcp-app')>(),
  connectMcpApp: vi.fn(),
}));

describe('实时画板连接和快照同步', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('location', new URL('https://atelier.example/board/'));
    const window = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, parent: undefined as unknown };
    window.parent = window;
    vi.stubGlobal('window', window);
    vi.mocked(connectLiveBridge).mockReset();
    vi.mocked(connectMcpApp).mockReset();
  });

  afterEach(() => {
    hooks.reset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function fixture(initial: RealtimeState | Promise<RealtimeState>) {
    let doc = createInitialDocument();
    let remoteChanged: ((revision?: number) => void) | undefined;
    const replace = vi.fn((next: AtelierBoardDocument, _meta: { overwroteLocalEdits: boolean }) => { doc = next; });
    const snapshot = vi.fn(async (_doc: AtelierBoardDocument) => ({ dataUrl: 'data:image/png;base64,AA==' }));
    const pushState = vi.fn<RealtimeChannel['pushState']>().mockResolvedValue({ revision: 2, annotatedPngStale: false });
    const pullState = vi.fn<RealtimeChannel['pullState']>().mockImplementation(async () => initial);
    const bridge: RealtimeChannel = {
      mode: 'local-bridge', status: 'connected', canAttach: false, pullState, pushState,
      submitToStudio: vi.fn(),
      subscribeRemote(listener) { remoteChanged = listener; return vi.fn(); },
      close: vi.fn(),
    };
    vi.mocked(connectLiveBridge).mockResolvedValue(bridge);
    return {
      render: () => hooks.render(() => useRealtimeBoard(doc, replace, snapshot)),
      edit: (updates: Partial<AtelierBoardDocument>) => { doc = { ...doc, ...updates }; return doc; },
      replace, snapshot, pullState, pushState, bridge,
      notify: (revision?: number) => remoteChanged?.(revision),
    };
  }

  it.each<[string, Partial<AtelierBoardDocument>]>([
    ['相机', { camera: { horizon: { enabled: true, y: 0.4 } } }],
    ['草图', { sketches: [{ id: 'stroke', kind: 'flow', points: [[0, 0], [12, 12]], label: '', comment: '' }] }],
    ['色板', { palette: { swatches: [{ hex: '#ff0000', role: 'dominant', weight: 60 }] } }],
  ])('只修改%s也会重新渲染标注图', async (_name, edit) => {
    const board = fixture({ revision: 1, document: createInitialDocument() });
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    const changed = board.edit(edit);
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.snapshot).toHaveBeenCalledExactlyOnceWith(changed);
    expect(board.pushState).toHaveBeenCalledWith(expect.objectContaining(edit), {
      baseRevision: 1, annotatedPngBase64: 'AA==', referenceSheetPngBase64: undefined,
    });
  });


  it.each([false, true])('提示词回写保留本地未同步位置，冲突拉取=%s', async afterConflict => {
    const layer: DraftElement = {
      id: 'box', label: '主体', caption: '', kind: 'subject', bbox: [32, 32, 128, 128], locked: false, zIndex: 1,
    };
    const document = createInitialDocument(undefined, 'en');
    document.draftElements = [layer];
    const imageHash = 'initial-image';
    const imageDataUrl = 'data:image/png;base64,AA==';
    document.critique.imageDataUrl = imageDataUrl;
    const board = fixture({ revision: 1, layoutRevision: 1, document, imageHash });
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    const moved: DraftElement = { ...layer, bbox: [160, 64, 256, 160] };
    board.edit({ draftElements: [moved] });
    board.render();

    const sourceContext = { source: 'atelier-ai' as const, positivePrompt: 'Prompt for the first composition' };
    const incoming = structuredClone(document);
    incoming.locale = 'zh';
    incoming.critique = {
      ...incoming.critique,
      imageDataUrl: afterConflict ? imageDataUrl : UNCHANGED_IMAGE_REF,
      round: 2,
      sourceContext,
    };
    board.pullState.mockResolvedValueOnce({ revision: 2, layoutRevision: 1, document: incoming, imageHash });
    if (afterConflict) {
      board.pushState.mockRejectedValueOnce(new SyncConflictError('en'));
      await vi.advanceTimersByTimeAsync(400);
    } else {
      board.notify(2);
      await vi.advanceTimersByTimeAsync(0);
    }

    expect(board.replace).toHaveBeenLastCalledWith(expect.objectContaining({
      draftElements: [moved], locale: 'en', critique: expect.objectContaining({
        imageDataUrl, round: 2, sourceContext: { ...sourceContext, basedOnOlderLayout: true },
      }),
    }), {
      overwroteLocalEdits: false, mergedPrompt: true,
      promptMatchedDocument: expect.objectContaining({ draftElements: [layer], locale: 'zh' }),
    });
    board.pushState.mockClear();
    board.pushState.mockResolvedValueOnce({ revision: 3, layoutRevision: 2 });
    board.render();
    await vi.advanceTimersByTimeAsync(399);
    expect(board.pushState).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(board.pushState).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draftElements: [moved], locale: 'en', critique: expect.objectContaining({
        imageDataUrl: UNCHANGED_IMAGE_REF, sourceContext: { ...sourceContext, basedOnOlderLayout: true },
      }),
    }), expect.objectContaining({ baseRevision: 2, annotatedPngBase64: 'AA==' }));
  });

  it('收到过期标记时补传标注图，状态查询可以省略文档', async () => {
    const document = createInitialDocument();
    const board = fixture({ revision: 1, document });
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.pushState).not.toHaveBeenCalled();

    board.pullState.mockResolvedValueOnce({ revision: 1, annotatedPngStale: true });
    board.notify();
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.snapshot).toHaveBeenCalledExactlyOnceWith(document);
    expect(board.pushState).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'draft' }),
      expect.objectContaining({ baseRevision: 1, annotatedPngBase64: 'AA==' }));
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.pushState).toHaveBeenCalledTimes(1);
  });

  it('写入回执首次标记过期时自动补传标注图', async () => {
    const document = createInitialDocument();
    const board = fixture({ revision: 1, document });
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    const edited = board.edit({ summary: { ...document.summary, caption: '描述更新' } });
    board.pushState.mockResolvedValueOnce({ revision: 2, annotatedPngStale: true });
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.snapshot).not.toHaveBeenCalled();
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.snapshot).toHaveBeenCalledExactlyOnceWith(edited);
    expect(board.pushState).toHaveBeenLastCalledWith(expect.objectContaining({ summary: edited.summary }),
      expect.objectContaining({ baseRevision: 2, annotatedPngBase64: 'AA==' }));
  });

  it('首次载入的远端标注图已过期时自动补传', async () => {
    const document = createInitialDocument();
    const board = fixture({ revision: 1, document, annotatedPngStale: true });
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.snapshot).toHaveBeenCalledExactlyOnceWith(document);
  });

  it('补传标注图时保留远端文档语言和本地界面语言', async () => {
    const board = fixture({ revision: 1, document: createInitialDocument(undefined, 'en') });
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    const document = createInitialDocument(undefined, 'zh');
    board.pullState.mockResolvedValueOnce({ revision: 2, document, annotatedPngStale: true });
    board.notify(2);
    await vi.advanceTimersByTimeAsync(0);
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.replace).toHaveBeenLastCalledWith(expect.objectContaining({ locale: 'en' }),
      { overwroteLocalEdits: false });
    expect(board.snapshot).toHaveBeenCalledExactlyOnceWith(document);
    expect(board.pushState).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ locale: 'zh' }),
      expect.objectContaining({ baseRevision: 2, annotatedPngBase64: 'AA==' }));
  });

  it.each([0, 3])('首次连接时按远端 revision=%i 保护或提示握手期间的本地编辑', async revision => {
    let complete!: (state: RealtimeState) => void;
    const board = fixture(new Promise(resolve => { complete = resolve; }));
    const document = createInitialDocument();
    if (revision) document.summary.caption = '已有远端内容';
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    const local = board.edit({ summary: { ...document.summary, caption: '握手期间的本地草稿' } });
    board.render();
    complete({ revision, document, bridgeUrl: 'https://atelier.example/board/' });
    await vi.advanceTimersByTimeAsync(0);

    expect(board.render().bridgeUrl).toBe('https://atelier.example/board/');
    await vi.advanceTimersByTimeAsync(400);
    if (revision) {
      expect(board.replace).toHaveBeenCalledExactlyOnceWith(document, { overwroteLocalEdits: true });
      expect(board.pushState).not.toHaveBeenCalled();
    } else {
      expect(board.replace).not.toHaveBeenCalled();
      expect(board.pushState).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ summary: local.summary }),
        expect.objectContaining({ baseRevision: 0 }));
    }
  });

  it('初始版本号为零但已有内容时使用覆盖提示', async () => {
    const document = createInitialDocument();
    document.summary.caption = '已有远端内容';
    const board = fixture({ revision: 0, document });
    board.render();
    board.edit({ summary: { ...document.summary, caption: '本地内容' } });
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    expect(board.replace).toHaveBeenCalledExactlyOnceWith(document, { overwroteLocalEdits: true });
  });

  it.each([true, false])('连通性探测为同源=%s 时使用对应的宿主优先级', async sameOrigin => {
    const board = fixture({ revision: 0, document: createInitialDocument() });
    window.parent = {
      get location() {
        if (!sameOrigin) throw new DOMException('不是同源页面', 'SecurityError');
        return location;
      },
    } as unknown as Window;
    const mcp = { ...board.bridge, mode: 'mcp-app' as const };
    vi.mocked(connectMcpApp).mockResolvedValue(mcp);
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    expect(board.render().channel).toBe(sameOrigin ? board.bridge : mcp);
    expect(sameOrigin ? connectMcpApp : connectLiveBridge).not.toHaveBeenCalled();
  });

  it('自动同步遇到 413 时显示传输预算提示', async () => {
    const board = fixture({ revision: 1, document: createInitialDocument() });
    board.pushState.mockRejectedValueOnce(new SyncPayloadTooLargeError('zh'));
    board.render();
    await vi.advanceTimersByTimeAsync(0);
    board.edit({ camera: { shotSize: 'wide' } });
    board.render();
    await vi.advanceTimersByTimeAsync(400);
    expect(board.render().status).toContain('64 MiB');
  });
});
