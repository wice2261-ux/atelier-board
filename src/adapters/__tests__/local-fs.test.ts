import { afterEach, expect, it, vi } from 'vitest';
import { createInitialDocument } from '../../core/schema';
import { LocalDirectoryAdapter } from '../local-fs';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const files = new Map<string, string | Blob>([['用户文件.txt', '保留']]);
  const directory = {
    name: '测试目录',
    getFileHandle: async (name: string) => ({
      createWritable: async () => ({
        write: async (data: string | Blob) => { files.set(name, data); },
        close: async () => {},
      }),
    }),
    removeEntry: vi.fn(async (name: string) => {
      if (!files.delete(name)) throw new DOMException('文件不存在', 'NotFoundError');
    }),
  };
  vi.stubGlobal('window', { showDirectoryPicker: async () => directory });
  return { directory, files, adapter: new LocalDirectoryAdapter(),
    payload: { document: createInitialDocument(), markdown: '语义稿', annotatedPng: new Blob() } };
}

it('覆盖有效产物，清除失效产物并保留用户文件', async () => {
  const { directory, files, adapter, payload } = fixture();
  const referenceSheetPng = new Blob();
  await adapter.syncToHarness({ ...payload, referenceSheetPng, mossJson: '旧版式', regionalJson: '旧区域' });
  expect(files.get('reference-sheet.png')).toBe(referenceSheetPng);
  await adapter.syncToHarness({ ...payload, regionalJson: '新版区域' });
  expect(files.get('regional-layout.json')).toBe('新版区域');
  expect(files.has('reference-sheet.png')).toBe(false);
  expect(files.has('moss-layout.json')).toBe(false);
  await adapter.syncToHarness(payload);
  expect(files.has('regional-layout.json')).toBe(false);
  expect(files.get('用户文件.txt')).toBe('保留');
  expect(directory.removeEntry).not.toHaveBeenCalledWith('用户文件.txt');
});

it('同步时上报非缺失类的删除错误', async () => {
  const { directory, adapter, payload } = fixture();
  directory.removeEntry.mockRejectedValueOnce(new DOMException('目录不可写', 'NotAllowedError'));
  await expect(adapter.syncToHarness(payload)).rejects.toMatchObject({ name: 'NotAllowedError' });
});
