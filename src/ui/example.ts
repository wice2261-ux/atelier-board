import { translator } from '../i18n';
import { createInitialDocument, type BoardLocale, type AtelierBoardDocument } from '../core/schema';

export function createPosterExample(locale: BoardLocale = 'zh'): AtelierBoardDocument {
  const t = translator(locale);
  const doc = createInitialDocument(undefined, locale);
  const { width, height } = doc.canvas;
  const poster = document.createElement('canvas');
  poster.width = width;
  poster.height = height;
  const ctx = poster.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#132c2e');
  gradient.addColorStop(1, '#091515');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#f5c28445';
  ctx.lineWidth = 2;
  for (let radius = 152; radius < 380; radius += 14) {
    ctx.beginPath();
    ctx.arc(1140, 535, radius, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.fillStyle = '#efae70';
  ctx.beginPath();
  ctx.arc(1140, 535, 230, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = '#194042';
  ctx.beginPath();
  ctx.moveTo(736, 930);
  ctx.lineTo(1140, 482);
  ctx.lineTo(1460, 930);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#f9e6c7';
  ctx.font = locale === 'en' ? '700 72px sans-serif' : '700 92px sans-serif';
  ctx.fillText(t('posterTitle'), 110, 340);
  ctx.font = '24px monospace';
  ctx.fillText('LETTERS FROM THE RIDGE', 120, 413);
  ctx.fillText('18—26 OCT  /  FIELD NOTES', 120, 854);

  doc.outputIntent = 'moss-layout-json';
  doc.summary = {
    meta: ['poster', '3:2', 'minimalist'],
    caption: t('posterSummary'),
    visualFocus: t('posterFocus'),
    feeling: t('posterMood'),
  };
  doc.draftElements = [
    { id: 'poster-background', kind: 'region', label: t('posterBackground'), caption: t('posterBackgroundCaption'), bbox: [0, 0, width, height], zIndex: 1, locked: true },
    { id: 'poster-sun', kind: 'subject', label: t('posterMountains'), caption: t('posterSunCaption'), bbox: [864, 224, 1376, 848], zIndex: 2, locked: false },
    { id: 'poster-title', kind: 'text', label: t('posterHeadline'), caption: t('posterHeadlineCaption'), text: t('posterTitle'), bbox: [96, 192, 592, 320], zIndex: 3, locked: false },
    { id: 'poster-date', kind: 'text', label: t('posterDate'), caption: t('posterDateCaption'), text: '18—26 OCT  /  FIELD NOTES', bbox: [112, 816, 608, 880], zIndex: 4, locked: false },
  ];
  doc.critique = {
    ...doc.critique,
    imageName: t('posterImage'),
    imageDataUrl: poster.toDataURL('image/png'),
    imageNaturalWidth: width,
    imageNaturalHeight: height,
    globalNote: t('posterFeedback'),
    items: [
      { id: 'poster-review-title', op: 'move', label: t('posterHeadline'), comment: t('posterMove'), actualBbox: [96, 248, 592, 376], targetBbox: [96, 192, 592, 320], status: 'open' },
      { id: 'poster-review-date', op: 'lock', label: t('posterDate'), comment: t('posterKeep'), actualBbox: [112, 816, 608, 880], status: 'open' },
    ],
  };
  return doc;
}

