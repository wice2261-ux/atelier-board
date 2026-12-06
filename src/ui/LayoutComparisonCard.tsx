import { boxCenter, boxRect, boxTransform, vectorColors } from '../canvas/geometry';
import { normalizeRotation, summarizeLayoutDiff, type BBoxXYXY, type LayoutPreviewBox, type LayoutSnapshotPreview } from '../core/schema';
import { useLocale } from '../i18n/react';

export interface LayoutComparisonCardProps {
  older: LayoutSnapshotPreview;
  current: LayoutSnapshotPreview;
  overlayActive: boolean;
  onToggleOverlay: () => void;
  compact?: boolean;
}

const oldColor = '#f59e0b';
const currentColor = '#38bdf8';
const neutralColor = '#94a3b8';

function boxGeometryChanged(box: BBoxXYXY, before: BBoxXYXY) {
  const [x, y] = boxCenter(box);
  const [a, b] = boxCenter(before);
  const current = boxRect(box);
  const older = boxRect(before);
  return Math.hypot(x - a, y - b) >= 1 || Math.abs(current.width - older.width) >= 1
    || Math.abs(current.height - older.height) >= 1;
}

function changedBox(box: LayoutPreviewBox, other?: LayoutPreviewBox) {
  if (!other) return true;
  return boxGeometryChanged(box.bbox, other.bbox)
    || Math.abs(normalizeRotation((box.rotation ?? 0) - (other.rotation ?? 0))) >= 1
    || (box.targetBbox && other.targetBbox ? boxGeometryChanged(box.targetBbox, other.targetBbox)
      : Boolean(box.targetBbox) !== Boolean(other.targetBbox));
}

function LayoutPane({ title, snapshot, comparison, color, showMovement = false }: {
  title: string;
  snapshot: LayoutSnapshotPreview;
  comparison: LayoutSnapshotPreview;
  color: string;
  showMovement?: boolean;
}) {
  const { width, height } = snapshot.canvas;
  const horizonY = snapshot.horizonY === undefined ? undefined : snapshot.horizonY * height;
  const otherBoxes = new Map(comparison.boxes.map(box => [box.id, box]));
  const connectCenters = showMovement && width === comparison.canvas.width && height === comparison.canvas.height;
  return <figure className="layout-compare-pane">
    <figcaption>{title}</figcaption>
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <rect width={width} height={height} fill="#13151e" stroke="#484957" vectorEffect="non-scaling-stroke" />
      {horizonY !== undefined && <line x1={0} y1={horizonY} x2={width} y2={horizonY}
        stroke={neutralColor} strokeOpacity=".65" strokeWidth=".7" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />}
      {snapshot.vectors?.map(({ kind, from, to }, index) => <line key={index}
        x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke={vectorColors[kind]}
        strokeOpacity=".7" strokeWidth=".8" vectorEffect="non-scaling-stroke" />)}
      {snapshot.boxes.map(box => {
        const changed = changedBox(box, otherBoxes.get(box.id));
        const stroke = changed ? color : neutralColor;
        return <g key={box.id}>
          <rect {...boxRect(box.bbox)} transform={boxTransform(box.bbox, box.rotation)}
            fill={stroke} fillOpacity={changed ? '.19' : '.07'} stroke={stroke}
            strokeWidth={changed ? '1.2' : '.8'} vectorEffect="non-scaling-stroke" />
          {box.targetBbox && <rect {...boxRect(box.targetBbox)} fill="none" stroke={stroke}
            strokeWidth=".8" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />}
        </g>;
      })}
      {connectCenters && snapshot.boxes.map(box => {
        const before = otherBoxes.get(box.id);
        if (!before) return null;
        const [x1, y1] = boxCenter(before.bbox);
        const [x2, y2] = boxCenter(box.bbox);
        if (x1 === x2 && y1 === y2) return null;
        return <line key={box.id} className="layout-compare-movement" x1={x1} y1={y1} x2={x2} y2={y2}
          stroke={oldColor} strokeWidth=".8" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
  </figure>;
}

export function LayoutComparisonCard({ older, current, overlayActive, onToggleOverlay, compact = false }: LayoutComparisonCardProps) {
  const { locale, t } = useLocale();
  const title = (label: string, revision?: number) => revision === undefined ? label : t('layoutComparisonRevision', label, revision);
  const diff = summarizeLayoutDiff(older, current, locale);
  return <div className="layout-compare-card" data-compact={compact}>
    <div className="layout-compare-grid">
      <LayoutPane title={title(t('aiBasedOnLayout'), older.layoutRevision)} snapshot={older} comparison={current} color={oldColor} />
      <LayoutPane title={title(t('currentCanvasLayout'), current.layoutRevision)} snapshot={current} comparison={older}
        color={currentColor} showMovement />
    </div>
    <p className="layout-compare-diff" title={diff}>{diff}</p>
    <button type="button" className="action-btn layout-compare-overlay-btn" aria-pressed={overlayActive} onClick={onToggleOverlay}>
      {t(overlayActive ? 'hideOldOverlay' : 'overlayOldLayout')}
    </button>
  </div>;
}
