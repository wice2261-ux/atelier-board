import { CANVAS_PRESETS, DEFAULT_PROMPT_LANGUAGE, hasActivePalette, type AtelierBoardDocument, type BoardVector, type CritiqueItem, type DraftElement, type DraftOutputIntent } from '../core/schema';
import { normalizeCamera } from './camera';

export type UiMode = 'simple' | 'pro';
export const UI_MODE_STORAGE_KEY = 'atelier-board-ui-mode';

export function loadUiMode(): UiMode {
  try {
    return window.localStorage.getItem(UI_MODE_STORAGE_KEY) === 'pro' ? 'pro' : 'simple';
  } catch {
    return 'simple';
  }
}

export function saveUiMode(mode: UiMode): void {
  try {
    window.localStorage.setItem(UI_MODE_STORAGE_KEY, mode);
  } catch {
    // 嵌入窗口可能禁用本地存储，仍允许在当前会话切换视图。
  }
}

export function countLayerAdvancedSettings(layer: DraftElement, outputIntent: DraftOutputIntent): number {
  return Number((layer.rotation ?? 0) !== 0)
    + Number(layer.facingYaw !== undefined)
    + Number(outputIntent === 'regional-area' && (layer.strength ?? 1) !== 1);
}

export function countItemAdvancedSettings(item: CritiqueItem): number {
  return Number((item.actualRotation ?? 0) !== 0)
    + Number((item.targetRotation ?? 0) !== 0)
    + Number(item.targetFacingYaw !== undefined);
}

export function countVectorAdvancedSettings(vector: BoardVector): number {
  const lighting = vector.kind === 'light'
    ? Number((vector.lightTemp ?? 'auto') !== 'auto')
      + Number((vector.lightQuality ?? 'auto') !== 'auto')
      + Number(vector.lightColor !== undefined)
    : 0;
  return Number((vector.depthHint ?? 'neutral') !== 'neutral')
    + Number(vector.fromAnchor !== undefined) + Number(vector.toAnchor !== undefined) + lighting;
}

export function countGlobalAdvancedSettings(doc: AtelierBoardDocument): number {
  const { horizon, ...camera } = normalizeCamera(doc.camera) ?? {};
  const { meta } = doc.summary;
  const customMeta = meta.some(tag => tag.trim()) && !(meta.length === 1 && CANVAS_PRESETS.some(preset => preset.ratio === meta[0]));
  return Number(Object.keys(camera).length > 0)
    + Number(horizon?.enabled === true)
    + Number(hasActivePalette(doc.palette))
    + Number((doc.promptProfile?.targetModel ?? 'auto') !== 'auto')
    + Number((doc.promptProfile?.promptLanguage ?? DEFAULT_PROMPT_LANGUAGE) !== DEFAULT_PROMPT_LANGUAGE)
    + Number(doc.outputIntent !== 'spatial-discussion')
    + Number(customMeta);
}
