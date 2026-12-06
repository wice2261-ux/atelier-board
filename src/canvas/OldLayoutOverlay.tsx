import type { AtelierBoardDocument, BBoxXYXY, LayoutSnapshotPreview } from '../core/schema';
import { rotatedBBoxBounds } from '../core/schema';
import { useLocale } from '../i18n/react';
import { annotationBadgeUnit, badgeMetrics, boxCenter, boxRect, boxTransform, placeBadge, type Point } from './geometry';

export function OldLayoutOverlay({ older, canvas, currentBoxes, clipPath, unit }: {
  older: LayoutSnapshotPreview;
  canvas: AtelierBoardDocument['canvas'];
  currentBoxes: ReadonlyMap<string, BBoxXYXY>;
  clipPath: string;
  unit: number;
}) {
  const { t } = useLocale();
  const oldLabel = t('oldLayoutLabel');
  const color = '#f59e0b';
  const scale = Math.min(canvas.width / older.canvas.width, canvas.height / older.canvas.height);
  const offsetX = (canvas.width - older.canvas.width * scale) / 2;
  const offsetY = (canvas.height - older.canvas.height * scale) / 2;
  const mapPoint = (x: number, y: number): Point => [offsetX + x * scale, offsetY + y * scale];
  const horizonY = older.horizonY === undefined ? undefined : offsetY + older.horizonY * older.canvas.height * scale;
  const badgeUnit = annotationBadgeUnit(canvas);
  const dotSize = 2.4 * Math.min(unit, badgeUnit * 2);
  const placedBadges: ReturnType<typeof placeBadge>[] = [];

  return <g className="old-layout-overlay" pointerEvents="none" aria-hidden="true" clipPath={clipPath}>
    {horizonY !== undefined && <line x1={offsetX} x2={canvas.width - offsetX} y1={horizonY} y2={horizonY} stroke={color}
      strokeOpacity=".45" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />}
    {older.boxes.map(({ id, label, bbox, rotation }) => {
      const mappedBox: BBoxXYXY = [...mapPoint(bbox[0], bbox[1]), ...mapPoint(bbox[2], bbox[3])];
      const current = currentBoxes.get(id);
      const oldCenter = boxCenter(mappedBox);
      const newCenter = current && boxCenter(current);
      const moved = newCenter && Math.hypot(newCenter[0] - oldCenter[0], newCenter[1] - oldCenter[1]) > 2;
      const { numberWidth, labelWidth, scale: badgeScale } = badgeMetrics(oldLabel, label, badgeUnit * .85, canvas);
      const badge = placeBadge(rotatedBBoxBounds(mappedBox, rotation), (numberWidth + labelWidth) * badgeScale,
        22 * badgeScale, placedBadges, canvas, 3 * badgeUnit);
      return <g key={id}>
        <rect {...boxRect(mappedBox)} transform={boxTransform(mappedBox, rotation)}
          fill="rgba(245, 158, 11, 0.08)" stroke={color} strokeOpacity=".8" strokeWidth="1.5"
          strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
        {moved && newCenter && <g className="old-layout-movement">
          <line x1={oldCenter[0]} y1={oldCenter[1]} x2={newCenter[0]} y2={newCenter[1]}
            stroke={color} strokeOpacity=".75" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
          <circle cx={oldCenter[0]} cy={oldCenter[1]} r={dotSize} fill="#181921" stroke={color} vectorEffect="non-scaling-stroke" />
          <circle cx={newCenter[0]} cy={newCenter[1]} r={dotSize} fill={color} />
        </g>}
        <g transform={`translate(${badge.x} ${badge.y}) scale(${badgeScale})`} fontSize="12">
          <rect width={numberWidth + labelWidth} height="22" rx="3" fill="#322319" fillOpacity=".92" />
          <text x="6" y="15" fontWeight="700" fill="#fbbf24">{oldLabel}</text>
          {label && <svg x={numberWidth} width={labelWidth} height="22" overflow="hidden">
            <text x="4" y="15" fill="#fde7be">{label}</text>
          </svg>}
        </g>
      </g>;
    })}
  </g>;
}
