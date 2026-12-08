import type { MaskScope } from '../core/control-maps';
import type { AtelierBoardDocument, BoardLocale } from '../core/schema';
import { translator } from '../i18n';

export const UNCHANGED_IMAGE_REF = '__UNCHANGED__';

export interface HarnessPayload {
  document: AtelierBoardDocument;
  markdown: string;
  annotatedPng: Blob;
  referenceSheetPng?: Blob;
  mossJson?: string;
  regionalJson?: string;
  comfyWorkflowJson?: string;
  sketchControlPng?: Blob;
  maskControlPng?: Blob;
}

/** 单文件画板的手动工程交换接口。 */
export interface HarnessPort {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  syncToHarness(payload: HarnessPayload): Promise<string>;
  exportDocument(doc: AtelierBoardDocument): Promise<void>;
  importDocument(): Promise<AtelierBoardDocument | null>;
}


export interface RealtimeReceipt {
  revision: number;
  layoutRevision?: number;
  lastSubmittedAt?: string;
  annotatedPngStale?: boolean;
  referenceSheetStale?: boolean;
  sketchControlPngStale?: boolean;
  maskControlPngStale?: boolean;
  sketchControlPngSaved?: boolean;
  maskControlPngSaved?: boolean;
}

export interface RealtimeState extends RealtimeReceipt {
  document?: AtelierBoardDocument;
  bridgeUrl?: string;
  imageHash?: string;
  targetImageHash?: string;
  referenceHashes?: Record<string, string>;
}

export interface KnownImageHashes {
  knownImageHash?: string;
  knownTargetImageHash?: string;
  knownReferenceHashes?: Record<string, string>;
}

export type HostDownload = (blob: Blob, name: string) => Promise<void>;

export interface SyncOptions {
  baseRevision?: number;
  annotatedPngBase64?: string;
  referenceSheetPngBase64?: string;
  sketchControlPngBase64?: string;
  maskControlPngBase64?: string;
  sketchControlOptions?: { includeFlow?: boolean };
  maskControlOptions?: { scope?: MaskScope; selectedId?: string; includeClosedContours?: boolean };
  submitted?: boolean;
}

export class SyncConflictError extends Error {
  constructor(locale: BoardLocale = 'zh') {
    super(translator(locale)('syncConflict'));
  }
}

export class SyncPayloadTooLargeError extends Error {
  constructor(locale: BoardLocale) {
    super(translator(locale)('syncPayloadTooLarge'));
  }
}

export interface RealtimeChannel {
  mode: 'mcp-app' | 'local-bridge' | 'offline';
  status: 'connected' | 'offline';
  canAttach: boolean;
  pullState(knownRevision?: number, hashes?: KnownImageHashes): Promise<RealtimeState>;
  downloadFile?: HostDownload;
  pushState(doc: AtelierBoardDocument, options: SyncOptions): Promise<RealtimeReceipt>;
  submitToStudio(payload: {
    document: AtelierBoardDocument;
    wireDocument: AtelierBoardDocument;
    referenceSheetPngBase64?: string;
  }, options: SyncOptions & { attach?: boolean }): Promise<RealtimeReceipt & { message: string; deliveryFailed?: boolean }>;
  subscribeRemote(cb: (revision?: number) => void): () => void;
  close(): void;
}
