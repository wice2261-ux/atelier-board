import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { diffPromptParameters, diffPromptText } from '../core/prompt-diff';
import { sourceParameterLabels } from '../core/semantic-lens';
import type { CritiqueSession, CritiqueSourceContext, PromptHistoryEntry } from '../core/schema';
import { useLocale } from '../i18n/react';
import { getLocalePack } from '../i18n';
import { Field } from './Inspector';
import { promptSourceMessage } from './prompt-baseline';

const parameterLabels = {
  model: 'historyModel', loras: 'historyLoras', sampler: 'historySampler', scheduler: 'historyScheduler',
  steps: 'historySteps', cfg: 'historyCfg', guidance: 'historyGuidance', shift: 'historyShift',
  seed: 'historySeed', size: 'historySize',
} as const;

function summarizePrompt(text: string): string {
  const trimmed = text.trim();
  let end = 0;
  let count = 0;
  for (const point of trimmed) {
    end += point.length;
    if (++count === 60) break;
  }
  return trimmed.slice(0, end) + (end < trimmed.length ? '…' : '');
}

function PromptComparison({ label, before, after }: { label: string; before?: string; after: string }) {
  const { t } = useLocale();
  const diff = useMemo(() => before === undefined ? undefined : diffPromptText(before, after), [before, after]);
  return <section className="history-prompt">
    <header>
      <h3>{label}</h3>
      {diff && <span className="muted">{t(diff.mode === 'token' ? 'tokenDiff' : 'clauseDiff', diff.addedCount, diff.removedCount)}</span>}
    </header>
    <div className="history-prompt-text">
      {diff?.segments.length ? diff.segments.map(({ type, text }, index) =>
        type === 'added' ? <ins key={index}>{text}</ins>
          : type === 'removed' ? <del key={index}>{text}</del>
            : <Fragment key={index}>{text}</Fragment>) : after || t('none')}
    </div>
  </section>;
}

export function PromptHistoryModal({ critique, copyPrompt, onClose, onRestore }: {
  critique: CritiqueSession;
  copyPrompt: (text: string) => void;
  onClose: () => void;
  onRestore: (entry: PromptHistoryEntry) => void;
}) {
  const { locale, t } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const history = critique.history ?? [];
  const [selection, setSelection] = useState<string>();
  const [comparison, setComparison] = useState('previous');
  const entry = history.find(candidate => candidate.id === selection) ?? history.at(-1);
  const previous = entry && history[history.indexOf(entry) - 1];
  const comparedEntry = history.find(candidate => candidate !== entry && `entry:${candidate.id}` === comparison);
  const effectiveComparison = comparison === 'current' || comparedEntry ? comparison : 'previous';
  const baseline: Partial<CritiqueSourceContext> | undefined = effectiveComparison === 'current'
    ? critique.sourceContext ?? { positivePrompt: '' }
    : comparedEntry ?? previous;
  const differences = baseline && entry ? diffPromptParameters(baseline, entry, locale) : [];
  const parameters = entry && !baseline ? sourceParameterLabels(entry, locale) : [];

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  return <dialog ref={dialog} className="prompt-history-dialog" aria-labelledby="prompt-history-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="history-header">
      <h2 id="prompt-history-title">{t('promptHistory')}</h2>
      <button type="button" className="action-btn" onClick={onClose}>{t('closeHistory')}</button>
    </header>
    {entry ? <>
      <div className="history-layout">
        <div className="history-list" role="group" aria-label={t('promptHistory')}>
          {[...history].reverse().map(snapshot => {
            const preview = summarizePrompt(snapshot.positivePrompt);
            return <button type="button" key={snapshot.id} aria-pressed={entry.id === snapshot.id} onClick={() => {
              setSelection(snapshot.id);
              setComparison('previous');
            }}>
              <span className="history-entry-meta">
                <strong>R{snapshot.round}</strong>
                <span className="source-badge" data-source={snapshot.source}>{t(promptSourceMessage[snapshot.source])}</span>
                <time dateTime={snapshot.createdAt}>{(() => {
                  const date = new Date(snapshot.createdAt);
                  const formatLocale = getLocalePack(locale)?.htmlLang ?? locale;
                  try { return date.toLocaleTimeString(formatLocale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
                  catch { return date.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
                })()}</time>
              </span>
              {(snapshot.note || snapshot.imageName) && <span>{snapshot.note || snapshot.imageName}</span>}
              {preview && <span className="muted">{preview}</span>}
            </button>;
          })}
        </div>
        <div className="history-comparison">
          <Field label={t('historyCompareWith')}>
            <select value={effectiveComparison} onChange={event => setComparison(event.target.value)}>
              <option value="previous">{t(previous ? 'previousSnapshot' : 'snapshotOnly')}</option>
              <option value="current">{t('currentBaseline')}</option>
              {history.filter(candidate => candidate.id !== entry.id).reverse().map(candidate =>
                <option key={candidate.id} value={`entry:${candidate.id}`}>
                  R{candidate.round} · {(() => {
                    const date = new Date(candidate.createdAt);
                    const formatLocale = getLocalePack(locale)?.htmlLang ?? locale;
                    try { return date.toLocaleString(formatLocale); }
                    catch { return date.toLocaleString('en'); }
                  })()}
                </option>)}
            </select>
          </Field>
          <PromptComparison label={t('positivePrompt')} before={baseline && (baseline.positivePrompt ?? '')} after={entry.positivePrompt} />
          <PromptComparison label={t('negativePrompt')} before={baseline && (baseline.negativePrompt ?? '')} after={entry.negativePrompt ?? ''} />
          {parameters.length > 0 && <p className="muted">{parameters.join(' ｜ ')}</p>}
          {differences.length > 0 && <div>
            <h3>{t('parameterChanges')}</h3>
            <dl className="history-parameters">{differences.map(({ key, before, after }) =>
              <Fragment key={key}>
                <dt>{Object.hasOwn(parameterLabels, key) ? t(parameterLabels[key as keyof typeof parameterLabels]) : key}</dt>
                <dd><del>{before ?? '—'}</del> → <ins>{after ?? '—'}</ins></dd>
              </Fragment>)}</dl>
          </div>}
        </div>
      </div>
      <footer className="history-actions">
        <button type="button" className="primary-btn" onClick={() => onRestore(entry)}>{t('restorePromptSnapshot')}</button>
        <button type="button" className="action-btn" disabled={!entry.positivePrompt.trim()}
          onClick={() => copyPrompt(entry.positivePrompt)}>{t('copyPositivePrompt')}</button>
        {entry.negativePrompt?.trim() && <button type="button" className="action-btn"
          onClick={() => copyPrompt(entry.negativePrompt ?? '')}>{t('copyNegativePrompt')}</button>}
      </footer>
    </> : <p className="muted">{t('promptHistoryEmpty')}</p>}
  </dialog>;
}
