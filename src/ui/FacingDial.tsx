import { useRef, type PointerEvent } from 'react';
import { Camera } from 'lucide-react';
import { facingIndicatorGeometry } from '../canvas/geometry';
import { facingYawShortLabel, normalizeFacingYaw } from '../core/schema';
import { useLocale } from '../i18n/react';

const presets = [
  [0, 'facingFront'], [-25, 'facingSlightLeft'], [25, 'facingSlightRight'],
  [-45, 'facingQuarterLeft'], [45, 'facingQuarterRight'], [-90, 'facingSideLeft'],
  [90, 'facingSideRight'], [-135, 'facingRearLeft'], [135, 'facingRearRight'], [180, 'facingBack'],
] as const;

const ticks = Array.from({ length: 24 }, (_, index) => {
  const angle = index * Math.PI / 12;
  const radius = index % 6 === 0 ? 30 : 33;
  return { x1: Math.sin(angle) * radius, y1: Math.cos(angle) * radius,
    x2: Math.sin(angle) * 36, y2: Math.cos(angle) * 36 };
});

function signedDegrees(value: number) {
  return (value > 0 && value !== 180 ? '+' : '') + value + '°';
}

export function facingAngleFromOffset(dx: number, dy: number, snap15: boolean): number {
  const angle = Math.atan2(dx, dy) * 180 / Math.PI;
  const snapped = Math.sign(angle) * Math.round(Math.abs(angle) / 15) * 15;
  return normalizeFacingYaw(snap15 ? snapped : angle) ?? 0;
}

export function FacingDial({ label, value, disabled = false, onChange }: {
  label: string;
  value?: number;
  disabled?: boolean;
  onChange: (yaw: number | undefined, sliding?: boolean) => void;
}) {
  const { locale, t } = useLocale();
  const drag = useRef<{ pointerId: number; yaw: number } | null>(null);
  const yaw = normalizeFacingYaw(value);
  const status = yaw === undefined ? t('auto') : facingYawShortLabel(yaw, locale) + ' · ' + signedDegrees(yaw);
  const { shoulders: [[sx, sy], [ex, ey]], tip: [tx, ty] } = facingIndicatorGeometry(yaw ?? 0, 32);
  const arrow = [[tx, ty], [tx * 0.62 + ex * 0.22, ty * 0.62 + ey * 0.22], [tx * 0.62 + sx * 0.22, ty * 0.62 + sy * 0.22]];

  function angleAt(event: PointerEvent<SVGSVGElement>, fallback: number) {
    const rect = event.currentTarget.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    return Math.hypot(dx, dy) < 1 ? fallback : facingAngleFromOffset(dx, dy, event.shiftKey);
  }

  return <div className="facing-dial" role="group" aria-label={label} aria-disabled={disabled}>
    <div className="facing-dial-heading">
      <strong>{label}</strong>
      <span className="facing-dial-status">{status}</span>
      <button type="button" className="action-btn" disabled={disabled || yaw === undefined}
        onClick={() => onChange(undefined)}>{t('clear')}</button>
    </div>
    <svg className="facing-dial-plate" viewBox="-44 -44 88 88" width="88" height="88"
      role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-disabled={disabled}
      aria-valuemin={-180} aria-valuemax={180} aria-valuenow={yaw ?? 0} aria-valuetext={status}
      onKeyDown={event => {
        if (disabled || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
        event.preventDefault();
        const delta = (event.shiftKey ? 15 : 5) * (event.key === 'ArrowLeft' ? -1 : 1);
        onChange(normalizeFacingYaw((yaw ?? 0) + delta));
      }}
      onPointerDown={event => {
        if (disabled || event.button !== 0 || drag.current) return;
        const next = angleAt(event, yaw ?? 0);
        drag.current = { pointerId: event.pointerId, yaw: next };
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        onChange(next, true);
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (disabled || active?.pointerId !== event.pointerId) return;
        const next = angleAt(event, active.yaw);
        if (next === active.yaw) return;
        active.yaw = next;
        onChange(next, true);
      }}
      onPointerUp={event => {
        const active = drag.current;
        if (active?.pointerId !== event.pointerId) return;
        drag.current = null;
        if (!disabled) onChange(angleAt(event, active.yaw), false);
      }}
      onLostPointerCapture={event => {
        if (drag.current?.pointerId !== event.pointerId) return;
        const previous = drag.current.yaw;
        drag.current = null;
        if (!disabled) onChange(previous, false);
      }}>
      <title>{t('facingHelp')}</title>
      <circle r="37" fill="var(--facing-surface, #1b1b25)" stroke="var(--edge)" />
      <g stroke="currentColor" opacity="0.5">{ticks.map((tick, index) => <line key={index} {...tick} />)}</g>
      <g fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
        <line x1={sx} y1={sy} x2={ex} y2={ey} />
        <line x1={0} y1={0} x2={tx} y2={ty} />
      </g>
      <polygon points={arrow.map(point => point.join(',')).join(' ')} fill="currentColor" />
      <circle r="3.5" fill="currentColor" />
      <g transform="translate(-6 29)">
        <title>{t('facingCamera') + ' 0°'}</title>
        <Camera size={12} color="var(--accent)" />
      </g>
    </svg>
    <div className="facing-dial-presets">
      {presets.map(([angle, name]) => <button type="button" key={angle} aria-pressed={yaw === angle}
        disabled={disabled} title={t(name)} aria-label={t(name) + ' ' + signedDegrees(angle)}
        onClick={() => onChange(angle)}>{signedDegrees(angle)}</button>)}
    </div>
  </div>;
}
