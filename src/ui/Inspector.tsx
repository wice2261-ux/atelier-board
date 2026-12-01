import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { critiqueOpShortLabel, critiqueOps, draftKinds, fitCanvasBBox } from '../canvas/geometry';
import { parseSourceMossDraft } from '../core/comfy-metadata';
import { appendPromptHistory, createPromptHistoryEntry, fitsPromptHistoryEntry } from '../core/prompt-history';
import { promptSourceMessage } from './prompt-baseline';
import { sourceParameterLabels } from '../core/semantic-lens';
import { useLocale } from '../i18n/react';
import { TARGET_MODEL_KEYS, PROMPT_LANGUAGE_KEYS, targetModelLabel, promptLanguageLabel, critiqueStrategyLabel, draftKindLabel, critiqueOpLabel, vectorKindLabel, vectorDepthLabel, referenceRoleLabel, REFERENCE_ROLE_LABELS, VECTOR_DEPTH_LABELS, VECTOR_KIND_LABELS, effectiveCritiqueStrategy, normalizeRotation, rotatedBBoxBounds,
  type PromptProfile, type AtelierBoardDocument, type BBoxXYXY, type BoardVector, type CritiqueItem, type CritiqueSourceContext, type CritiqueStrategy,
  type DraftElement, type ReferenceAsset, type ReferenceClipBinding, type ReferenceRole, type VectorDepthHint, type VectorKind } from '../core/schema';

export type UpdateDocument = (change: (doc: AtelierBoardDocument) => AtelierBoardDocument, coalesceKey?: string) => void;

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export function NumberField({ label, value, onChange, min, max, disabled, step = 1 }: {
  label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; disabled?: boolean; step?: number | 'any';
}) {
  return <label className="field"><span>{label}</span>
    <input key={value} type="number" defaultValue={value} min={min} max={max} disabled={disabled} step={step}
      onBlur={event => {
        const input = event.currentTarget;
        const next = input.valueAsNumber;
        if (input.validity.valid && Number.isFinite(next) && next !== value) onChange(next);
        input.value = String(value);
      }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
  </label>;
}

function RotationFields({ label, value, disabled, onChange }: {
  label: string; value: number; disabled?: boolean; onChange: (angle: number, sliding?: boolean) => void;
}) {
  const { t } = useLocale();
  return <div className="inspector-fields" role="group" aria-label={label}>
    <NumberField label={label} value={value} min={-180} max={180} step="any" disabled={disabled} onChange={onChange} />
    <input aria-label={label} type="range" min={-180} max={180} step={1} value={value} disabled={disabled}
      onChange={event => onChange(event.target.valueAsNumber, true)} />
    <div className="preview-tabs">
      <button type="button" disabled={disabled} onClick={() => onChange(normalizeRotation(value - 15))}>−15°</button>
      <button type="button" disabled={disabled} aria-label={t('resetRotation')} title={t('resetRotation')} onClick={() => onChange(0)}>0°</button>
      <button type="button" disabled={disabled} onClick={() => onChange(normalizeRotation(value + 15))}>+15°</button>
    </div>
  </div>;
}

function BoxCoordinates({ box, canvas, rotation, onChange }: {
  box: BBoxXYXY; canvas: AtelierBoardDocument['canvas']; rotation?: number; onChange: (box: BBoxXYXY) => void;
}) {
  const { t } = useLocale();
  const [left, top, right, bottom] = rotatedBBoxBounds(box, rotation);
  const overflow = left < 0 || top < 0 || right > canvas.width || bottom > canvas.height;
  return <>
    <div className="coords">{['X1', 'Y1', 'X2', 'Y2'].map((label, index) =>
      <NumberField key={label} label={label} value={box[index]} step="any" onChange={value => {
        const edited: BBoxXYXY = [...box];
        edited[index] = value;
        const fitted = fitCanvasBBox(edited, canvas.width, canvas.height);
        if (fitted) onChange(fitted);
      }} />)}</div>
    {overflow && <p className="muted">{t('extendsPastCanvas')}</p>}
  </>;
}

function ReferenceProperties({ reference, asset, recrop, patch, opacityKey }: {
  reference: ReferenceClipBinding;
  asset: ReferenceAsset;
  recrop: () => void;
  patch: (reference: ReferenceClipBinding, coalesceKey?: string) => void;
  opacityKey: string;
}) {
  const { locale, t } = useLocale();
  return <div className="reference-properties inspector-fields">
    <div className="flex items-center justify-between gap-2">
      <span className="reference-badge" title={asset.name}>Ref {asset.code}</span>
      <button type="button" className="action-btn" onClick={recrop}>{t('recrop')}</button>
    </div>
    <Field label={t('referenceRole')}><select value={reference.role} onChange={event =>
      patch({ ...reference, role: event.target.value as ReferenceRole })}>
      {Object.keys(REFERENCE_ROLE_LABELS).map(value => <option key={value} value={value}>{referenceRoleLabel(value as keyof typeof REFERENCE_ROLE_LABELS, locale)}</option>)}
    </select></Field>
    <Field label={t('overlayOpacity', Math.round(reference.opacity * 100))}>
      <input type="range" min={0} max={100} value={reference.opacity * 100} onChange={event =>
        patch({ ...reference, opacity: event.target.valueAsNumber / 100 }, opacityKey)} />
    </Field>
    <label className="check">
      <input type="checkbox" checked={reference.visible} onChange={event =>
        patch({ ...reference, visible: event.target.checked })} />
      {reference.visible ? <Eye size={15} /> : <EyeOff size={15} />} {t('visibleOnCanvas')}
    </label>
  </div>;
}

export function Inspector({ doc, layer, item, vector, update, updateLayer, updateItem, updateVector, restoreSourceDraft, pinRestoreTarget, recropReference, notify, copyPrompt, openHistory }: {
  doc: AtelierBoardDocument;
  layer?: DraftElement;
  item?: CritiqueItem;
  vector?: BoardVector;
  update: UpdateDocument;
  updateLayer: (patch: Partial<DraftElement>, coalesceKey?: string) => void;
  updateItem: (patch: Partial<CritiqueItem>, coalesceKey?: string) => void;
  updateVector: (patch: Partial<BoardVector>, coalesceKey?: string) => void;
  restoreSourceDraft?: () => void;
  pinRestoreTarget: () => void;
  recropReference: (assetId: string) => void;
  notify: (message: string) => void;
  copyPrompt: (text: string) => void;
  openHistory: () => void;
}) {
  const { locale, t } = useLocale();
  const draft = doc.mode === 'draft';
  const { critique } = doc;
  const references = doc.references ?? [];
  const reference = layer?.reference ?? item?.reference;
  const referenceAsset = references.find(asset => asset.id === (reference?.assetId ?? item?.referenceAssetId));
  const source = critique.sourceContext;
  const hasPositivePrompt = Boolean(source?.positivePrompt.trim());
  const hasPrompt = hasPositivePrompt || Boolean(source?.negativePrompt?.trim());
  const strategy = effectiveCritiqueStrategy(critique);
  const strategies: CritiqueStrategy[] = hasPositivePrompt ? ['incremental', 'reference-remix', 'iterative-restore'] : ['reference-remix', 'iterative-restore'];
  const sourcePanel = useRef<HTMLDetailsElement>(null);
  const automaticSource = source && source.source !== 'manual' ? source : undefined;
  useEffect(() => {
    if (automaticSource && sourcePanel.current) sourcePanel.current.open = true;
  }, [automaticSource, draft]);
  const parameters = source ? sourceParameterLabels(source, locale) : [];
  const supplied = source && (source.positivePrompt.trim() || source.negativePrompt?.trim() || parameters.length);
  const sourceStatus = supplied ? source.source : 'missing';

  const promptProfile = doc.promptProfile ?? { targetModel: 'auto', promptLanguage: 'auto' };

  function changeProfile(patch: Partial<PromptProfile>, coalesceKey?: string) {
    update(current => {
      const next: PromptProfile = { targetModel: 'auto', promptLanguage: 'auto', ...current.promptProfile, ...patch };
      if (next.targetModel !== 'custom') next.customModel = undefined;
      return { ...current, promptProfile: next.targetModel === 'auto' && next.promptLanguage === 'auto' ? undefined : next };
    }, coalesceKey);
  }

  function savePromptSnapshot() {
    if (!source || !hasPrompt) return;
    if (!fitsPromptHistoryEntry(source)) {
      notify(t('promptSnapshotTooLarge'));
      return;
    }
    const entry = createPromptHistoryEntry(source, { round: critique.round, imageName: critique.imageName });
    if (appendPromptHistory(critique.history, entry) === critique.history) {
      notify(t('promptSnapshotDuplicate'));
      return;
    }
    update(current => {
      const { critique } = current;
      const history = appendPromptHistory(critique.history, entry);
      return history === critique.history ? current : { ...current, critique: { ...critique, history } };
    });
    notify(t('promptSnapshotSaved'));
  }

  function editSourcePrompt(key: 'positivePrompt' | 'negativePrompt', value: string, coalesceKey?: string) {
    update(current => {
      const context: CritiqueSourceContext = {
        positivePrompt: '', ...current.critique.sourceContext, source: 'manual', [key]: value,
      };
      if (key === 'positivePrompt') context.hasMossLayout = parseSourceMossDraft(context, current.canvas) ? true : undefined;
      const { critique } = current;
      const strategy = key === 'positivePrompt' && value.trim() && !critique.sourceContext?.positivePrompt.trim()
        && critique.strategy !== 'iterative-restore' ? undefined : critique.strategy;
      return { ...current, critique: { ...critique, strategy, sourceContext: context } };
    }, coalesceKey);
  }
  function promptField(key: 'positivePrompt' | 'negativePrompt', label: string, rows: number) {
    async function paste() {
      try {
        editSourcePrompt(key, await navigator.clipboard.readText());
      } catch {
        notify(t('pasteHint'));
      }
    }

    return <div className="field">
      <div className="flex items-center justify-between gap-2">
        <label className="muted" htmlFor={key}>{label}</label>
        <div className="preview-tabs text-xs">
          <button type="button" aria-label={t('copyField', label)} disabled={!source?.[key]?.trim()}
            onClick={() => copyPrompt(source?.[key] ?? '')}>{t('copy')}</button>
          <button type="button" aria-label={t('pasteField', label)} onClick={paste}>{t('paste')}</button>
          <button type="button" aria-label={t('clearField', label)} onClick={() => editSourcePrompt(key, '')}>{t('clear')}</button>
        </div>
      </div>
      <textarea id={key} rows={rows} value={source?.[key] ?? ''} onChange={event => editSourcePrompt(key, event.target.value, `source:${key}`)} />
    </div>;
  }
  const summaryField = (key: 'visualFocus' | 'feeling' | 'caption', label: string) =>
    <Field label={label}><textarea rows={2} value={doc.summary[key]}
      onChange={event => { const value = event.target.value; update(current => ({ ...current, summary: { ...current.summary, [key]: value } }), `summary:${key}`); }} /></Field>;
  function clearTarget() {
    update(current => ({ ...current, critique: {
      ...current.critique, targetImageName: undefined, targetImageDataUrl: undefined,
    } }));
  }
  return <>
    {!draft && <section className="panel-section inspector-fields" aria-label={t('critiqueStrategy')}>
      <h2>{t('critiqueStrategy')}</h2>
      <div className="preview-tabs flex-wrap" role="group" aria-label={t('switchStrategy')}>
        {strategies.map(value => <button key={value} aria-pressed={strategy === value}
          onClick={() => update(current => ({ ...current, critique: { ...current.critique, strategy: value } }))}>
          {critiqueStrategyLabel(value, locale)}
        </button>)}
      </div>
      <p className="muted">
        {strategy === 'reference-remix' ? t('remixHelp')
          : strategy === 'iterative-restore' ? t('restoreHelp')
            : t('incrementalHelp')}
      </p>
      {strategy === 'iterative-restore' && <div className="inspector-fields" role="group" aria-label={t('restoreTarget')}>
        {critique.targetImageDataUrl ? <>
          <div className="flex items-center gap-2">
            <img className="h-12 w-12 rounded object-contain" src={critique.targetImageDataUrl} alt={t('restoreTarget')} />
            <span className="break-all">{critique.targetImageName ?? t('restoreTarget')}</span>
          </div>
          <button className="action-btn" onClick={clearTarget}>{t('clearTarget')}</button>
        </> : <button className="action-btn" disabled={!critique.imageDataUrl} onClick={pinRestoreTarget}>{t('pinTarget')}</button>}
      </div>}
      {strategy !== 'iterative-restore' && critique.targetImageDataUrl && <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="muted">{t('unusedTarget')}</span>
        <button className="action-btn" onClick={clearTarget}>{t('clearTarget')}</button>
      </div>}
    </section>}
    <details key={doc.mode} className="panel-section" ref={sourcePanel} open={!draft || hasPrompt}>
      <summary>{t(draft ? 'promptBaseline' : 'sourceContext')} <span className="source-badge" data-source={sourceStatus}>
        {t(promptSourceMessage[sourceStatus])}
      </span></summary>
      <div className="inspector-fields pt-3">
        <div className="flex flex-wrap gap-2">
          <button type="button" className="action-btn" disabled={!hasPrompt} onClick={savePromptSnapshot}>{t('savePromptSnapshot')}</button>
          <button type="button" className="action-btn" onClick={openHistory}>{t('promptHistoryCount', critique.history?.length ?? 0)}</button>
        </div>
        {parameters.length > 0 && <p className="muted source-parameters">{parameters.join(' ｜ ')}</p>}
        {promptField('positivePrompt', t('positivePrompt'), 4)}
        {promptField('negativePrompt', t('negativePrompt'), 3)}
        {restoreSourceDraft && <button className="action-btn" onClick={restoreSourceDraft}>
          {source?.source === 'comfyui-png' && doc.draftElements.length > 0 ? t('restoreMossGhost') : t('restoreGhost')}
        </button>}
      </div>
    </details>
    <section className="panel-section inspector-fields">
      <h2>{t('properties')}</h2>
      {vector ? <Fragment key={vector.id}>
        <Field label={t('type')}><select value={vector.kind} onChange={event => updateVector({ kind: event.target.value as VectorKind })}>
          {Object.keys(VECTOR_KIND_LABELS).map(value =>
            <option key={value} value={value}>{vectorKindLabel(value as VectorKind, locale)}</option>)}
        </select></Field>
        <Field label={t('label')}><input value={vector.label} onChange={event => updateVector({ label: event.target.value }, `vector:${vector.id}:label`)} /></Field>
        <Field label={t('depth')}><select value={vector.depthHint ?? 'neutral'} onChange={event => updateVector({ depthHint: event.target.value as VectorDepthHint })}>
          {Object.keys(VECTOR_DEPTH_LABELS).map(value => <option key={value} value={value}>{vectorDepthLabel(value as VectorDepthHint, locale)}</option>)}
        </select></Field>
        <Field label={t('notes')}><textarea rows={3} value={vector.comment}
          onChange={event => updateVector({ comment: event.target.value }, `vector:${vector.id}:comment`)} /></Field>
        {(['from', 'to'] as const).map(endpoint => <div className="coords" key={endpoint}>
          {(['X', 'Y'] as const).map((axis, index) => <NumberField key={axis}
            label={`${endpoint === 'from' ? t('start') : t('end')} ${axis}`} value={vector[endpoint][index]} step="any" onChange={value => {
              const point: BoardVector['from'] = [...vector[endpoint]];
              point[index] = value;
              updateVector({ [endpoint]: point });
            }} />)}
        </div>)}
        <button className="action-btn" onClick={() => updateVector({ from: vector.to, to: vector.from })}>{t('reverseVector')}</button>
      </Fragment> : draft && layer ? <Fragment key={layer.id}>
        {reference && referenceAsset && <ReferenceProperties reference={reference} asset={referenceAsset}
          recrop={() => recropReference(referenceAsset.id)}
          patch={(binding, key) => updateLayer({ reference: binding }, key)} opacityKey={`layer:${layer.id}:opacity`} />}
        <Field label={t('label')}><input value={layer.label} onChange={event => updateLayer({ label: event.target.value }, `layer:${layer.id}:label`)} /></Field>
        <Field label={t('type')}><select value={layer.kind} onChange={event => updateLayer({ kind: event.target.value as DraftElement['kind'] })}>
          {Object.keys(draftKinds).map(value => <option key={value} value={value}>{draftKindLabel(value as DraftElement['kind'], locale)}</option>)}
        </select></Field>
        <Field label={t('appearance')}><textarea rows={2} value={layer.caption} onChange={event => updateLayer({ caption: event.target.value }, `layer:${layer.id}:caption`)} /></Field>
        <Field label={t('visibleText')}><textarea rows={2} value={layer.text ?? ''} onChange={event => updateLayer({ text: event.target.value }, `layer:${layer.id}:text`)} /></Field>
        <label className="check"><input type="checkbox" checked={layer.locked} onChange={event => updateLayer({ locked: event.target.checked })} /> {t('lockBox')}</label>
        <BoxCoordinates box={layer.bbox} canvas={doc.canvas} rotation={layer.rotation} onChange={bbox => updateLayer({ bbox })} />
        <RotationFields label={t('rotationAngle')} value={layer.rotation ?? 0} disabled={layer.locked}
          onChange={(rotation, sliding) => updateLayer({ rotation }, sliding ? `layer:${layer.id}:rotation` : undefined)} />
        {doc.outputIntent === 'regional-area' && <div className="inspector-fields">
          <Field label={t('regionalStrength', (layer.strength ?? 1).toFixed(2))}>
            <input type="range" min={0.1} max={2} step={0.05} value={layer.strength ?? 1} disabled={layer.locked}
              onChange={event => updateLayer({ strength: event.target.valueAsNumber }, `layer:${layer.id}:strength`)} />
          </Field>
          <button type="button" className="action-btn" disabled={layer.locked || layer.strength === undefined}
            onClick={() => updateLayer({ strength: undefined })}>{t('resetRegionalStrength')}</button>
        </div>}
      </Fragment> : !draft && item ? <Fragment key={item.id}>
        <Field label={t('operation')}><select value={item.op} onChange={event => {
          const op = event.target.value as CritiqueItem['op'];
          updateItem({ op });
        }}>
          {Object.keys(critiqueOps).map(value => <option key={value} value={value}>{critiqueOpShortLabel(value as CritiqueItem['op'])} · {critiqueOpLabel(value as CritiqueItem['op'], locale)}</option>)}
        </select></Field>
        <Field label={t('label')}><input value={item.label} onChange={event => updateItem({ label: event.target.value }, `item:${item.id}:label`)} /></Field>
        <Field label={t('revisionNote')}><textarea rows={3} value={item.comment} onChange={event => updateItem({ comment: event.target.value }, `item:${item.id}:comment`)} /></Field>
        {references.length > 0 && <Field label={t('linkedReference')}>
          <select value={item.reference ? 'clip' : referenceAsset ? `asset:${referenceAsset.id}` : ''} onChange={event => {
            const value = event.target.value;
            updateItem({ reference: undefined, referenceAssetId: value ? value.slice('asset:'.length) : undefined });
          }}>
            <option value="">{t('none')}</option>
            {item.reference && referenceAsset && <option value="clip" disabled>Ref {referenceAsset.code} {t('cropOption')}</option>}
            {references.map(asset => <option key={asset.id} value={`asset:${asset.id}`}>Ref {asset.code} · {asset.name} {t('wholeOption')}</option>)}
          </select>
        </Field>}
        {item.op !== 'remove' && referenceAsset && (item.reference ? <ReferenceProperties reference={item.reference} asset={referenceAsset}
          recrop={() => recropReference(referenceAsset.id)}
          patch={(binding, key) => updateItem({ reference: binding }, key)} opacityKey={`item:${item.id}:opacity`} />
          : <button type="button" className="action-btn" onClick={() => recropReference(referenceAsset.id)}>{t('cropOverlay')}</button>)}
        <BoxCoordinates box={item.actualBbox} canvas={doc.canvas} rotation={item.actualRotation} onChange={actualBbox => updateItem({ actualBbox })} />
        <RotationFields label={t('actualRotation')} value={item.actualRotation ?? 0}
          onChange={(actualRotation, sliding) => updateItem({ actualRotation }, sliding ? `item:${item.id}:actualRotation` : undefined)} />
        {item.op === 'move' && item.targetBbox && <>
          <BoxCoordinates box={item.targetBbox} canvas={doc.canvas} rotation={item.targetRotation} onChange={targetBbox => updateItem({ targetBbox })} />
          <RotationFields label={t('targetRotation')} value={item.targetRotation ?? 0}
            onChange={(targetRotation, sliding) => updateItem({ targetRotation }, sliding ? `item:${item.id}:targetRotation` : undefined)} />
        </>}
        <Field label={t('status')}><select value={item.status} onChange={event => updateItem({ status: event.target.value as CritiqueItem['status'] })}>
          <option value="open">{t('open')}</option><option value="resolved">{t('resolved')}</option>
        </select></Field>
      </Fragment> : <p className="muted">{t('propertiesHint')}</p>}
    </section>
    <details className="panel-section" open>
      <summary>{t('imageInfo')}</summary>
      <div className="inspector-fields pt-3">
        <Field label={t('targetModel')}><select value={promptProfile.targetModel}
          onChange={event => changeProfile({ targetModel: event.target.value as PromptProfile['targetModel'] })}>
          {TARGET_MODEL_KEYS.map(value => <option key={value} value={value}>{targetModelLabel(value, locale)}</option>)}
        </select></Field>
        {promptProfile.targetModel === 'custom' && <Field label={t('customModel')}>
          <input maxLength={120} value={promptProfile.customModel ?? ''}
            onChange={event => changeProfile({ customModel: event.target.value }, 'promptProfile:customModel')} />
        </Field>}
        <Field label={t('promptLanguage')}><select value={promptProfile.promptLanguage}
          onChange={event => changeProfile({ promptLanguage: event.target.value as PromptProfile['promptLanguage'] })}>
          {PROMPT_LANGUAGE_KEYS.map(value => <option key={value} value={value}>{promptLanguageLabel(value, locale)}</option>)}
        </select></Field>
        {draft ? <>
        <Field label={t('outputIntent')}><select value={doc.outputIntent} onChange={event => {
          const outputIntent = event.target.value as AtelierBoardDocument['outputIntent'];
          update(current => ({ ...current, outputIntent }));
        }}>
          <option value="spatial-discussion">{t('spatialIntent')}</option>
          <option value="moss-layout-json">{t('mossIntent')}</option>
          <option value="regional-area">{t('regionalIntent')}</option>
        </select></Field>
        {summaryField('visualFocus', t('visualFocus'))}
        {summaryField('feeling', t('feeling'))}
        {summaryField('caption', t('summary'))}
        <Field label={t('metaTags')}><input value={doc.summary.meta.join(',')} onChange={event => {
          const meta = event.target.value.split(/[,，]/);
          update(current => ({ ...current, summary: { ...current.summary, meta } }), 'summary:meta');
        }} /></Field>
      </> : <Field label={t('globalFeedback')}><textarea rows={4} value={doc.critique.globalNote} onChange={event => {
        const globalNote = event.target.value;
        update(current => ({ ...current, critique: { ...current.critique, globalNote } }), 'critique:globalNote');
      }} /></Field>}</div>
    </details>
  </>;
}


export function StudioActions({ offline, canAttach, submitting, onSubmit, children }: {
  offline: boolean;
  canAttach: boolean;
  submitting: boolean;
  onSubmit: (attach: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useLocale();
  return <section className="panel-section exports" aria-label={t('studioActions')}>
    <button className="primary-btn" disabled={submitting} onClick={() => onSubmit(false)}>
      {submitting ? t('submitting') : t('pushToStudio')}
    </button>
    {canAttach && <button className="action-btn" disabled={submitting} onClick={() => onSubmit(true)}>{t('attachNext')}</button>}
    <details key={String(offline)} open={offline}>
      <summary>{t('manualExports')}</summary>
      <div className="exports pt-2">{children}</div>
    </details>
  </section>;
}
