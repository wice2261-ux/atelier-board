import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { describeHexColor, PALETTE_PRESETS } from '../core/palette';
import {
  MAX_PALETTE_SWATCHES, PALETTE_KEY_KEYS, PALETTE_ROLE_KEYS, PALETTE_SATURATION_KEYS,
  paletteKeyLabel, paletteRoleLabel, paletteSaturationLabel,
  type AtelierBoardDocument, type BoardPalette, type PaletteKey, type PaletteRole, type PaletteSaturation, type PaletteSwatch,
} from '../core/schema';
import { useLocale } from '../i18n/react';
import type { UpdateDocument } from './Inspector';
import { extractPaletteFromImageDataUrl } from './palette-extract';
import { MoreControls } from './MoreControls';
import type { UiMode } from './ui-mode';

const emptyPalette: BoardPalette = { swatches: [] };

export function PalettePanel({ doc, update, notify, uiMode = 'pro', inline = false }: {
  doc: AtelierBoardDocument;
  update: UpdateDocument;
  notify: (message: string, error?: boolean) => void;
  uiMode?: UiMode;
  inline?: boolean;
}) {
  const { locale, t } = useLocale();
  const palette = doc.palette ?? emptyPalette;
  const [expanded, setExpanded] = useState<boolean>();
  const [sourceId, setSourceId] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef<symbol | null>(null);
  const latest = useRef(doc);
  latest.current = doc;
  const sources = (doc.references ?? []).map(ref => ({
    id: 'ref:' + ref.id, url: ref.imageDataUrl, label: t('paletteReference', ref.code, ref.name),
  }));
  if (doc.critique.imageDataUrl) sources.push({ id: 'critique', url: doc.critique.imageDataUrl, label: t('paletteCritique') });
  const source = sources.find(entry => entry.id === sourceId) ?? sources[0];
  useEffect(() => () => { request.current = null; }, []);

  function invalidateExtraction() {
    request.current = null;
    setLoading(false);
  }

  function editPalette(change: (palette: BoardPalette) => BoardPalette | undefined, key?: string) {
    invalidateExtraction();
    update(current => ({ ...current, palette: change(current.palette ?? emptyPalette) }), key);
  }

  function editSwatch(index: number, patch: Partial<PaletteSwatch>, key?: string) {
    editPalette(current => ({
      ...current, swatches: current.swatches.map((swatch, position) => position === index ? { ...swatch, ...patch } : swatch),
    }), key);
  }

  async function extract() {
    if (!source || request.current) return;
    const token = Symbol();
    const initial = doc.palette;
    const sourceUrl = (current: AtelierBoardDocument) => source.id === 'critique'
      ? current.critique.imageDataUrl
      : current.references?.find(ref => 'ref:' + ref.id === source.id)?.imageDataUrl;
    const stillCurrent = (current: AtelierBoardDocument) => sourceUrl(current) === source.url && current.palette === initial;
    request.current = token;
    setLoading(true);
    try {
      const swatches = await extractPaletteFromImageDataUrl(source.url);
      if (request.current !== token || !stillCurrent(latest.current)) return;
      if (!swatches.length) throw new Error();
      update(current => stillCurrent(current) ? { ...current, palette: { ...current.palette, swatches } } : current);
      notify(t('paletteExtracted', swatches.length));
    } catch {
      if (request.current === token && stillCurrent(latest.current)) notify(t('paletteExtractFailed'), true);
    } finally {
      if (request.current === token) invalidateExtraction();
    }
  }

  function weightField(swatch: PaletteSwatch, index: number, label: string) {
    return <label className="field" key={index}><span>{label}</span>
      <input key={swatch.weight} type="number" min={1} max={100} defaultValue={swatch.weight ?? ''}
        onBlur={event => {
          const input = event.currentTarget;
          const weight = input.value === '' ? undefined : input.valueAsNumber;
          if (input.validity.valid && weight !== swatch.weight) editSwatch(index, { weight });
          else input.value = swatch.weight?.toString() ?? '';
        }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
    </label>;
  }

  const controls = (
    <div className="inspector-fields">
      <label className="field"><span>{t('paletteKey')}</span>
        <select value={palette.key ?? 'auto'} onChange={event => {
          const key = event.currentTarget.value as PaletteKey;
          editPalette(current => ({ ...current, key }));
        }}>{PALETTE_KEY_KEYS.map(key => <option key={key} value={key}>{paletteKeyLabel(key, locale)}</option>)}</select>
      </label>
      <label className="field"><span>{t('paletteSaturation')}</span>
        <select value={palette.saturation ?? 'auto'} onChange={event => {
          const saturation = event.currentTarget.value as PaletteSaturation;
          editPalette(current => ({ ...current, saturation }));
        }}>{PALETTE_SATURATION_KEYS.map(key => <option key={key} value={key}>{paletteSaturationLabel(key, locale)}</option>)}</select>
      </label>
      <label className="field"><span>{t('palettePreset')}</span>
        <select value="" onChange={event => {
          const preset = PALETTE_PRESETS.find(entry => entry.id === event.currentTarget.value);
          if (preset) editPalette(() => preset.palette);
        }}><option value="">{t('none')}</option>
          {PALETTE_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.name[locale]}</option>)}
        </select>
      </label>
      {source && <>
        <label className="field"><span>{t('paletteSource')}</span>
          <select value={source.id} onChange={event => { invalidateExtraction(); setSourceId(event.currentTarget.value); }}>
            {sources.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          </select>
        </label>
        <button className="action-btn" disabled={loading} onClick={() => void extract()}>{t(loading ? 'paletteExtracting' : 'paletteExtract')}</button>
      </>}
      {palette.swatches.map((swatch, index) => <div className="palette-swatch" key={index}>
        <div className="palette-swatch-title">
          <input type="color" value={swatch.hex} aria-label={t('paletteSwatch', index + 1)}
            onChange={event => editSwatch(index, { hex: event.currentTarget.value.toUpperCase(), name: undefined }, 'palette:color:' + index)} />
          <span>{describeHexColor(swatch.hex, locale)}</span>
          <button className="icon-btn" title={t('paletteDelete', index + 1)} aria-label={t('paletteDelete', index + 1)}
            onClick={() => editPalette(current => ({ ...current, swatches: current.swatches.filter((_, position) => position !== index) }))}><Trash2 size={13} /></button>
        </div>
        <label className="field"><span>{t('paletteRole')}</span>
          <select value={swatch.role} onChange={event => editSwatch(index, { role: event.currentTarget.value as PaletteRole })}>
            {PALETTE_ROLE_KEYS.map(role => <option key={role} value={role}>{paletteRoleLabel(role, locale)}</option>)}
          </select>
        </label>
        {uiMode === 'pro' && weightField(swatch, index, t('paletteWeight'))}
      </div>)}
      {uiMode === 'simple' && palette.swatches.length > 0 && <MoreControls label={t('swatchWeights')}
        count={palette.swatches.filter(swatch => swatch.weight !== undefined).length}
        expanded={false} className="more-controls swatch-weights">
        {palette.swatches.map((swatch, index) => weightField(swatch, index, t('swatchWeightInput', index + 1)))}
      </MoreControls>}
      <div className="v040-row">
        <button className="action-btn" disabled={palette.swatches.length >= MAX_PALETTE_SWATCHES}
          onClick={() => editPalette(current => current.swatches.length >= MAX_PALETTE_SWATCHES ? current : {
            ...current, swatches: [...current.swatches, { hex: '#808080', role: current.swatches.length ? 'accent' : 'dominant' }],
          })}>{t('paletteAdd')}</button>
        <button className="action-btn" disabled={!doc.palette} onClick={() => editPalette(() => undefined)}>{t('paletteClear')}</button>
      </div>
    </div>
  );

  if (inline) return <section className="panel-section palette-panel" data-mode={uiMode}>
    <h2>{t('palettePanel')}</h2>
    {controls}
  </section>;

  return <details className="panel-section palette-panel" data-mode={uiMode} open={expanded ?? !!doc.palette}
    onToggle={event => {
      const open = event.currentTarget.open;
      if (open !== (expanded ?? !!doc.palette)) setExpanded(open);
    }}>
    <summary>{t('palettePanel')}</summary>
    {controls}
  </details>;
}
