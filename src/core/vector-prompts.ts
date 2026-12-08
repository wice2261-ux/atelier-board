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

const DIRECTIONS = {
  en: ['right', 'down-right', 'down', 'down-left', 'left', 'up-left', 'up', 'up-right'],
  zh: ['右', '右下', '下', '左下', '左', '左上', '上', '右上'],
};

const POSITIONS = {
  en: ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'],
  zh: ['左上方', '上方', '右上方', '左侧', '中央', '右侧', '左下方', '下方', '右下方'],
};

function compactDirection(vector: BoardVector, canvas: AtelierBoardDocument['canvas'], locale: BoardLocale) {
  const { from: [x, y], to: [endX, endY] } = vector;
  const axis = (value: number, size: number) => Math.max(0, Math.min(2, Math.floor(value / Math.max(1, size) * 3)));
  const octant = Math.round(Math.atan2(endY - y, endX - x) / (Math.PI / 4));
  return {
    origin: POSITIONS[locale][axis(y, canvas.height) * 3 + axis(x, canvas.width)],
    direction: DIRECTIONS[locale][(octant + 8) % 8],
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
  return parts.filter(Boolean).join(locale === 'en' ? ', ' : '，');
}

export function compileVectorPromptCues(doc: AtelierBoardDocument, locale?: BoardLocale): CompiledVectorPromptCues {
  const resolvedLocale = resolveBoardLocale(locale ?? doc.locale);
  const english = resolvedLocale === 'en';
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
        : english ? 'key light' : '主光';
      const description = english ? [temperature.toLowerCase(), quality.toLowerCase()].filter(Boolean).join(' ') : temperature + quality;
      const path = english ? `from ${origin} toward ${direction}` : `自画面${origin}射向${direction}侧`;
      if (fromEntry && otherTarget) {
        const source = referenceLabel(fromEntry);
        const target = referenceLabel(otherTarget);
        inject([english ? `lit by ${description} from ${source}` : `受来自${source}的${description}照明`, path, lightColor ?? ''], otherTarget);
        inject([english ? `casting ${description} toward ${target}` : `向${target}投射${description}`, path, lightColor ?? ''], fromEntry);
      } else {
        inject([english ? `${description} ${path}` : `${path}的${description}`, lightColor ?? ''], toEntry ?? fromEntry);
      }
    } else if (vector.kind === 'gaze') {
      const orientation = fromEntry?.element.facingYaw !== undefined
        ? english ? ' (distinct from body orientation)' : '（与身体朝向区分）' : '';
      const gaze = english ? `gaze directed ${direction}` : `视线朝${direction}`;
      if (otherTarget) {
        const target = referenceLabel(otherTarget);
        inject([english ? `gaze toward ${target}, directed ${direction}${orientation}`
          : `视线看向${target}，朝${direction}${orientation}`], fromEntry);
      } else if (!fromEntry && toEntry) {
        inject([english ? `gaze target, ${gaze}` : `吸引朝${direction}的视线`], toEntry);
      } else {
        inject([gaze + orientation], fromEntry);
      }
    } else {
      const depth = vector.depthHint === 'toward-camera'
        ? english ? 'toward camera, foreshortened' : '冲向镜头，近大远小'
        : vector.depthHint === 'away-from-camera'
          ? english ? 'receding away from camera' : '远离镜头，向纵深延伸'
          : '';
      const motion = english ? `motion directed ${direction}` : `动势朝${direction}`;
      const target = otherTarget && referenceLabel(otherTarget);
      inject([target ? (english ? `motion toward ${target}, heading ${direction}` : `动势朝${direction}指向${target}`)
        : motion, depth], fromEntry ?? toEntry);
    }
    if (injected) injectedCount++;
  }
  return { global, byElementId, injectedCount };
}
