import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Eye, EyeOff, LockKeyhole, LockKeyholeOpen, MousePointer2, Plus, Trash2, Upload, X } from 'lucide-react';
import { boardBoxTools, boardTools, colors, critiqueOpShortLabel, critiqueOps, draftKinds, isSketchTool, sketchColors, vectorColors, vectorKinds, type Tool } from '../canvas/geometry';
import { useLocale } from '../i18n/react';
import { MAX_REFERENCE_ASSETS, SKETCH_KIND_KEYS, referenceRoleShortLabel, suggestionSeverityLabel, draftKindLabel, critiqueOpLabel, sketchKindLabel, vectorKindLabel, draftOrder, openItems, type AtelierBoardDocument,
  type ReferenceAsset, type ReferenceRole, type VectorKind } from '../core/schema';
import type { BoardSelection } from '../canvas/Stage';
import type { UpdateDocument } from './Inspector';
import { LayoutComparisonCard, type LayoutComparisonCardProps } from './LayoutComparisonCard';
import { removeBoardBox } from './board-objects';
import type { UiMode } from './ui-mode';

type ReferenceActions = {
  loadingReferences: boolean;
  addReferences: (files: File[]) => void;
  openReference: (id: string) => void;
  removeReference: (id: string) => void;
};

function ReferenceStrip({ references, loadingReferences, addReferences, openReference, removeReference }: ReferenceActions & {
  references: ReferenceAsset[];
}) {
  const { t } = useLocale();
  const fileInput = useRef<HTMLInputElement>(null);
  const full = references.length >= MAX_REFERENCE_ASSETS;
  const addLabel = full ? t('referenceLimitReached') : loadingReferences ? t('loadingReferences') : t('addReference');
  return <section className="panel-section reference-strip" aria-busy={loadingReferences}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = full || loadingReferences ? 'none' : 'copy';
    }}
    onDrop={event => {
      event.preventDefault();
      const files = Array.from(event.dataTransfer.files);
      if (!loadingReferences && files.length) addReferences(files);
    }}>
    <h2>{t('referencesHeader', references.length, MAX_REFERENCE_ASSETS)}
      <span title={full || loadingReferences ? addLabel : t('dropReference')}>
        <button type="button" className="icon-btn" aria-label={addLabel} disabled={full || loadingReferences}
          onClick={() => fileInput.current?.click()}><Plus size={17} /></button>
      </span>
    </h2>
    <input ref={fileInput} type="file" accept="image/*" multiple hidden disabled={full || loadingReferences} onChange={event => {
      addReferences(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
    {references.length > 0 && <div className="reference-thumbnails">
      {references.map(asset => <div className="reference-thumb" key={asset.id}>
        <button type="button" className="reference-thumb-image" title={`Ref ${asset.code} · ${asset.name}`}
          aria-label={t('cropReference', asset.code, asset.name)} onClick={() => openReference(asset.id)}>
          <img src={asset.imageDataUrl} alt="" />
          <span>{asset.code}</span>
        </button>
        <button type="button" className="reference-thumb-remove" title={t('removeAsset')}
          aria-label={t('removeReference', asset.code)} onClick={() => removeReference(asset.id)}><X size={12} /></button>
      </div>)}
    </div>}
    {loadingReferences && <p className="muted" role="status">{t('loadingReferencesStatus')}</p>}
    {!loadingReferences && full && <p className="muted">{t('referencesFull')}</p>}
  </section>;
}

function ReferenceBadge({ code, role = 'none' }: { code: string; role?: ReferenceRole }) {
  const { locale } = useLocale();
  return <span className="reference-badge">
    Ref {code}{role === 'none' ? '' : ` · ${referenceRoleShortLabel(role, locale)}`}
  </span>;
}

function ReferenceVisibility({ visible, toggle }: { visible: boolean; toggle: () => void }) {
  const { t } = useLocale();
  const label = visible ? t('hideOverlay') : t('showOverlay');
  return <button type="button" className="icon-btn" title={label} aria-label={label} aria-pressed={visible} onClick={toggle}>
    {visible ? <Eye size={15} /> : <EyeOff size={15} />}
  </button>;
}

export function changeReviewRound(doc: AtelierBoardDocument, delta: number): AtelierBoardDocument {
  const { critique } = doc;
  const round = Math.max(1, critique.round + delta);
  if (round === critique.round) return doc;
  return { ...doc, critique: {
    ...critique, round, ...(delta > 0 && { suggestions: undefined, suggestionsMeta: undefined }),
  } };
}

type StaleSuggestionsActions = {
  comparison?: LayoutComparisonCardProps;
  regenerating: boolean;
  onRegenerate: () => void;
  onRevert?: () => void;
  onDismiss: () => void;
};

function StaleSuggestionsBanner({ comparison, regenerating, onRegenerate, onRevert, onDismiss }: StaleSuggestionsActions) {
  const { t } = useLocale();
  return <div className="stale-prompt-banner stale-suggestions-banner" role="status">
    <strong>{t('staleSuggestionsTitle')}</strong>
    <p>{t('staleSuggestionsDesc')}</p>
    {comparison && <LayoutComparisonCard {...comparison} compact />}
    <div className="stale-prompt-actions">
      <button type="button" className="action-btn" disabled={regenerating} onClick={onRegenerate}>{t('staleSuggestionsRegenerate')}</button>
      <button type="button" className="action-btn" disabled={!onRevert} onClick={onRevert}>{t('revertMove')}</button>
      <button type="button" className="action-btn" onClick={onDismiss}>{t('staleSuggestionsDismiss')}</button>
    </div>
  </div>;
}

export function Sidebar({ doc, tool, uiMode = 'pro', selected, ghost, opacity, underlay, underlayOpacity,
  setTool, select, setGhost, setOpacity, setUnderlay, setUnderlayOpacity, image, update, onAcceptSuggestion, onDismissSuggestion, onAcceptAllSuggestions, onClearSuggestions,
  staleSuggestionsActions, ...referenceActions }: ReferenceActions & {
  doc: AtelierBoardDocument;
  tool: Tool;
  uiMode?: UiMode;
  selected: BoardSelection | null;
  ghost: boolean;
  opacity: number;
  underlay: boolean;
  underlayOpacity: number;
  setTool: (tool: Tool) => void;
  select: (selection: BoardSelection) => void;
  setGhost: (value: boolean) => void;
  setOpacity: (value: number) => void;
  setUnderlay: (value: boolean) => void;
  setUnderlayOpacity: (value: number) => void;
  image: (file: File) => void;
  update: UpdateDocument;
  onAcceptSuggestion: (id: string) => void;
  onDismissSuggestion: (id: string) => void;
  onAcceptAllSuggestions: () => void;
  onClearSuggestions: () => void;
  staleSuggestionsActions: StaleSuggestionsActions;
}) {
  const { locale, t } = useLocale();
  const draft = doc.mode === 'draft';
  const layers = draftOrder(doc);
  const vectors = doc.vectors ?? [];
  const sketches = doc.sketches ?? [];
  const numbers = new Map(openItems(doc).map((item, index) => [item.id, index + 1]));
  const references = doc.references ?? [];
  const referenceCodes = new Map(references.map(asset => [asset.id, asset.code]));
  const [moreToolsOpen, setMoreToolsOpen] = useState(() => isSketchTool(tool));
  useEffect(() => {
    if (uiMode === 'simple' && isSketchTool(tool)) setMoreToolsOpen(true);
  }, [tool, uiMode]);

  function changeRound(delta: number) {
    update(current => changeReviewRound(current, delta));
  }

  function reorder(id: string, delta: number) {
    update(current => {
      const ordered = draftOrder(current);
      const index = ordered.findIndex(layer => layer.id === id);
      const next = index + delta;
      if (index < 0 || next < 0 || next >= ordered.length) return current;
      [ordered[index], ordered[next]] = [ordered[next], ordered[index]];
      return { ...current, draftElements: ordered.map((layer, rank) => ({ ...layer, zIndex: rank + 1 })) };
    });
  }

  const referenceStrip = <ReferenceStrip references={references} {...referenceActions} />;
  const sketchTools = <div className="tools-list sketch-tools" role="group" aria-label={t('sketchTools')}>
    {SKETCH_KIND_KEYS.map(kind => <button key={kind} type="button" aria-pressed={tool === kind} onClick={() => setTool(kind)}>
      <span className="tool-dot" style={{ color: sketchColors[kind] }} />{sketchKindLabel(kind, locale)} <kbd>{kind === 'flow' ? 'F' : 'C'}</kbd>
    </button>)}
  </div>;

  return <aside className="sidebar" aria-label={draft ? t('toolsLayers') : t('toolsCritique')}>
    <section className="panel-section">
      <h2>{t('tools')}</h2>
      <div className="tools-list">
        <button aria-pressed={tool === 'select'} onClick={() => setTool('select')}><MousePointer2 size={15} />{t('select')} <kbd>V</kbd></button>
        {boardBoxTools(draft).map((key, index) => {
          const kind = key as keyof typeof draftKinds | keyof typeof critiqueOps;
          return <button key={kind} aria-pressed={tool === kind} onClick={() => setTool(kind)}>
            <span className="tool-dot" style={{ color: colors[kind] }} />{draft ? draftKindLabel(key as keyof typeof draftKinds, locale) : `${critiqueOpShortLabel(key as keyof typeof critiqueOps)} · ${critiqueOpLabel(key as keyof typeof critiqueOps, locale)}`} <kbd>{index + 1}</kbd>
          </button>;
        })}
      </div>
    </section>
    <section className="panel-section">
      <h2>{t('vectors')}</h2>
      <div className="tools-list vector-tools">
        {Object.keys(vectorKinds).map(key => {
          const kind = key as VectorKind;
          return <button key={kind} aria-pressed={tool === kind} onClick={() => setTool(kind)}>
            <span style={{ color: vectorColors[kind] }}>{vectorKindLabel(kind, locale)}</span><kbd>{boardTools(draft).indexOf(kind) + 1}</kbd>
          </button>;
        })}
      </div>
    </section>
    {uiMode === 'pro' ? <section className="panel-section">
      <h2>{t('sketchTools')}</h2>
      {sketchTools}
    </section> : <>
      {referenceStrip}
      <details className="panel-section more-tools" open={moreToolsOpen}
        onToggle={event => setMoreToolsOpen(event.currentTarget.open)}>
        <summary>{t('moreTools')}</summary>
        {sketchTools}
      </details>
    </>}
    {!draft && <section className="panel-section inspector-fields">
      <h2>{t('critiqueBase')}</h2>
      <div className="round-controls">
        <span>{t('round', doc.critique.round)}</span>
        <button type="button" aria-label={t('decreaseRound')} disabled={doc.critique.round <= 1} onClick={() => changeRound(-1)}>−</button>
        <button type="button" aria-label={t('increaseRound')} onClick={() => changeRound(1)}>+</button>
      </div>
      <label className="upload"><Upload size={16} />
        <span>{doc.critique.imageName || t('uploadBase')}</span>
        <small>{t('uploadBaseHelp')}</small>
        <input type="file" className="sr-only" accept="image/*" onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) image(file);
          event.currentTarget.value = '';
        }} />
      </label>
      <label className="check"><input type="checkbox" checked={ghost} onChange={event => setGhost(event.target.checked)} /> {t('ghostBlueprint')}</label>
      <label className="field"><span>{t('opacity')} {Math.round(opacity * 100)}%</span>
        <input type="range" min={0} max={100} value={opacity * 100} disabled={!ghost} onChange={event => setOpacity(event.target.valueAsNumber / 100)} />
      </label>
    </section>}
    {draft && doc.critique.imageDataUrl && <section className="panel-section inspector-fields">
      <label className="check"><input type="checkbox" checked={underlay} onChange={event => setUnderlay(event.target.checked)} /> {t('underlay')}</label>
      <label className="field"><span>{t('opacity')} {Math.round(underlayOpacity * 100)}%</span>
        <input type="range" min={0} max={100} value={underlayOpacity * 100} disabled={!underlay}
          onChange={event => setUnderlayOpacity(event.target.valueAsNumber / 100)} />
      </label>
    </section>}
    {uiMode === 'pro' && referenceStrip}
    {!draft && !!doc.critique.suggestions?.length && <section className="panel-section suggestion-panel">
      <header className="v040-row">
        <h2>{t('aiSuggestions')} <span className="count-badge">{doc.critique.suggestions.length}</span></h2>
        <div className="v040-row">
          <button className="action-btn" onClick={onAcceptAllSuggestions}>{t('acceptAllSuggestions')}</button>
          <button className="action-btn" onClick={onClearSuggestions}>{t('clearSuggestions')}</button>
        </div>
      </header>
      {doc.critique.suggestionsMeta?.basedOnOlderLayout === true && <StaleSuggestionsBanner {...staleSuggestionsActions} />}
      {doc.critique.suggestions.map(({ id, op, label, severity }) => <div className="suggestion-row" key={id}
        data-selected={selected?.kind === 'suggestion' && selected.id === id}>
        <button className="row-title suggestion-title" onClick={() => select({ kind: 'suggestion', id })}
          aria-pressed={selected?.kind === 'suggestion' && selected.id === id} title={label}>
          <span className="severity-dot" data-severity={severity} role={severity ? 'img' : undefined}
            aria-label={severity ? suggestionSeverityLabel(severity, locale) : undefined} aria-hidden={!severity} />
          <span>{t('aiSuggestionOp', critiqueOpShortLabel(op))}</span><span className="truncate">{label}</span>
        </button>
        <button className="action-btn suggestion-accept" onClick={() => onAcceptSuggestion(id)}><Plus size={12} />{t('acceptSuggestion')}</button>
        <button className="icon-btn" title={t('dismissSuggestion')} aria-label={t('dismissSuggestion')} onClick={() => onDismissSuggestion(id)}><X size={13} /></button>
      </div>)}
    </section>}
    <section className="panel-section">
      <h2>{draft ? t('layers') : t('diffItems')} <span className="muted">{draft ? layers.length : t('openCount', numbers.size)}</span></h2>
      <div className="layers-list">{draft ? layers.map((layer, index) => {
        const reference = layer.reference;
        const code = reference && referenceCodes.get(reference.assetId);
        return <div className="layer-row" data-selected={selected?.kind === 'layer' && selected.id === layer.id} data-reference={!!reference} key={layer.id}>
          <button className="row-title" onClick={() => select({ kind: 'layer', id: layer.id })} title={layer.label || draftKindLabel(layer.kind, locale)}>
            <span className="truncate"><span style={{ color: colors[layer.kind] }}>#{index + 1}</span> {layer.label || draftKindLabel(layer.kind, locale)}</span>
            {reference && code && <ReferenceBadge code={code} role={reference.role} />}
          </button>
          {reference && <ReferenceVisibility visible={reference.visible}
            toggle={() => update(current => ({ ...current, draftElements: current.draftElements.map(entry => entry.id === layer.id && entry.reference
              ? { ...entry, reference: { ...entry.reference, visible: !entry.reference.visible } } : entry) }))} />}
          <button className="icon-btn" title={t('raiseLayer')} aria-label={t('raiseLayer')} disabled={index === layers.length - 1} onClick={() => reorder(layer.id, 1)}><ArrowUp size={13} /></button>
          <button className="icon-btn" title={t('lowerLayer')} aria-label={t('lowerLayer')} disabled={index === 0} onClick={() => reorder(layer.id, -1)}><ArrowDown size={13} /></button>
          <button className="icon-btn" title={layer.locked ? t('unlock') : t('lock')} aria-label={layer.locked ? t('unlock') : t('lock')} onClick={() =>
            update(current => ({ ...current, draftElements: current.draftElements.map(entry => entry.id === layer.id ? { ...entry, locked: !entry.locked } : entry) }))}>
            {layer.locked ? <LockKeyhole size={13} /> : <LockKeyholeOpen size={13} />}
          </button>
          <button className="icon-btn" title={t('deleteLayer')} aria-label={t('deleteLayer')} onClick={() =>
            update(current => removeBoardBox(current, 'draft', layer.id))}><Trash2 size={13} /></button>
        </div>;
      }) : doc.critique.items.map(item => {
        const reference = item.reference;
        const assetId = reference?.assetId ?? item.referenceAssetId;
        const code = assetId === undefined ? undefined : referenceCodes.get(assetId);
        return <div className="layer-row" data-selected={selected?.kind === 'item' && selected.id === item.id} data-reference={!!code} key={item.id}>
          <button className="row-title" onClick={() => select({ kind: 'item', id: item.id })} title={item.label || critiqueOpLabel(item.op, locale)}>
            <span className="truncate"><span style={{ color: colors[item.op] }}>
              {numbers.has(item.id) ? `#${numbers.get(item.id)}` : '✓'} {critiqueOpShortLabel(item.op)}
            </span> {item.label}</span>
            {code && <ReferenceBadge code={code} role={reference?.role} />}
          </button>
          {reference && <ReferenceVisibility visible={reference.visible} toggle={() => update(current => ({
            ...current, critique: { ...current.critique, items: current.critique.items.map(entry => entry.id === item.id && entry.reference
              ? { ...entry, reference: { ...entry.reference, visible: !entry.reference.visible } } : entry) },
          }))} />}
          <button className="icon-btn" title={item.status === 'open' ? t('resolveItem') : t('reopenItem')} aria-label={item.status === 'open' ? t('resolveItem') : t('reopenItem')}
            onClick={() => update(current => ({ ...current, critique: { ...current.critique, items: current.critique.items.map(entry => entry.id === item.id
              ? { ...entry, status: entry.status === 'open' ? 'resolved' : 'open' } : entry) } }))}><Check size={14} /></button>
          <button className="icon-btn" title={t('deleteItem')} aria-label={t('deleteItem')} onClick={() =>
            update(current => removeBoardBox(current, 'critique', item.id))}><Trash2 size={13} /></button>
        </div>;
      })}</div>
      {(draft ? layers.length === 0 : doc.critique.items.length === 0) && <p className="muted">{t('drawHint')}</p>}
    </section>
    {vectors.length > 0 && <section className="panel-section">
      <h2>{t('vectorList')} <span className="muted">{vectors.length}</span></h2>
      <div className="layers-list">{vectors.map((vector, index) => {
        const title = vector.label || vectorKindLabel(vector.kind, locale);
        const number = `V${index + 1}`;
        return <div className="layer-row" data-selected={selected?.kind === 'vector' && selected.id === vector.id} key={vector.id}>
          <button className="row-title" title={title} onClick={() => select({ kind: 'vector', id: vector.id })}>
            <span style={{ color: vectorColors[vector.kind] }}>{number}</span> {title}
          </button>
          <button className="icon-btn" title={t('deleteVector')} aria-label={t('deleteVectorNumber', number)} onClick={() =>
            update(current => ({ ...current, vectors: current.vectors?.filter(entry => entry.id !== vector.id) }))}><Trash2 size={13} /></button>
        </div>;
      })}</div>
    </section>}
    {sketches.length > 0 && <section className="panel-section">
      <h2>{t('sketchList')} <span className="muted">{sketches.length}</span></h2>
      <div className="layers-list">{sketches.map((sketch, index) => {
        const title = sketch.label || sketchKindLabel(sketch.kind, locale);
        const number = `S${index + 1}`;
        return <div className="layer-row" data-selected={selected?.kind === 'sketch' && selected.id === sketch.id} key={sketch.id}>
          <button className="row-title" title={title} onClick={() => select({ kind: 'sketch', id: sketch.id })}>
            <span className="truncate"><span style={{ color: sketch.color ?? sketchColors[sketch.kind] }}>{number}</span> {title}</span>
          </button>
          <button className="icon-btn" title={t('deleteSketch')} aria-label={t('deleteSketchNumber', number)} onClick={() =>
            update(current => {
              const remaining = current.sketches?.filter(entry => entry.id !== sketch.id);
              return { ...current, sketches: remaining?.length ? remaining : undefined };
            })}><Trash2 size={13} /></button>
        </div>;
      })}</div>
    </section>}
  </aside>;
}

