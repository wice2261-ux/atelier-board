import { afterEach, expect, it, vi } from 'vitest';
import { createInitialDocument } from '../../core/schema';
import { LocalDirectoryAdapter } from '../local-fs';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const files = new Map<string, string | Blob>([['用户文件.txt', '保留']]);
  const directory = {
    name: '测试目录',
    getFileHandle: vi.fn(async (name: string, options?: { create?: boolean }) => {
      if (!options?.create && !files.has(name)) throw new DOMException('文件不存在', 'NotFoundError');
      return {
        getFile: async () => new Blob([files.get(name)!]),
        createWritable: async () => ({
          write: async (data: string | Blob) => { files.set(name, data); },
          close: async () => {},
        }),
      };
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

it('仅按提供的内容同步原生工作流和两种纯净控制图', async () => {
  const { files, adapter, payload } = fixture();
  const sketchControlPng = new Blob(['草图'], { type: 'image/png' });
  const maskControlPng = new Blob(['遮罩'], { type: 'image/png' });
  const comfyWorkflowJson = '{"nodes":[]}';
  await adapter.syncToHarness(payload);
  expect(files.has('atelier-comfyui-regional.workflow.json')).toBe(false);
  expect(files.has('sketch-control.png')).toBe(false);
  expect(files.has('inpaint-mask.png')).toBe(false);

  await adapter.syncToHarness({ ...payload, comfyWorkflowJson, sketchControlPng, maskControlPng });
  expect(files.get('atelier-comfyui-regional.workflow.json')).toBe(comfyWorkflowJson);
  expect(files.get('sketch-control.png')).toBe(sketchControlPng);
  expect(files.get('inpaint-mask.png')).toBe(maskControlPng);

  const nextMask = new Blob(['新遮罩'], { type: 'image/png' });
  await adapter.syncToHarness({ ...payload, maskControlPng: nextMask });
  expect(files.get('inpaint-mask.png')).toBe(nextMask);
  expect(files.has('atelier-comfyui-regional.workflow.json')).toBe(false);
  expect(files.has('sketch-control.png')).toBe(false);
  await adapter.syncToHarness(payload);
  expect(files.has('inpaint-mask.png')).toBe(false);
  expect(files.get('用户文件.txt')).toBe('保留');
});

it('首次同步保留目录中已有的遮罩，只清理由本适配器写过的遮罩', async () => {
  const { directory, files, adapter, payload } = fixture();
  const original = new Blob(['用户遮罩']);
  files.set('inpaint-mask.png', original);

  await adapter.syncToHarness(payload);
  expect(files.get('inpaint-mask.png')).toBe(original);
  expect(directory.removeEntry).not.toHaveBeenCalled();

  await adapter.syncToHarness({ ...payload, maskControlPng: new Blob(['画板遮罩']) });
  await adapter.syncToHarness(payload);
  expect(directory.removeEntry).toHaveBeenCalledExactlyOnceWith('inpaint-mask.png');
  expect(files.has('inpaint-mask.png')).toBe(false);
});

it.each(['.atelier-board.lock', 'atelier-state.json'])('检测到 %s 时拒绝同步和导出，保留服务端文件', async (marker) => {
  const { directory, files, adapter, payload } = fixture();
  files.set('atelier-context.md', '服务端语义稿');
  files.set('annotated.png', new Blob(['服务端标注图']));
  files.set('reference-sheet.png', new Blob());
  files.set('sketch-control.png', new Blob());
  files.set('inpaint-mask.png', new Blob());
  files.set(marker, marker === '.atelier-board.lock' ? '' : JSON.stringify({ revision: 0, document: payload.document }));
  const original = new Map(files);
  await expect(adapter.syncToHarness(payload)).rejects.toThrow('该目录由 Atelier Board 服务端托管');
  await expect(adapter.exportDocument(payload.document)).rejects.toThrow('该目录由 Atelier Board 服务端托管');
  expect(directory.getFileHandle.mock.calls.every(([, options]) => !options?.create)).toBe(true);
  expect(directory.removeEntry).not.toHaveBeenCalled();
  expect(files).toEqual(original);
});

it.each([false, true])('导入裸文档和服务端包装文档（包装 %s）', async (wrapped) => {
  const { files, adapter, payload } = fixture();
  const document = { ...payload.document, summary: { ...payload.document.summary, caption: '服务端存档' } };
  files.set('atelier-state.json', JSON.stringify(wrapped ? { revision: 8, document } : document));
  expect(await adapter.importDocument()).toEqual(document);
});

it('同步时上报非缺失类的删除错误', async () => {
  const { directory, adapter, payload } = fixture();
  await adapter.syncToHarness({ ...payload, maskControlPng: new Blob(['画板遮罩']) });
  directory.removeEntry.mockRejectedValueOnce(new DOMException('目录不可写', 'NotAllowedError'));
  await expect(adapter.syncToHarness(payload)).rejects.toMatchObject({ name: 'NotAllowedError' });
});
