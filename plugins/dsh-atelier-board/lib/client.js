window.__ModuleLoader__.load({
  id: 'dsh-atelier-board',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const PANEL = 'atelier-board';
    const LABEL = { zh: 'Atelier Board', en: 'Atelier Board' };

    function BoardIcon({ size = 18 } = {}) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }),
      h('path', { d: 'm6 16 4-4 3 3 2-2 3 3' }),
      h('circle', { cx: 15.5, cy: 9, r: 1.5 }));
    }

    function apply(ctx) {
      const primary = value => {
        const tag = typeof value === 'string' ? value.trim().toLowerCase().replace(/_/g, '-') : '';
        return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(tag) ? tag : 'zh';
      };
      let lang = primary(window.navigator.language);
      const frames = new Set();
      const postLang = (frame) => frame.contentWindow?.postMessage(
        { type: 'atelier-board:locale', lang }, window.location.origin,
      );
      ctx.inject(['locale'], (localeCtx) => {
        const update = ({ active }) => {
          lang = primary(active);
          frames.forEach(postLang);
        };
        update(localeCtx.locale.getSnapshot());
        localeCtx.on('locale/change', update);
      });

      let pendingPromise = Promise.resolve();
      let lastHandledRevision = -1;

      function BoardPanel() {
        const ref = React.useRef(null);
        const [src] = React.useState(() => `/atelier-board/?lang=${lang}`);
        React.useEffect(() => {
          const frame = ref.current;
          if (frame) frames.add(frame);
          function onMessage(event) {
            const frame = ref.current;
            if (!frame || event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
            const message = event.data;
            if (message?.type !== 'atelier-board:submit' || typeof message.prompt !== 'string' || !message.prompt.trim()) return;
            const { revision, prompt } = message;
            if (!Number.isSafeInteger(revision) || revision < 0) return;
            pendingPromise = pendingPromise.then(async () => {
              if (revision <= lastHandledRevision) return;
              await ctx.uiWorkspace.startSession(undefined, { prompt });
              lastHandledRevision = revision;
            }).catch(error => {
              console.error(lang === 'ko' ? 'Atelier Board에서 대화 초안을 열 수 없습니다' : lang === 'zh' ? 'Atelier Board 无法打开对话草稿' : 'Atelier Board could not open the conversation draft', error);
            });
            return pendingPromise;
          }
          window.addEventListener('message', onMessage);
          return () => {
            window.removeEventListener('message', onMessage);
            frames.delete(frame);
          };
        }, []);

        return h('iframe', {
          ref,
          src,
          onLoad: (event) => postLang(event.currentTarget),
          title: LABEL[lang],
          allow: 'clipboard-read; clipboard-write; fullscreen',
          style: { width: '100%', height: '100%', border: 0, display: 'block' },
        });
      }

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({ name: 'sidebar.panellist', id: PANEL, order: 7, label: () => LABEL[lang] }, BoardIcon));
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL }, BoardPanel));
    }

    return { [Symbol.toStringTag]: 'Module', isPlugin: true, inject: ['slots', 'uiWorkspace'], apply };
  },
});
