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
}));

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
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
    return {};
  },
}));
vi.mock('../core/image-metadata', () => ({ parseImageMetadata: board.parse }));
vi.mock('../ui/Sidebar', () => ({
  Sidebar: ({ image }: { image: typeof board.load }) => {
    board.load = image;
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
  board.cancelGesture.mockClear();
  board.decode.mockReset().mockResolvedValue(undefined);
  board.parse.mockReset().mockResolvedValue(null);
  vi.stubGlobal('FileReader', class {
    result = 'data:image/png;base64,new';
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
  });
  const pending = load(imageFile(MAX_SCAN_BYTES + 1));
  pendingReads[0]();
  await pending;
  expect(board.history!.present.critique.imageDataUrl).toBe('data:image/png;base64,new');
  expect(board.history!.present.critique.suggestions).toBeUndefined();
});

it('同一评审底图改变画幅时重投影待审建议', async () => {
  const load = openBoard(doc => {
    doc.canvas = { ...doc.canvas, width: 256, height: 256 };
    doc.critique.imageDataUrl = 'data:image/png;base64,new';
    doc.critique.suggestions = [{ id: 'move', op: 'move', label: '待移动', comment: '',
      actualBbox: [0, 0, 32, 64], targetBbox: [64, 64, 128, 128] }];
  });
  const pending = load(imageFile(MAX_SCAN_BYTES + 1));
  pendingReads[0]();
  await pending;
  expect(board.history!.present.critique.suggestions?.[0]).toMatchObject({ actualBbox: [0, 0, 64, 192], targetBbox: [128, 192, 256, 384] });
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
