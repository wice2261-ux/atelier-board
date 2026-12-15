import { useEffect, useRef, useState } from 'react';
import { didLastCustomPackSavePersist, MAX_LOCALE_PACK_BYTES } from '../i18n';
import { useLocale } from '../i18n/react';

export interface LocalePackModalProps {
  onClose: () => void;
  onDownloadTemplate: () => void;
  notify: (message: string, error?: boolean) => void;
}

export function LocalePackModal({ onClose, onDownloadTemplate, notify }: LocalePackModalProps) {
  const { locale, setLocale, t, availableLocales, importLocalePack, removeLocalePack } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');

  function close() {
    dialog.current?.close();
    onClose();
  }

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal?.();
    return () => modal?.close?.();
  }, []);

  async function handleImport(file: File) {
    setError('');
    try {
      if (file.size > MAX_LOCALE_PACK_BYTES) throw new Error(t('localePackTooLarge'));
      const { pack, warnings, persisted } = importLocalePack(await file.text());
      setLocale(pack.locale);
      const label = `${pack.nativeName} (${pack.locale})`;
      const baseMessage = warnings.length
        ? t('localePackImportedWithWarnings', label, warnings.length)
        : t('localePackImported', label);
      notify(persisted ? baseMessage : baseMessage + t('localePackSessionOnly'));
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      notify(message, true);
    }
  }

  return <dialog ref={dialog} className="locale-dialog" aria-labelledby="locale-pack-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="v040-row">
      <h2 id="locale-pack-title">{t('localePackModalTitle')}</h2>
      <button type="button" className="action-btn" onClick={close}>{t('cancel')}</button>
    </header>
    <p className="muted">{t('localePackModalHelp')}</p>
    <div className="locale-pack-list" role="list">
      {availableLocales.map(pack => <div className="locale-pack-row" role="listitem" key={pack.locale}>
        <button type="button" className="locale-select-btn" aria-pressed={pack.locale === locale}
          onClick={() => setLocale(pack.locale)}>
          <strong>{pack.nativeName}</strong>
          <span className="muted">{pack.englishName} · {pack.locale}</span>
        </button>
        <span className="count-badge">{t(pack.builtin ? 'localePackBuiltin' : 'localePackCustom')}</span>
        {!pack.builtin && <button type="button" className="action-btn" onClick={() => {
          if (removeLocalePack(pack.locale)) {
            const base = t('localePackRemoved', `${pack.nativeName} (${pack.locale})`);
            notify(didLastCustomPackSavePersist() ? base : base + t('localePackSessionOnly'));
          }
        }}>{t('removeLocalePack')}</button>}
      </div>)}
    </div>
    {error && <p className="error-text" role="alert">{error}</p>}
    <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) void handleImport(file);
    }} />
    <div className="dialog-actions">
      <button type="button" className="action-btn" onClick={onDownloadTemplate}>{t('exportLocaleTemplate')}</button>
      <button type="button" className="primary-btn" onClick={() => fileInput.current?.click()}>{t('importLocalePack')}</button>
    </div>
  </dialog>;
}
