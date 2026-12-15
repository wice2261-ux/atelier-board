import { translateCore } from '../i18n/registry';
import {
  draftKindLabel, draftOrder, lightQualityLabel, lightTempLabel, resolveBoardLocale, vectorKindLabel,
  type AtelierBoardDocument, type BoardLocale, type BoardVector, type DraftElement,
} from './schema';

export interface CompiledVectorPromptCues {
  global: string[];
  byElementId: Record<string, string[]>;
  /** 至少新增一条提示的矢量数，跨区域的投射与受光提示只计一次。 */
  injectedCount: number;
}

interface VisibleElement {
  index: number;
  label: string;
  element: DraftElement;
}

const DIRECTIONS = ['cue.directions.0', 'cue.directions.1', 'cue.directions.2', 'cue.directions.3', 'cue.directions.4', 'cue.directions.5', 'cue.directions.6', 'cue.directions.7'] as const;

const POSITIONS = ['cue.positions.0', 'cue.positions.1', 'cue.positions.2', 'cue.positions.3', 'cue.positions.4', 'cue.positions.5', 'cue.positions.6', 'cue.positions.7', 'cue.positions.8'] as const;

function compactDirection(vector: BoardVector, canvas: AtelierBoardDocument['canvas'], locale: BoardLocale) {
  const { from: [x, y], to: [endX, endY] } = vector;
  const axis = (value: number, size: number) => Math.max(0, Math.min(2, Math.floor(value / Math.max(1, size) * 3)));
  const octant = Math.round(Math.atan2(endY - y, endX - x) / (Math.PI / 4));
  return {
    origin: translateCore(locale, POSITIONS[axis(y, canvas.height) * 3 + axis(x, canvas.width)]),
    direction: translateCore(locale, DIRECTIONS[(octant + 8) % 8]),
  };
}

function cleanPromptText(text: string): string {
  return text.trim().replace(/^(?:#+\d*\s+)/, '').replace(/\*\*|__|`+/g, '')
    .replace(/\s+/g, ' ').replace(/[,.;，。；\s]+$/, '').trim();
}

function addDetails(parts: string[], vector: BoardVector, locale: BoardLocale): string {
  const defaults = [vectorKindLabel(vector.kind, 'zh'), vectorKindLabel(vector.kind, 'en')].map(label => label.toLowerCase());
  for (const text of [vector.label, vector.comment]) {
    const detail = cleanPromptText(text);
    const normalized = detail.toLowerCase();
    if (detail && !defaults.includes(normalized) && !parts.some(part => part.toLowerCase() === normalized)) {
      parts.push(detail);
    }
  }
  return parts.filter(Boolean).join(translateCore(locale, 'cue.separator'));
}

export function compileVectorPromptCues(doc: AtelierBoardDocument, locale?: BoardLocale): CompiledVectorPromptCues {
  const resolvedLocale = resolveBoardLocale(locale ?? doc.locale);
  const global: string[] = [];
  const byElementId: Record<string, string[]> = Object.create(null);
  if (!doc.vectors?.length) return { global, byElementId, injectedCount: 0 };

  const visible = new Map<string, VisibleElement>();
  const labelCounts = new Map<string, number>();
  draftOrder(doc).forEach((element, index) => {
    if (element.reference?.visible === false) return;
    const label = cleanPromptText(element.label) || draftKindLabel(element.kind, resolvedLocale);
    visible.set(element.id, { index: index + 1, label, element });
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  });
  const referenceLabel = ({ label, index }: VisibleElement) => (labelCounts.get(label) ?? 0) > 1 ? `${label} ${index}` : label;

  let injectedCount = 0;
  for (const vector of doc.vectors) {
    if (vector.from[0] === vector.to[0] && vector.from[1] === vector.to[1]) continue;
    const fromEntry = vector.fromAnchor && visible.get(vector.fromAnchor.elementId);
    const toEntry = vector.toAnchor && visible.get(vector.toAnchor.elementId);
    const otherTarget = fromEntry && toEntry && fromEntry.element.id !== toEntry.element.id ? toEntry : undefined;
    const { origin, direction } = compactDirection(vector, doc.canvas, resolvedLocale);
    let injected = false;
    function inject(parts: string[], entry?: VisibleElement) {
      const cue = addDetails(parts, vector, resolvedLocale);
      const bucket = entry ? (byElementId[entry.element.id] ??= []) : global;
      if (!bucket.includes(cue)) {
        bucket.push(cue);
        injected = true;
      }
    }

    if (vector.kind === 'light') {
      const { lightTemp, lightQuality, lightColor } = vector;
      const temperature = lightTemp && lightTemp !== 'auto' ? lightTempLabel(lightTemp, resolvedLocale) : '';
      const quality = lightQuality && lightQuality !== 'auto' ? lightQualityLabel(lightQuality, resolvedLocale)
        : translateCore(resolvedLocale, 'cue.key');
      const description = translateCore(resolvedLocale, 'cue.description', temperature.toLowerCase(), quality.toLowerCase()).trim();
      const path = translateCore(resolvedLocale, 'cue.path', origin, direction);
      if (fromEntry && otherTarget) {
        const source = referenceLabel(fromEntry);
        const target = referenceLabel(otherTarget);
        inject([translateCore(resolvedLocale, 'cue.lit', description, source), path, lightColor ?? ''], otherTarget);
        inject([translateCore(resolvedLocale, 'cue.casting', description, target), path, lightColor ?? ''], fromEntry);
      } else {
        inject([translateCore(resolvedLocale, 'cue.light', description, path), lightColor ?? ''], toEntry ?? fromEntry);
      }
    } else if (vector.kind === 'gaze') {
      const orientation = fromEntry?.element.facingYaw !== undefined
        ? translateCore(resolvedLocale, 'cue.orientation') : '';
      const gaze = translateCore(resolvedLocale, 'cue.gaze', direction);
      if (otherTarget) {
        const target = referenceLabel(otherTarget);
        inject([translateCore(resolvedLocale, 'cue.toward', target, direction, orientation)], fromEntry);
      } else if (!fromEntry && toEntry) {
        inject([translateCore(resolvedLocale, 'cue.target', direction)], toEntry);
      } else {
        inject([gaze + orientation], fromEntry);
      }
    } else {
      const depth = vector.depthHint === 'toward-camera'
        ? translateCore(resolvedLocale, 'cue.towardCamera')
        : vector.depthHint === 'away-from-camera'
          ? translateCore(resolvedLocale, 'cue.away')
          : '';
      const motion = translateCore(resolvedLocale, 'cue.motion', direction);
      const target = otherTarget && referenceLabel(otherTarget);
      inject([target ? (translateCore(resolvedLocale, 'cue.heading', target, direction))
        : motion, depth], fromEntry ?? toEntry);
    }
    if (injected) injectedCount++;
  }
  return { global, byElementId, injectedCount };
}
