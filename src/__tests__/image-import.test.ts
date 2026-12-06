import { createElement, type useReducer } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App, { historyReducer } from '../App';
import type { Stage, StageHandle } from '../canvas/Stage';
import type { useRealtimeBoard } from '../adapters/use-realtime-board';
import { MAX_SCAN_BYTES } from '../core/comfy-metadata';
import { createPromptHistoryEntry } from '../core/prompt-history';
import { createInitialDocument } from '../core/schema';

type History = Parameters<typeof historyReducer>[0];
type Action = Parameters<typeof historyReducer>[1];
const board = vi.hoisted(() => ({
  history: undefined as History | undefined,
  load: undefined as ((file: File) => Promise<void>) | undefined,
  cancelGesture: vi.fn(() => true),
  replaceRemote: undefined as Parameters<typeof useRealtimeBoard>[1] | undefined,
  stage: undefined as Parameters<typeof Stage>[0] | undefined,
  parse: vi.fn(),
  decode: vi.fn(),
  dataUrl: '',
  live: false,
  effects: [] as (() => void | (() => void))[],
  loadReferences: undefined as ((files: File[]) => Promise<void>) | undefined,
  decodeReference: vi.fn(),
  drawImage: vi.fn(),
  encode: vi.fn(),
}));

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: (effect: () => void | (() => void)) => { board.effects.push(effect); },
  useReducer: ((reducer: typeof historyReducer) => [
    board.history,
    (action: Action) => { board.history = reducer(board.history!, action); },
  ]) as unknown as typeof useReducer,
}));
vi.mock('../canvas/Stage', () => ({
  Stage: (props: Parameters<typeof Stage>[0]) => {
    board.stage = props;
    (props.ref as { current: StageHandle }).current = { cancelGesture: board.cancelGesture };
    return null;
  },
}));
vi.mock('../adapters/use-realtime-board', () => ({
  useRealtimeBoard: (_doc: History['present'], replaceRemote: Parameters<typeof useRealtimeBoard>[1]) => {
    board.replaceRemote = replaceRemote;
    return board.live ? { channel: { mode: 'bridge' } } : {};
  },
}));
vi.mock('../core/image-metadata', () => ({ parseImageMetadata: board.parse }));
vi.mock('../canvas/reference-image', () => ({ loadCompressedReferenceFile: board.decodeReference }));
vi.mock('../ui/Sidebar', () => ({
  Sidebar: ({ image, addReferences }: { image: typeof board.load; addReferences: typeof board.loadReferences }) => {
    board.load = image;
    board.loadReferences = addReferences;
    return null;
  },
}));

function openBoard(amend?: (doc: History['present']) => void) {
  const initial = createInitialDocument(undefined, 'zh');
  const sourceContext = { source: 'a1111-png' as const, positivePrompt: '待归档基线' };
  board.history = {
    past: [], future: [],
    present: {
      ...initial, mode: 'critique',
      critique: {
        ...initial.critique, sourceContext, imageName: '旧图.png',
        history: [createPromptHistoryEntry({ ...sourceContext, positivePrompt: '更早的快照' }, { round: 1 })],
      },
    },
  };
  amend?.(board.history.present);
  renderToStaticMarkup(createElement(App));
  return board.load!;
}

function imageFile(size: number, name = '新图.png') {
  return { name, size, arrayBuffer: vi.fn(async () => new ArrayBuffer(1)) } as unknown as File;
}

const pendingReads: (() => void)[] = [];
beforeEach(() => {
  pendingReads.length = 0;
  board.effects.length = 0;
  board.decodeReference.mockReset();
  board.cancelGesture.mockClear();
  board.decode.mockReset().mockResolvedValue(undefined);
  board.parse.mockReset().mockResolvedValue(null);
  board.dataUrl = 'data:image/png;base64,new';
  board.live = false;
  board.encode.mockReset();
  board.drawImage.mockClear();
  vi.stubGlobal('FileReader', class {
    result = board.dataUrl;
    onload?: () => void;
    readAsDataURL() { pendingReads.push(() => this.onload?.()); }
  });
  vi.stubGlobal('Image', class {
    naturalWidth = 512;
    naturalHeight = 768;
    decode = board.decode;
  });
});
afterEach(() => vi.unstubAllGlobals());

it('同画幅远端替换先取消活动手势，再替换文档', () => {
  openBoard();
  const present = board.history!.present;
  const next = { ...present, summary: { ...present.summary, caption: '远端' } };
  board.cancelGesture.mockImplementationOnce(() => {
    expect(board.history!.present).toBe(present);
    return true;
  });
  board.replaceRemote!(next, { overwroteLocalEdits: false });
  expect(board.cancelGesture).toHaveBeenCalledOnce();
  expect(board.history!.present).toBe(next);
});

it('App 提交前限制草图坐标，并拒绝限制后重合的笔画', () => {
  openBoard();
  const initial = board.history!.present;
  board.stage!.onCreateSketch!('flow', [[-10, 5], [-1, 5]]);
  expect(board.history!.present).toBe(initial);
  board.stage!.onCreateSketch!('flow', [[-10, 5], [initial.canvas.width + 10, 5]]);
  expect(board.history!.present.sketches?.[0].points).toEqual([[0, 5], [initial.canvas.width, 5]]);
});

it('换底图后按最终旋转框重算锚点并按比例缩放自由端点', async () => {
  const load = openBoard(doc => {
    doc.canvas = { width: 256, height: 256, gridMultiple: 16 };
    doc.critique.items = [{
      id: 'box', op: 'fix', label: '', comment: '', actualBbox: [32, 32, 96, 64], actualRotation: 90, status: 'open',
    }];
    doc.vectors = [{
      id: 'arrow', kind: 'gaze', label: '', comment: '', from: [64, 16], to: [128, 128],
      fromAnchor: { elementId: 'box', relX: 0, relY: 0.5 },
    }];
  });
  const pending = load(imageFile(MAX_SCAN_BYTES + 1));
  pendingReads[0]();
  await pending;
  expect(board.history!.present.vectors?.[0]).toMatchObject({ from: [128, 80], to: [256, 384] });
});

it('切换评审底图时清空仅适用于旧图的待审建议', async () => {
  const load = openBoard(doc => {
    doc.critique.imageDataUrl = 'data:image/png;base64,old';
    doc.critique.suggestions = [{ id: 'old', op: 'fix', label: '旧图诊断', comment: '', actualBbox: [0, 0, 10, 10] }];
    doc.critique.suggestionsMeta = { basedOnOlderLayout: true };
  });
  const pending = load(imageFile(MAX_SCAN_BYTES + 1));
  pendingReads[0]();
  await pending;
  expect(board.history!.present.critique.imageDataUrl).toBe('data:image/png;base64,new');
  expect(board.history!.present.critique.suggestions).toBeUndefined();
  expect(board.history!.present.critique.suggestionsMeta).toBeUndefined();
});

it('同一评审底图改变画幅时重投影待审建议', async () => {
  const load = openBoard(doc => {
    doc.canvas = { ...doc.canvas, width: 256, height: 256 };
    doc.critique.imageDataUrl = 'data:image/png;base64,new';
    doc.critique.suggestions = [{ id: 'move', op: 'move', label: '待移动', comment: '',
      actualBbox: [0, 0, 32, 64], targetBbox: [64, 64, 128, 128] }];
    doc.critique.items = [{ ...doc.critique.suggestions[0], status: 'open' }];
  });
  const pending = load(imageFile(MAX_SCAN_BYTES + 1));
  pendingReads[0]();
  await pending;
  expect(board.history!.present.critique.suggestions?.[0]).toMatchObject({ actualBbox: [0, 0, 64, 192], targetBbox: [128, 192, 256, 384] });
  expect(board.history!.present.critique.items[0]).toMatchObject(board.history!.present.critique.suggestions![0]);
});

function mockEncoder() {
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({ drawImage: board.drawImage }),
      toDataURL: board.encode,
    }),
  });
}

it.each(['bmp', 'avif'])('从原始 %s 文件提取元数据并将底图转为 PNG', async format => {
  board.dataUrl = `data:image/${format};base64,new`;
  board.encode.mockReturnValue('data:image/png;base64,transcoded');
  board.parse.mockResolvedValue({ context: { source: 'image-exif', positivePrompt: '原图提示词' } });
  const load = openBoard();
  mockEncoder();
  const pending = load(imageFile(1, `image.${format}`));
  pendingReads[0]();
  await pending;
  expect(board.parse.mock.invocationCallOrder[0]).toBeLessThan(board.encode.mock.invocationCallOrder[0]);
  expect(board.encode).toHaveBeenCalledWith('image/png', undefined);
  expect(board.history!.present.critique).toMatchObject({
    imageDataUrl: 'data:image/png;base64,transcoded',
    sourceContext: { positivePrompt: '原图提示词' },
  });
});

it.each([true, false])('实时导入超预算图片时仅提交符合预算的 JPEG（编码成功 %s）', async success => {
  board.live = true;
  board.dataUrl = 'data:image/png;base64,' + 'A'.repeat(24 * 1024 * 1024);
  board.encode.mockReturnValue(success ? 'data:image/jpeg;base64,optimized' : board.dataUrl.replace('image/png', 'image/jpeg'));
  board.parse.mockResolvedValue({ context: { source: 'a1111-png', positivePrompt: '原图提示词' } });
  const load = openBoard();
  mockEncoder();
  const previous = board.history!.present;
  const pending = load(imageFile(1));
  pendingReads[0]();
  await pending;
  expect(board.encode).toHaveBeenCalledWith('image/jpeg', 0.92);
  if (success) {
    expect(board.history!.present.critique).toMatchObject({
      imageDataUrl: 'data:image/jpeg;base64,optimized',
      sourceContext: { positivePrompt: '原图提示词' },
    });
    expect(board.history!.imageNotice?.message).toContain('传输');
  } else {
    expect(board.history!.present).toBe(previous);
  }
});

it('原尺寸 JPEG 超预算时缩小编码尺寸并保留原画幅', async () => {
  board.live = true;
  board.dataUrl = 'data:image/png;base64,' + 'A'.repeat(24 * 1024 * 1024);
  board.encode.mockReturnValueOnce(board.dataUrl.replace('image/png', 'image/jpeg'))
    .mockReturnValueOnce('data:image/jpeg;base64,scaled');
  const load = openBoard();
  mockEncoder();
  const pending = load(imageFile(1));
  pendingReads[0]();
  await pending;
  expect(board.drawImage).toHaveBeenNthCalledWith(1, expect.anything(), 0, 0, 512, 768);
  expect(board.drawImage).toHaveBeenNthCalledWith(2, expect.anything(), 0, 0, 409, 614);
  expect(board.history!.present.canvas).toMatchObject({ width: 512, height: 768 });
  expect(board.history!.present.critique.imageDataUrl).toBe('data:image/jpeg;base64,scaled');
});

it.each([false, true])('历史快捷键使未提交的底图及参考图失效（重做 %s）', async redo => {
  const load = openBoard();
  const historyDestination = createInitialDocument();
  (redo ? board.history!.future : board.history!.past).push(historyDestination);
  let keydown: ((event: Partial<KeyboardEvent>) => void) | undefined;
  vi.stubGlobal('window', {
    document: { documentElement: {} },
    addEventListener: (event: string, handler: typeof keydown) => {
      if (event === 'keydown') keydown = handler;
    },
  });
  vi.stubGlobal('document', {});
  vi.stubGlobal('Element', class {});
  board.effects.forEach(effect => effect());

  const asset = { name: '参考.png', imageDataUrl: 'data:image/png;base64,ref', naturalWidth: 1, naturalHeight: 1 };
  let finishReference!: (value: typeof asset) => void;
  board.decodeReference.mockReturnValueOnce(new Promise(resolve => { finishReference = resolve; })).mockResolvedValueOnce(asset);
  const imagePending = load(imageFile(1));
  const referencePending = board.loadReferences!([imageFile(1)]);
  expect(board.decodeReference).toHaveBeenCalledOnce();
  keydown!({ key: 'z', ctrlKey: true, shiftKey: redo, preventDefault() {} });
  expect(board.history!.present).toBe(historyDestination);
  pendingReads[0]();
  finishReference(asset);
  await Promise.all([imagePending, referencePending]);
  expect(board.history!.present).toBe(historyDestination);
  expect(board.decode).not.toHaveBeenCalled();

  await board.loadReferences!([imageFile(1)]);
  expect(board.history!.present.references).toEqual([expect.objectContaining(asset)]);
});

it('舞台坐标与旋转更新无法移动锁定的草案图层', () => {
  openBoard(doc => {
    doc.mode = 'draft';
    doc.draftElements = [{ id: 'locked', bbox: [0, 0, 32, 64], rotation: 12,
      kind: 'subject', label: '', caption: '', zIndex: 0, locked: true }];
  });
  const previous = board.history!.present;
  board.stage!.onEdit('locked', 'actual', [10, 10, 42, 74], 90);
  expect(board.history!.present).toBe(previous);
});

it('大于扫描上限的图片仍然解码，清除自动基线前先归档', async () => {
  const load = openBoard();
  const file = imageFile(MAX_SCAN_BYTES + 1);
  const loaded = load(file);
  pendingReads[0]();
  await loaded;
  expect(file.arrayBuffer).not.toHaveBeenCalled();
  expect(board.parse).not.toHaveBeenCalled();
  expect(board.decode).toHaveBeenCalledOnce();
  expect(board.history?.present.critique.sourceContext).toBeUndefined();
  expect(board.history?.present.critique.history?.map(entry => entry.positivePrompt)).toEqual(['更早的快照', '待归档基线']);
  expect(board.history?.imageNotice?.message).toContain('已跳过');
});

it('达到扫描上限的图片仍提取元数据，并在最新提示词之前保留原基线', async () => {
  const load = openBoard();
  board.parse.mockResolvedValue({ context: { source: 'a1111-png', positivePrompt: '新提示词' } });
  const file = imageFile(MAX_SCAN_BYTES);
  const loaded = load(file);
  pendingReads[0]();
  await loaded;
  expect(file.arrayBuffer).toHaveBeenCalledOnce();
  expect(board.parse).toHaveBeenCalledOnce();
  expect(board.history?.present.critique.history?.map(entry => entry.positivePrompt))
    .toEqual(['更早的快照', '待归档基线', '新提示词']);
});

it('更新的图片请求先于旧文件读取完成时，旧请求不再解码或扫描', async () => {
  const load = openBoard();
  const stale = imageFile(1, '滞后的图.png');
  const newest = imageFile(1);
  const first = load(stale);
  const second = load(newest);
  pendingReads[1]();
  await second;
  pendingReads[0]();
  await first;
  expect(stale.arrayBuffer).not.toHaveBeenCalled();
  expect(board.decode).toHaveBeenCalledOnce();
  expect(board.parse).toHaveBeenCalledOnce();
  expect(board.history?.present.critique.imageName).toBe(newest.name);
});
