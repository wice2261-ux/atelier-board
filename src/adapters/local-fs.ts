import type { AtelierBoardDocument } from '../core/schema';
import { parseDocument } from './clipboard-file';
import type { HarnessPayload, HarnessPort } from './port';

type DirectoryPicker = (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;

export class LocalDirectoryAdapter implements HarnessPort {
  readonly id = 'local-fs';
  readonly name = '本地会话目录';
  readonly description = '将语义稿、标注图和工程状态写入选定目录';
  private directory?: FileSystemDirectoryHandle;

  async selectDirectory() {
    const picker = (window as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
    if (!picker) throw new Error('当前浏览器不支持选择本地目录，可使用 Chromium 浏览器或下载文件');
    const directory = await picker.call(window, { mode: 'readwrite' });
    this.directory = directory;
    return directory.name;
  }

  private async getDirectory() {
    if (!this.directory) await this.selectDirectory();
    return this.directory!;
  }

  private async write(directory: FileSystemDirectoryHandle, name: string, contents: string | Blob) {
    const file = await directory.getFileHandle(name, { create: true });
    const stream = await file.createWritable();
    try {
      await stream.write(contents);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => undefined);
      throw error;
    }
  }

  async syncToHarness(payload: HarnessPayload) {
    const directory = await this.getDirectory();
    await this.write(directory, 'atelier-context.md', payload.markdown);
    await this.write(directory, 'annotated.png', payload.annotatedPng);
    const optional = {
      'reference-sheet.png': payload.referenceSheetPng,
      'moss-layout.json': payload.mossJson,
      'regional-layout.json': payload.regionalJson,
    };
    for (const [name, contents] of Object.entries(optional)) {
      if (contents !== undefined) {
        await this.write(directory, name, contents);
      } else {
        try { await directory.removeEntry(name); }
        catch (error) {
          if ((error as DOMException | undefined)?.name !== 'NotFoundError') throw error;
        }
      }
    }
    await this.write(directory, 'atelier-state.json', JSON.stringify(payload.document, null, 2));
    return `已同步到「${directory.name}」`;
  }

  async exportDocument(doc: AtelierBoardDocument) {
    const directory = await this.getDirectory();
    await this.write(directory, 'atelier-state.json', JSON.stringify(doc, null, 2));
  }

  async importDocument() {
    const directory = await this.getDirectory();
    const file = await (await directory.getFileHandle('atelier-state.json')).getFile();
    return parseDocument(await file.text());
  }

  get hasDirectory() { return this.directory !== undefined; }
}

