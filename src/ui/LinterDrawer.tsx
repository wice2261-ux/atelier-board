import type { LintIssue } from '../core/board-linter';
import { useLocale } from '../i18n/react';

export function visibleLints(issues: readonly LintIssue[], dismissed: readonly string[]) {
  const hidden = new Set(dismissed);
  return issues.filter(issue => !hidden.has(issue.id));
}

export function LinterDrawer({ issues, dismissed, onRestore, onDismiss, onSelect }: {
  issues: LintIssue[];
  dismissed: boolean;
  onRestore: () => void;
  onDismiss: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const { t } = useLocale();
  return <section id="board-linter" className="linter-drawer" aria-labelledby="linter-title">
    <header className="v040-row"><h2 id="linter-title">{t('linterTitle')}</h2>
      {dismissed && <button className="action-btn" onClick={onRestore}>{t('linterRestore')}</button>}
    </header>
    {issues.length === 0 && <p className="muted">{t('linterEmpty')}</p>}
    <ul>{issues.map(({ id, level, elementId, message }) => <li key={id}>
      <span className="lint-level" data-level={level}>{t(level === 'warning' ? 'linterWarning' : 'linterTip')}</span>
      {elementId ? <button className="lint-location" onClick={() => onSelect(elementId)}>{message}</button> : <span>{message}</span>}
      <button className="action-btn" onClick={() => onDismiss(id)}>{t('linterIgnore')}</button>
    </li>)}</ul>
  </section>;
}
