import { collectMaskGeometry, collectSketchStrokes, type MaskScope, type SketchControlBackground } from '../core/control-maps';
import { draftOrder, type AtelierBoardDocument } from '../core/schema';
import { useLocale } from '../i18n/react';

export interface ControlMapSettings {
  sketchBackground: SketchControlBackground;
  contoursOnly: boolean;
  maskScope: MaskScope;
  maskInvert: boolean;
  includeClosedContours: boolean;
  maskFeatherPx: number;
}

export const DEFAULT_CONTROL_MAP_SETTINGS: ControlMapSettings = {
  sketchBackground: 'black',
  contoursOnly: false,
  maskScope: 'all',
  maskInvert: false,
  includeClosedContours: false,
  maskFeatherPx: 0,
};

export interface ControlMapExportPanelProps {
  doc: AtelierBoardDocument;
  selectedBoxId?: string;
  settings: ControlMapSettings;
  offline: boolean;
  syncingMaps: boolean;
  stale: boolean;
  hasSavedMaps?: boolean;
  onChange: (patch: Partial<ControlMapSettings>) => void;
  onExportSketch: () => void;
  onCopySketch: () => void;
  onExportMask: () => void;
  onCopyMask: () => void;
  onSyncControlMaps: () => void;
}

export function ControlMapExportPanel({
  doc, selectedBoxId, settings, offline, syncingMaps, stale, hasSavedMaps = false,
  onChange, onExportSketch, onCopySketch, onExportMask, onCopyMask, onSyncControlMaps,
}: ControlMapExportPanelProps) {
  const { t } = useLocale();
  const effectiveScope: MaskScope = settings.maskScope === 'selected' && selectedBoxId ? 'selected' : 'all';
  const sketchCount = collectSketchStrokes(doc, { includeFlow: !settings.contoursOnly }).length;
  const maskCount = collectMaskGeometry(doc, {
    scope: effectiveScope,
    selectedId: selectedBoxId,
    includeClosedContours: settings.includeClosedContours,
  }).totalCount;
  const visibleDraftLayers = doc.mode === 'draft'
    ? draftOrder(doc).filter(element => element.reference?.visible !== false) : [];
  const allVisibleLockedFallback = doc.mode === 'draft' && effectiveScope === 'all'
    && visibleDraftLayers.length > 0 && visibleDraftLayers.every(element => element.locked);
  const totalAvailable = Number(sketchCount > 0) + Number(maskCount > 0);
  const clearOnly = totalAvailable === 0 && hasSavedMaps;

  return <details className="control-map-export">
    <summary>
      <span>{t('controlMapsSummary')}</span>
      {totalAvailable > 0 && <span className="count-badge">{totalAvailable}</span>}
    </summary>
    <div className="control-map-body">
      <div className="control-map-group">
        <div className="control-map-header">
          <strong>{t('controlMapsSketchTitle')}</strong>
          <span className="muted">{sketchCount > 0 ? t('controlMapsSketchCount', sketchCount) : t('controlMapsSketchEmpty')}</span>
        </div>
        <label className="field">
          <span>{t('controlMapsBg')}</span>
          <select value={settings.sketchBackground} onChange={event => onChange({ sketchBackground: event.currentTarget.value as SketchControlBackground })}>
            <option value="black">{t('controlMapsBgBlack')}</option>
            <option value="white">{t('controlMapsBgWhite')}</option>
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.contoursOnly} onChange={event => onChange({ contoursOnly: event.currentTarget.checked })} />
          {t('controlMapsContoursOnly')}
        </label>
        <div className="export-pair">
          <button type="button" className="action-btn" disabled={sketchCount === 0} onClick={onExportSketch}>{t('exportSketchPng')}</button>
          <button type="button" className="action-btn" disabled={sketchCount === 0} onClick={onCopySketch}>{t('copySketchPng')}</button>
        </div>
      </div>

      <div className="control-map-group">
        <div className="control-map-header">
          <strong>{t('controlMapsMaskTitle')}</strong>
          <span className="muted">{maskCount > 0 ? t('controlMapsMaskCount', maskCount) : t('controlMapsMaskEmpty')}</span>
        </div>
        <label className="field">
          <span>{t('controlMapsMaskScope')}</span>
          <select value={effectiveScope} onChange={event => onChange({ maskScope: event.currentTarget.value as MaskScope })}>
            <option value="all">{t('controlMapsMaskAll')}</option>
            <option value="selected" disabled={!selectedBoxId}>{t('controlMapsMaskSelected')}</option>
          </select>
        </label>
        {allVisibleLockedFallback && <p className="muted control-map-note">{t('controlMapsMaskAllLockedFallback')}</p>}
        <label className="check">
          <input type="checkbox" checked={settings.maskInvert} onChange={event => onChange({ maskInvert: event.currentTarget.checked })} />
          {t('controlMapsMaskInvert')}
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.includeClosedContours} onChange={event => onChange({ includeClosedContours: event.currentTarget.checked })} />
          {t('controlMapsMaskClosedLoops')}
        </label>
        <label className="field">
          <span>{t('controlMapsMaskFeather', settings.maskFeatherPx)}</span>
          <input type="range" min={0} max={32} step={2} value={settings.maskFeatherPx}
            onChange={event => onChange({ maskFeatherPx: event.currentTarget.valueAsNumber })} />
        </label>
        <div className="export-pair">
          <button type="button" className="action-btn" disabled={maskCount === 0} onClick={onExportMask}>{t('exportMaskPng')}</button>
          <button type="button" className="action-btn" disabled={maskCount === 0} onClick={onCopyMask}>{t('copyMaskPng')}</button>
        </div>
      </div>

      {!offline && <div className="control-map-sync">
        {stale && <p className="muted control-map-stale" role="status">{t('controlMapsStaleHint')}</p>}
        <button type="button" className="action-btn" disabled={syncingMaps || (totalAvailable === 0 && !hasSavedMaps)} onClick={onSyncControlMaps}>
          {syncingMaps ? t('syncingControlMaps') : clearOnly ? t('clearControlMaps') : t('syncControlMaps')}
        </button>
      </div>}
    </div>
  </details>;
}
