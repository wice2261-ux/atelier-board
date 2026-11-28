import { createInitialDocument, type AtelierBoardDocument } from '../core/schema';

export function createPosterExample(): AtelierBoardDocument {
  const doc = createInitialDocument();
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
  ctx.font = '700 92px sans-serif';
  ctx.fillText('山间来信', 110, 340);
  ctx.font = '24px monospace';
  ctx.fillText('LETTERS FROM THE RIDGE', 120, 413);
  ctx.fillText('18—26 OCT  /  FIELD NOTES', 120, 854);

  doc.outputIntent = 'moss-layout-json';
  doc.summary = {
    meta: ['poster', '3:2', 'minimalist'],
    caption: 'A minimalist mountain exhibition poster with an amber sun and a deep teal background.',
    visualFocus: '先读到主标题，视线再移向右侧的山与落日。',
    feeling: '安静、辽阔，带一点秋日暖意。',
  };
  doc.draftElements = [
    { id: 'poster-background', kind: 'region', label: '墨绿背景', caption: 'Deep teal gradient background.', bbox: [0, 0, width, height], zIndex: 1, locked: true },
    { id: 'poster-sun', kind: 'subject', label: '落日与山', caption: 'Amber sun above a geometric mountain silhouette.', bbox: [864, 224, 1376, 848], zIndex: 2, locked: false },
    { id: 'poster-title', kind: 'text', label: '主标题', caption: 'Large bold cream Chinese title.', text: '山间来信', bbox: [96, 192, 592, 320], zIndex: 3, locked: false },
    { id: 'poster-date', kind: 'text', label: '展览日期', caption: 'Small monospaced exhibition information.', text: '18—26 OCT  /  FIELD NOTES', bbox: [112, 816, 608, 880], zIndex: 4, locked: false },
  ];
  doc.critique = {
    ...doc.critique,
    imageName: '山间来信 · 示例产出图',
    imageDataUrl: poster.toDataURL('image/png'),
    imageNaturalWidth: width,
    imageNaturalHeight: height,
    globalNote: '对照草案检查主标题的基线与主图重心。',
    items: [
      { id: 'poster-review-title', op: 'move', label: '主标题', comment: '将主标题略微上移，恢复左侧留白比例。', actualBbox: [96, 248, 592, 376], targetBbox: [96, 192, 592, 320], status: 'open' },
      { id: 'poster-review-date', op: 'lock', label: '展览日期', comment: '保留日期的位置与字号。', actualBbox: [112, 816, 608, 880], status: 'open' },
    ],
  };
  return doc;
}

