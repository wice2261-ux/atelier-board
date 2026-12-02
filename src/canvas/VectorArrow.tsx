import type { BoardVector } from '../core/schema';
import { vectorAppearance, type VectorEndpoints } from './geometry';

export function VectorArrow({ vector, unit }: { vector: VectorEndpoints & Pick<BoardVector, 'kind' | 'depthHint' | 'lightTemp' | 'lightQuality' | 'lightColor'>; unit: number }) {
  const style = vectorAppearance(vector, unit);
  const { from, to } = vector;
  const line = { x1: from[0], y1: from[1], x2: style.shaftEnd[0], y2: style.shaftEnd[1] };
  const head = style.head.map(point => point.join(',')).join(' ');
  return <g pointerEvents="none" strokeLinecap="round">
    {style.glowWidth > 0 && <line {...line} stroke={style.color} strokeOpacity={style.glowOpacity} strokeWidth={style.glowWidth} />}
    <line {...line} stroke={style.color} strokeWidth={style.shaftWidth} strokeDasharray={style.dash.join(' ')} />
    {style.railOffsets.map(([x, y], index) => <line key={index} {...line} transform={`translate(${x} ${y})`}
      stroke={style.color} strokeWidth={unit} />)}
    {style.hardAccent && <line {...line} stroke="#fff" strokeWidth={unit} />}
    {style.openHead
      ? <polyline points={head} stroke={style.color} strokeWidth={style.shaftWidth} strokeLinejoin="round" fill="none" />
      : <polygon points={head} fill={style.color} />}
    {style.sourceDotRadius > 0 && <circle cx={from[0]} cy={from[1]} r={style.sourceDotRadius} fill={style.color} />}
    {style.sourceRingRadius > 0 && <circle cx={from[0]} cy={from[1]} r={style.sourceRingRadius}
      fill="none" stroke={style.color} strokeWidth={1.4 * unit} />}
    {style.tipRingRadii.map(radius => <circle key={radius} cx={to[0]} cy={to[1]} r={radius}
      fill="none" stroke={style.color} strokeWidth={1.7 * unit} />)}
  </g>;
}
