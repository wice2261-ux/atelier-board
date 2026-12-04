import type { ReactNode } from 'react';
import { useLocale } from '../i18n/react';

export function MoreControls({ label, count = 0, expanded, className = 'more-controls', children }: {
  label: string;
  count?: number;
  expanded: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useLocale();
  if (expanded) return <>{children}</>;

  return <details className={className}>
    <summary>
      <span>{label}</span>
      {count > 0 && <span className="more-controls-badge">{t('moreControlsCount', count)}</span>}
    </summary>
    <div className="inspector-fields more-controls-content">{children}</div>
  </details>;
}
