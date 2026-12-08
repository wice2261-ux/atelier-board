import { translator } from '../i18n';
import type { AtelierBoardDocument, BoardLocale } from '../core/schema';
import { parseDocument } from './clipboard-file';
import type { HarnessPayload, HarnessPort } from './port';

type DirectoryPicker = (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;

function readServerDocument(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { return undefined; }
  if (!value || typeof value !== 'object' || !('revision' in value) || typeof value.revision !== 'number'
    || !('document' in value) || !value.document || typeof value.document !== 'object' || Array.isArray(value.document)) {
    return undefined;
  }
  return value.document as Record<string, unknown>;
}

async function findFile(directory: FileSystemDirectoryHandle, name: string) {
  try { return await directory.getFileHandle(name); }
  catch (error) {
    if ((error as DOMException | undefined)?.name !== 'NotFoundError') throw error;
    return undefined;
  }
}

export class LocalDirectoryAdapter implements HarnessPort {
  readonly id = 'local-fs';
  constructor(private readonly getLocale: () => BoardLocale = () => 'zh') {}

  get name() { return this.t('localDirectory'); }
  get description() { return this.t('localDirectoryDescription'); }
  private get t() { return translator(this.getLocale()); }
  private directory?: FileSystemDirectoryHandle;
  private writtenOptional = new Set<string>();

  async selectDirectory() {
    const picker = (window as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
    if (!picker) throw new Error(this.t('directoryUnavailable'));
    const directory = await picker.call(window, { mode: 'readwrite' });
    if (directory !== this.directory) this.writtenOptional = new Set<string>();
    this.directory = directory;
    return directory.name;
  }

  private async getDirectory() {
    if (!this.directory) await this.selectDirectory();
    return this.directory!;
  }

  private async ensureOfflineDirectory(directory: FileSystemDirectoryHandle) {
    if (await findFile(directory, '.atelier-board.lock')) {
      throw new Error(this.t('directoryServerManaged'));
    }
    const handle = await findFile(directory, 'atelier-state.json');
    if (handle && readServerDocument(await (await handle.getFile()).text())) {
      throw new Error(this.t('directoryServerManaged'));
    }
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
    const writtenOptional = this.writtenOptional;
    await this.ensureOfflineDirectory(directory);
    await this.write(directory, 'atelier-context.md', payload.markdown);
    await this.write(directory, 'annotated.png', payload.annotatedPng);
    const optional = {
      'reference-sheet.png': payload.referenceSheetPng,
      'moss-layout.json': payload.mossJson,
      'regional-layout.json': payload.regionalJson,
      'atelier-comfyui-regional.workflow.json': payload.comfyWorkflowJson,
      'sketch-control.png': payload.sketchControlPng,
      'inpaint-mask.png': payload.maskControlPng,
    };
    for (const [name, contents] of Object.entries(optional)) {
      if (contents !== undefined) {
        await this.write(directory, name, contents);
        writtenOptional.add(name);
      } else if (writtenOptional.has(name)) {
        try { await directory.removeEntry(name); }
        catch (error) {
          if ((error as DOMException | undefined)?.name !== 'NotFoundError') throw error;
        }
        writtenOptional.delete(name);
      }
    }
    await this.write(directory, 'atelier-state.json', JSON.stringify(payload.document, null, 2));
    return translator(payload.document.locale ?? this.getLocale())("directorySynced", directory.name);
  }

  async exportDocument(doc: AtelierBoardDocument) {
    const directory = await this.getDirectory();
    await this.ensureOfflineDirectory(directory);
    await this.write(directory, 'atelier-state.json', JSON.stringify(doc, null, 2));
  }

  async importDocument() {
    const directory = await this.getDirectory();
    const file = await (await directory.getFileHandle('atelier-state.json')).getFile();
    const text = await file.text();
    const document = readServerDocument(text);
    return parseDocument(document ? JSON.stringify(document) : text, this.getLocale());
  }

  get hasDirectory() { return this.directory !== undefined; }
}

