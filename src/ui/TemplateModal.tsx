import { useEffect, useRef, useState } from 'react';
import { colors } from '../canvas/geometry';
import { COMPOSITION_TEMPLATES, type CompositionTemplateMeta } from '../core/templates';
import { useLocale } from '../i18n/react';

const categories = {
  all: 'templateAll', portrait: 'templatePortrait', scene: 'templateScene',
  action: 'templateAction', design: 'templateDesign',
} as const;

export function TemplateModal({ occupied, onClose, onApply }: {
  occupied: boolean;
  onClose: () => void;
  onApply: (id: string, keepCanvasSize: boolean) => void;
}) {
  const { locale, t } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const [category, setCategory] = useState<keyof typeof categories>('all');
  const [keepSize, setKeepSize] = useState(false);
  const [pending, setPending] = useState<CompositionTemplateMeta>();
  function close() {
    dialog.current?.close();
    onClose();
  }

  function apply(id: string) {
    dialog.current?.close();
    onApply(id, keepSize);
  }

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  return <dialog ref={dialog} className="template-dialog" aria-labelledby="template-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="v040-row">
      <h2 id="template-title">{t('compositionTemplates')}</h2>
      <button className="action-btn" onClick={close}>{t('cancel')}</button>
    </header>
    <div className="v040-row">
      <div className="preview-tabs">{(Object.keys(categories) as (keyof typeof categories)[]).map(key =>
        <button key={key} aria-pressed={key === category} onClick={() => { setCategory(key); setPending(undefined); }}>{t(categories[key])}</button>)}</div>
      <label><input type="checkbox" checked={keepSize} onChange={event => setKeepSize(event.target.checked)} /> {t('templateKeepSize')}</label>
    </div>
    {pending && <div className="template-confirm" role="status">
      <strong>{pending.title[locale]}</strong>
      <p>{t('templateConfirm')}</p>
      <div className="v040-row">
        <button className="primary-btn" onClick={() => apply(pending.id)}>{t('templateApply')}</button>
        <button className="action-btn" onClick={() => setPending(undefined)}>{t('cancel')}</button>
      </div>
    </div>}
    <div className="template-grid">{COMPOSITION_TEMPLATES.filter(template => category === 'all' || template.category === category).map(template => {
      const { id, title, description, aspectLabel, previewBoxes, previewHorizonY, previewVpX, recommendedCanvas } = template;
      const height = 100;
      const width = height * recommendedCanvas.width / recommendedCanvas.height;
      return <button key={id} className="template-card" aria-pressed={pending?.id === id}
        onClick={() => occupied ? setPending(template) : apply(id)}>
        <svg viewBox={`0 0 ${width} ${height}`} style={{ aspectRatio: width / height }} aria-hidden="true">
          {previewHorizonY !== undefined && <line x1="0" x2={width} y1={previewHorizonY * height} y2={previewHorizonY * height} stroke="currentColor" strokeDasharray="4 3" />}
          {previewBoxes.map(({ bbox: [x1, y1, x2, y2], kind }, index) => <rect key={index}
            x={x1 * width} y={y1 * height} width={(x2 - x1) * width} height={(y2 - y1) * height} rx="2"
            fill={colors[kind]} fillOpacity="0.22" stroke={colors[kind]} />)}
          {previewHorizonY !== undefined && previewVpX !== undefined &&
            <circle cx={previewVpX * width} cy={previewHorizonY * height} r="3" fill="currentColor" />}
        </svg>
        <span className="v040-row"><strong>{title[locale]}</strong><span className="muted">{aspectLabel}</span></span>
        <span className="muted">{description[locale]}</span>
      </button>;
    })}</div>
  </dialog>;
}
