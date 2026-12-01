import { createElement, type useReducer } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import App, { historyReducer } from '../App';
import { MAX_SCAN_BYTES } from '../core/comfy-metadata';
import { createPromptHistoryEntry } from '../core/prompt-history';
import { createInitialDocument } from '../core/schema';

type History = Parameters<typeof historyReducer>[0];
type Action = Parameters<typeof historyReducer>[1];
const board = vi.hoisted(() => ({
  history: undefined as History | undefined,
  load: undefined as ((file: File) => Promise<void>) | undefined,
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
vi.mock('../core/image-metadata', () => ({ parseImageMetadata: board.parse }));
vi.mock('../ui/Sidebar', () => ({
  Sidebar: ({ image }: { image: typeof board.load }) => {
    board.load = image;
    return null;
  },
}));

function openBoard() {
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
  renderToStaticMarkup(createElement(App));
  return board.load!;
}

function imageFile(size: number, name = '新图.png') {
  return { name, size, arrayBuffer: vi.fn(async () => new ArrayBuffer(1)) } as unknown as File;
}

const pendingReads: (() => void)[] = [];
beforeEach(() => {
  pendingReads.length = 0;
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
