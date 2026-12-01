import { useLocale } from '../i18n/react';
import { draftKindLabel, vectorKindLabel } from '../core/schema';
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from 'react';
import { validateForMossLayout } from '../core/moss-compiler';
import { validateForRegionalLayout } from '../core/regional-compiler';
import { clampBBox, clampPoint, draftOrder, effectiveCritiqueStrategy, normalizeBBox, normalizeRotation, openItems, rotatedBBoxBounds, snapValue,
  type AtelierBoardDocument, type BBoxXYXY, type BoardVector, type CompositionGuide, type ReferenceClipBinding } from '../core/schema';
import { badgeMetrics, boxCenter, boxRect, critiqueOpShortLabel, colors, computeDragRotation, fitCanvasBBox, GRID, handleCursors, handleOffsets,
  isVectorTool, moveArrow, moveFreeBBox, moveVector, placeBadge, resizeRotatedBox, rotatePoint, vectorBadgeAnchor, vectorColors,
  type Point, type Tool, type VectorEndpoints } from './geometry';
import { VectorArrow } from './VectorArrow';

export type BoxPart = 'actual' | 'target';
type View = { x: number; y: number; scale: number };
type Edit = { id: string; part: BoxPart; box: BBoxXYXY; rotation?: number };
type VectorEdit = { vector: BoardVector; endpoint?: keyof VectorEndpoints };
type BoxGesture =
  | { type: 'draw'; start: Point }
  | ({ type: 'edit'; start: Point; handle?: number | 'rotate'; lastPoint?: Point } & Edit);
type VectorGesture =
  | { type: 'draw-vector'; start: Point }
  | ({ type: 'edit-vector'; start: Point } & VectorEdit);
type Gesture = BoxGesture | VectorGesture | { type: 'pan'; start: Point; view: View };
type Preview = ({ type: 'box'; rotating?: boolean } & Edit) | ({ type: 'vector'; id: string | null } & VectorEndpoints);

export type StageHandle = { cancelGesture: () => boolean };

interface StageProps {
  ref?: Ref<StageHandle>;
  doc: AtelierBoardDocument;
  tool: Tool;
  selected: string | null;
  snap: boolean;
  showGrid: boolean;
  guide?: CompositionGuide;
  ghostOpacity: number;
  underlayOpacity?: number;
  onSelect: (id: string | null) => void;
  onCreate: (box: BBoxXYXY) => void;
  onEdit: (id: string, part: BoxPart, box: BBoxXYXY, rotation?: number) => void;
  onCreateVector: (from: Point, to: Point) => void;
  onEditVector: (id: string, patch: Partial<BoardVector>) => void;
  onImage: (file: File) => void;
}

function boxTransform(box: BBoxXYXY, rotation?: number): string | undefined {
  if (!rotation) return;
  const [cx, cy] = boxCenter(box);
  return `rotate(${rotation} ${cx} ${cy})`;
}

function CompositionGuides({ guide, width, height, unit }: { guide: CompositionGuide; width: number; height: number; unit: number }) {
  if (guide === 'none') return null;
  const divisions = guide === 'golden' ? [0.382, 0.618] : [1 / 3, 2 / 3];
  return <g pointerEvents="none" aria-hidden="true" stroke="#fff" strokeOpacity=".38" strokeWidth={unit}
    strokeDasharray={`${5 * unit} ${4 * unit}`}>
    {guide === 'diagonal' ? <>
      <line x1={0} y1={0} x2={width} y2={height} />
      <line x1={width} y1={0} x2={0} y2={height} />
    </> : <>
      {divisions.map(ratio => <g key={ratio}>
        <line x1={width * ratio} y1={0} x2={width * ratio} y2={height} />
        <line x1={0} y1={height * ratio} x2={width} y2={height * ratio} />
        {divisions.map(vertical => <circle key={vertical} cx={width * ratio} cy={height * vertical}
          r={2.6 * unit} fill="#fff" fillOpacity=".65" stroke="none" />)}
      </g>)}
    </>}
  </g>;
}

export function Stage({ ref, doc, tool, selected, snap, showGrid, guide = 'none', ghostOpacity, underlayOpacity = 0,
  onSelect, onCreate, onEdit, onCreateVector, onEditVector, onImage }: StageProps) {
  const { locale, t } = useLocale();
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const space = useRef(false);
  const uid = useId();
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [customView, setCustomView] = useState<View | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [activePart, setActivePart] = useState<BoxPart>('actual');
  const [peekingTarget, setPeekingTarget] = useState(false);
  const { width, height } = doc.canvas;
  const padX = Math.min(80, viewport.width * 0.2);
  const padY = Math.min(70, viewport.height * 0.2);
  const scale = Math.max(0.001, Math.min((viewport.width - padX) / width, (viewport.height - padY) / height, 1));
  const view = customView ?? { x: (viewport.width - width * scale) / 2, y: (viewport.height - height * scale) / 2, scale };
  const unit = 1 / view.scale;
  const isDraft = doc.mode === 'draft';
  const targetImage = !isDraft && effectiveCritiqueStrategy(doc.critique) === 'iterative-restore'
    ? doc.critique.targetImageDataUrl : undefined;
  const showTarget = peekingTarget && Boolean(targetImage);
  const image = showTarget ? targetImage : doc.critique.imageDataUrl;

  useEffect(() => { setPeekingTarget(false); }, [targetImage]);

  useLayoutEffect(() => { setCustomView(null); }, [width, height]);
  useLayoutEffect(() => {
    gesture.current = null;
    setPreview(null);
  }, [doc.mode, tool]);

  useImperativeHandle(ref, () => ({
    cancelGesture() {
      if (!gesture.current) return false;
      gesture.current = null;
      setPreview(null);
      return true;
    },
  }), []);

  useEffect(() => {
    const node = svg.current!;
    const observer = new ResizeObserver(([entry]) => {
      setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = svg.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const nextScale = Math.min(Math.max(8, scale), Math.max(Math.min(0.025, scale), view.scale * Math.exp(-event.deltaY * 0.0015)));
      const ratio = nextScale / view.scale;
      const nextView = { x: x - (x - view.x) * ratio, y: y - (y - view.y) * ratio, scale: nextScale };
      const current = gesture.current;
      if (current?.type === 'pan') {
        current.view = nextView;
        current.start = [x, y];
      }
      setCustomView(nextView);
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [view.x, view.y, view.scale, scale]);

  useEffect(() => {
    function updateRotationSnap(event: KeyboardEvent) {
      const current = gesture.current;
      if (event.key !== 'Shift' || current?.type !== 'edit' || current.handle !== 'rotate' || !current.lastPoint) return;
      const { id, part, box, rotation, start, lastPoint } = current;
      setPreview({ type: 'box', id, part, box, rotating: true,
        rotation: computeDragRotation(boxCenter(box), start, lastPoint, rotation ?? 0, event.shiftKey) });
    }
    function keydown(event: KeyboardEvent) {
      updateRotationSnap(event);
      if (event.code !== 'Space' || (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable]'))) return;
      if (event.target instanceof HTMLButtonElement && !svg.current?.matches(':hover')) return;
      event.preventDefault();
      space.current = true;
    }
    function release() { space.current = false; }
    function keyup(event: KeyboardEvent) {
      updateRotationSnap(event);
      if (event.code === 'Space') release();
    }
    function blur() { release(); setPeekingTarget(false); }
    window.addEventListener('keydown', keydown);
    window.addEventListener('keyup', keyup);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('keyup', keyup);
      window.removeEventListener('blur', blur);
    };
  }, []);

  function screen(event: ReactPointerEvent): Point {
    const rect = svg.current!.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function world(event: ReactPointerEvent): Point {
    const [x, y] = screen(event);
    return [(x - view.x) / view.scale, (y - view.y) / view.scale];
  }

  function start(event: ReactPointerEvent, edit?: Edit | VectorEdit, handle?: number | 'rotate', locked = false, fromBadge = false) {
    if (gesture.current || (event.button !== 0 && event.button !== 1)) return;
    event.stopPropagation();
    if (event.button === 1 || space.current) {
      gesture.current = { type: 'pan', start: screen(event), view };
    } else if (showTarget) {
      return;
    } else if (tool === 'select' || fromBadge) {
      if (edit && 'vector' in edit) {
        onSelect(edit.vector.id);
        if (tool !== 'select') return;
        gesture.current = { type: 'edit-vector', ...edit, start: world(event) };
      } else {
        onSelect(edit?.id ?? null);
        if (!edit || locked) return;
        setActivePart(edit.part);
        gesture.current = { type: 'edit', ...edit, start: world(event), handle };
      }
    } else {
      const [x, y] = world(event);
      if (x < 0 || x > width || y < 0 || y > height) return;
      onSelect(null);
      gesture.current = { type: isVectorTool(tool) ? 'draw-vector' : 'draw', start: [x, y] };
    }
    event.preventDefault();
    svg.current!.focus({ preventScroll: true });
    svg.current!.setPointerCapture(event.pointerId);
  }

  function updatedBox(event: ReactPointerEvent, current: BoxGesture): Pick<Edit, 'box' | 'rotation'> {
    const [x, y] = world(event);
    const [sx, sy] = current.start;
    const align = (value: number) => snapValue(value, snap ? GRID : 1);
    if (current.type === 'draw') {
      const [startX, startY] = clampPoint([align(sx), align(sy)], width, height);
      // Keep the starting corner fixed and constrain the midpoint of the draw.
      const endX = Math.max(-startX, Math.min(align(x), 2 * width - startX));
      const endY = Math.max(-startY, Math.min(align(y), 2 * height - startY));
      return { box: normalizeBBox([startX, startY, endX, endY]) };
    }
    const { box, rotation, handle } = current;
    if (handle === 'rotate') {
      return { box, rotation: computeDragRotation(boxCenter(box), current.start, [x, y], rotation ?? 0, event.shiftKey) };
    }
    if (handle === undefined) {
      const dx = x === sx ? 0 : align(box[0] + x - sx) - box[0];
      const dy = y === sy ? 0 : align(box[1] + y - sy) - box[1];
      return { box: moveFreeBBox(box, dx, dy, width, height), rotation };
    }
    return { box: resizeRotatedBox(box, rotation ?? 0, handle, x - sx, y - sy, width, height, snap ? align : undefined), rotation };
  }

  function updatedVector(event: ReactPointerEvent, current: VectorGesture): VectorEndpoints {
    const [x, y] = world(event);
    const [sx, sy] = current.start;
    const align = (value: number) => snapValue(value, snap ? GRID : 1);
    if (current.type === 'draw-vector') {
      return {
        from: clampPoint([align(sx), align(sy)], width, height),
        to: clampPoint([align(x), align(y)], width, height),
      };
    }
    const { vector, endpoint } = current;
    const anchor = endpoint ? vector[endpoint] : vector.from;
    const dx = x === sx ? 0 : align(anchor[0] + x - sx) - anchor[0];
    const dy = y === sy ? 0 : align(anchor[1] + y - sy) - anchor[1];
    if (!endpoint) return moveVector(vector, dx, dy, width, height);
    const next = {
      from: clampPoint(vector.from, width, height),
      to: clampPoint(vector.to, width, height),
    };
    next[endpoint] = clampPoint([anchor[0] + dx, anchor[1] + dy], width, height);
    return next;
  }

  function move(event: ReactPointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (current.type === 'pan') {
      const [x, y] = screen(event);
      setCustomView({ ...current.view, x: current.view.x + x - current.start[0], y: current.view.y + y - current.start[1] });
    } else if (current.type === 'draw-vector' || current.type === 'edit-vector') {
      setPreview({ type: 'vector', id: current.type === 'edit-vector' ? current.vector.id : null, ...updatedVector(event, current) });
    } else {
      if (current.type === 'edit' && current.handle === 'rotate') current.lastPoint = world(event);
      setPreview({ type: 'box', id: current.type === 'edit' ? current.id : '',
        part: current.type === 'edit' ? current.part : 'actual', rotating: current.type === 'edit' && current.handle === 'rotate', ...updatedBox(event, current) });
    }
  }

  function finish(event: ReactPointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    gesture.current = null;
    setPreview(null);
    if (event.type !== 'pointerup' || current.type === 'pan') return;
    const [x, y] = world(event);
    const dragDistance = Math.hypot(x - current.start[0], y - current.start[1]);
    if (current.type === 'draw-vector' || current.type === 'edit-vector') {
      const { from, to } = updatedVector(event, current);
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (current.type === 'draw-vector') {
        if (dragDistance >= 8 && length >= 8) onCreateVector(from, to);
      } else {
        const { vector } = current;
        if (dragDistance > 0 && length > 0
          && (from.some((coordinate, index) => coordinate !== vector.from[index])
            || to.some((coordinate, index) => coordinate !== vector.to[index]))) {
          onEditVector(vector.id, { from, to });
        }
      }
      return;
    }
    if (dragDistance * view.scale < 2) return;
    const next = updatedBox(event, current);
    const box = fitCanvasBBox(next.box, width, height);
    if (current.type === 'draw') {
      if (box) onCreate(box);
    } else if (current.handle === 'rotate') {
      if (next.rotation !== normalizeRotation(current.rotation)) onEdit(current.id, current.part, next.box, next.rotation);
    } else if (box && box.some((coordinate, index) => coordinate !== current.box[index])) {
      onEdit(current.id, current.part, box, next.rotation);
    }
  }

  const displayed = (id: string, part: BoxPart, box: BBoxXYXY, rotation?: number): Edit =>
    preview?.type === 'box' && preview.id === id && preview.part === part ? preview : { id, part, box, rotation };
  const vectors = (doc.vectors ?? []).map(vector =>
    preview?.type === 'vector' && preview.id === vector.id ? { ...vector, from: preview.from, to: preview.to } : vector);
  const selectedVector = vectors.find(vector => vector.id === selected);
  const layers = draftOrder(doc);
  const assetMap = new Map((doc.references ?? []).map(asset => [asset.id, asset]));
  const numbering = new Map(openItems(doc).map((item, index) => [item.id, index + 1]));
  const issues = isDraft && doc.outputIntent === 'regional-area' ? validateForRegionalLayout(doc)
    : isDraft && doc.outputIntent === 'moss-layout-json' ? validateForMossLayout(doc) : [];
  const errors = new Set(issues.filter(issue => issue.level === 'error').map(issue => issue.elementId));

  function frame(edit: Edit, color: string, dashed: boolean, locked = false, fillOpacity = edit.part === 'target' ? 0.08 : 0.12) {
    return <rect {...boxRect(edit.box)} fill={color} fillOpacity={fillOpacity}
      stroke={color} strokeWidth={(selected === edit.id ? 2.5 : 1.6) * unit} strokeDasharray={dashed ? `${6 * unit} ${4 * unit}` : undefined}
      style={{ cursor: tool === 'select' ? locked ? 'default' : 'move' : 'crosshair' }}
      onPointerDown={event => start(event, edit, undefined, locked)} />;
  }

  function referencePatch(box: BBoxXYXY, reference?: ReferenceClipBinding, opacityFactor = 1) {
    if (!reference?.visible) return null;
    const asset = assetMap.get(reference.assetId);
    if (!asset) return null;
    const [x1, y1, x2, y2] = reference.cropBbox;
    return <svg {...boxRect(box)} viewBox={`${x1} ${y1} ${x2 - x1} ${y2 - y1}`}
      preserveAspectRatio="none" overflow="hidden" opacity={reference.opacity * opacityFactor} pointerEvents="none">
      <image href={asset.imageDataUrl} width={asset.naturalWidth} height={asset.naturalHeight} preserveAspectRatio="none" />
    </svg>;
  }

  function grips(edit: Edit, color: string) {
    const { x, y, width: boxWidth, height: boxHeight } = boxRect(edit.box);
    const center = boxCenter(edit.box);
    const cx = center[0];
    const handleY = y - 22 * unit;
    const rotation = normalizeRotation(edit.rotation);
    const rotationSteps = Math.round(rotation / 45);
    const rotating = preview?.type === 'box' && preview.id === edit.id && preview.part === edit.part && preview.rotating;
    const [floatX, floatY] = rotatePoint([cx, handleY], center, rotation);
    const angle = `${rotation > 0 ? '+' : ''}${rotation}\u00b0`;
    return <>
      <g transform={boxTransform(edit.box, rotation)}>
        {handleOffsets.map(([hx, hy], index) => <rect key={index} width={8 * unit} height={8 * unit} rx={unit}
          x={x + boxWidth * hx - 4 * unit} y={y + boxHeight * hy - 4 * unit}
          fill="#f8fafc" stroke={color} strokeWidth={unit}
          style={{ cursor: `${handleCursors[(index + rotationSteps + 8) % handleCursors.length]}-resize` }}
          onPointerDown={event => start(event, edit, index)} />)}
        <line x1={cx} y1={y} x2={cx} y2={handleY} stroke={color} strokeWidth={unit} pointerEvents="none" />
        <circle cx={cx} cy={handleY} r={6 * unit} fill="#f8fafc" stroke={color} strokeWidth={1.5 * unit}
          aria-label={t('rotationHandle')} style={{ cursor: rotating ? 'grabbing' : 'grab' }}
          onPointerDown={event => start(event, edit, 'rotate')} />
      </g>
      {rotating && <g transform={`translate(${floatX + 10 * unit} ${floatY - 10 * unit}) scale(${unit})`} pointerEvents="none">
        <rect width="50" height="20" rx="4" fill="#181921" stroke={color} />
        <text x="25" y="14" textAnchor="middle" fontSize="12" fontWeight="700" fill="#f8fafc">{angle}</text>
      </g>}
    </>;
  }

  const placedBadges: ReturnType<typeof placeBadge>[] = [];
  function badge(edit: Edit | VectorEdit, number: string, label: string, color: string, locked = false) {
    const { numberWidth: badgeWidth, labelWidth, scale } = badgeMetrics(number, label, unit, doc.canvas);
    const anchor = 'vector' in edit ? vectorBadgeAnchor(edit.vector)
      : clampBBox(rotatedBBoxBounds(edit.box, edit.rotation), width, height);
    const badgeRect = placeBadge(anchor, (badgeWidth + labelWidth) * scale, 22 * scale, placedBadges, doc.canvas, 4 * unit);
    return <g transform={`translate(${badgeRect.x} ${badgeRect.y}) scale(${scale})`} fontSize="12" fontWeight="700"
      style={{ cursor: locked ? 'pointer' : 'move' }}
      onPointerDown={event => start(event, edit, undefined, locked, true)}>
      <rect width={badgeWidth + labelWidth} height="22" rx="3" fill="#181921" />
      <rect width={badgeWidth} height="22" rx="3" fill={color} />
      <text x="6" y="15" fill="#171821">{number}</text>
      <svg x={badgeWidth} width={labelWidth} height="22" overflow="hidden"><text x="6" y="15" fill="#f5f5f8">{label}</text></svg>
    </g>;
  }

  const draftFrames = layers.map((layer, index) => {
    const edit = displayed(layer.id, 'actual', layer.bbox, layer.rotation);
    const color = errors.has(layer.id) ? colors.fix : colors[layer.kind];
    return { layer, index, edit, color };
  });
  const visibleDraftFrames = draftFrames.filter(({ layer }) => layer.reference?.visible !== false);
  const hiddenSelection = draftFrames.find(({ layer }) => layer.id === selected && layer.reference?.visible === false);
  const shownItems = doc.critique.items.filter(item => item.status === 'open' || item.id === selected);
  const itemFrames = shownItems.map(item => {
    const actual = displayed(item.id, 'actual', item.actualBbox, item.actualRotation);
    const target: Edit | null = item.op === 'move' && item.targetBbox
      ? displayed(item.id, 'target', item.targetBbox, item.targetRotation) : null;
    return { item, actual, target, color: colors[item.op] };
  });
  const selectedDraft = visibleDraftFrames.find(({ layer }) => layer.id === selected && !layer.locked);
  const selectedItem = itemFrames.find(({ item }) => item.id === selected);

  return <section className="stage" aria-label={t('canvas')} onDragOver={event => { if (!isDraft) event.preventDefault(); }}
    onDrop={event => {
      if (isDraft) return;
      event.preventDefault();
      const file = Array.from(event.dataTransfer.files).find(candidate => candidate.type.startsWith('image/'));
      if (file) onImage(file);
    }}>
    <svg ref={svg} tabIndex={0} className={tool === 'select' ? 'stage-svg' : 'stage-svg cursor-crosshair'}
      aria-label={isDraft ? t('draftCanvas') : t('critiqueCanvas')}
      onPointerDown={event => start(event)} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={finish} onLostPointerCapture={() => { gesture.current = null; setPreview(null); }}>
      <defs>
        <pattern id={uid + 'checker'} width={64} height={64} patternUnits="userSpaceOnUse">
          <rect width="64" height="64" fill="#1a1b23" />
          <path d="M0 0h32v32H0z M32 32h32v32H32z" fill="#20212a" />
        </pattern>
        <pattern id={uid + 'grid'} width={GRID} height={GRID} patternUnits="userSpaceOnUse">
          <path d={`M${GRID} 0H0V${GRID}`} fill="none" stroke="#ffffff" strokeOpacity=".12" strokeWidth={unit * 0.7} />
        </pattern>
        <clipPath id={uid + 'canvas'}>
          <rect width={width} height={height} />
        </clipPath>
        <marker id={uid + 'arrow'} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
          <path d="M0 0L10 5L0 10z" fill={colors.move} />
        </marker>
      </defs>
      <g transform={`translate(${view.x} ${view.y}) scale(${view.scale})`}>
        <rect width={width} height={height} fill={`url(#${uid}checker)`} stroke="#55596d" strokeWidth={unit} />
        {image && (!isDraft || underlayOpacity > 0) &&
          <image href={image} width={width} height={height} preserveAspectRatio="xMidYMid meet"
            opacity={isDraft ? underlayOpacity : 1} pointerEvents="none" />}
        <g clipPath={`url(#${uid}canvas)`}>
          {isDraft
            ? visibleDraftFrames.map(({ layer, edit }) => <g key={layer.id} transform={boxTransform(edit.box, edit.rotation)}>
              {referencePatch(edit.box, layer.reference)}
            </g>)
            : !showTarget && itemFrames.filter(({ item }) => item.op !== 'remove').map(({ item, actual }) => <g key={item.id} transform={boxTransform(actual.box, actual.rotation)}>
              {referencePatch(actual.box, item.reference, item.status === 'resolved' ? 0.45 : 1)}
            </g>)}
        </g>
        {showGrid && !showTarget && <rect width={width} height={height} fill={`url(#${uid}grid)`} pointerEvents="none" />}
        {!showTarget && <CompositionGuides guide={guide} width={width} height={height} unit={unit} />}
        <g opacity={showTarget ? 0.18 : 1} pointerEvents={showTarget ? 'none' : undefined}>
          {isDraft ? <>
            {visibleDraftFrames.map(({ layer, edit, color }) => <g key={layer.id} transform={boxTransform(edit.box, edit.rotation)}>
              {frame(edit, color, errors.has(layer.id), layer.locked, layer.reference ? 0 : undefined)}
              {layer.kind === 'text' && layer.text && <svg {...boxRect(edit.box)} overflow="hidden" pointerEvents="none">
                {layer.text.split('\n').map((line, index) => <text key={index} x={6 * unit} y={(18 + index * 16) * unit} fontSize={14 * unit} fill="white">{line}</text>)}
              </svg>}
            </g>)}
            {hiddenSelection && <rect {...boxRect(hiddenSelection.edit.box)}
              transform={boxTransform(hiddenSelection.edit.box, hiddenSelection.edit.rotation)} opacity={0.3} fill="none"
              stroke={hiddenSelection.color} strokeWidth={1.6 * unit} strokeDasharray={`${6 * unit} ${4 * unit}`} pointerEvents="none" />}
          </> : <>
            {!showTarget && ghostOpacity > 0 && <g opacity={ghostOpacity} pointerEvents="none">
              {layers.map((layer, index) => {
                if (layer.reference?.visible === false) return null;
                const rect = boxRect(layer.bbox);
                return <g key={layer.id}>
                  <rect {...rect} fill={colors[layer.kind]} fillOpacity=".17"
                    transform={boxTransform(layer.bbox, layer.rotation)} stroke={colors[layer.kind]} strokeWidth={2 * unit} strokeDasharray={`${7 * unit} ${4 * unit}`} />
                  <svg {...boxRect(clampBBox(rotatedBBoxBounds(layer.bbox, layer.rotation), width, height))} overflow="hidden">
                    <text x={4 * unit} y={14 * unit} fontSize={12 * unit} fill="#f5f5f8" stroke="#181921"
                      strokeWidth={2 * unit} strokeLinejoin="round" paintOrder="stroke">
                      {`#${index + 1} ${layer.label || draftKindLabel(layer.kind, locale)}`}
                    </text>
                  </svg>
                </g>;
              })}
            </g>}
            {itemFrames.map(({ item, actual, target, color }) => {
              const arrow = target && moveArrow(actual.box, target.box);
              const boxes = target && selected === item.id && activePart === 'actual' ? [target, actual] : [actual, target];
              const hidden = item.op !== 'remove' && selected === item.id && item.reference?.visible === false;
              return <g key={item.id} opacity={item.status === 'resolved' ? 0.45 : 1}>
                {boxes.map(edit => edit && <g key={edit.part} transform={boxTransform(edit.box, edit.rotation)}>
                  {frame(edit, color, edit.part === 'actual' && (item.op === 'move' || hidden), false,
                    item.op !== 'remove' && item.reference?.visible ? 0 : undefined)}
                  {item.op === 'remove' && <path
                    d={`M ${edit.box[0]} ${edit.box[1]} L ${edit.box[2]} ${edit.box[3]} M ${edit.box[2]} ${edit.box[1]} L ${edit.box[0]} ${edit.box[3]}`}
                    fill="none" stroke={color} strokeWidth={unit} strokeDasharray={`${4 * unit} ${3 * unit}`} pointerEvents="none" />}
                </g>)}
                {arrow && <line x1={arrow.start[0]} y1={arrow.start[1]} x2={arrow.end[0]} y2={arrow.end[1]}
                  stroke={color} strokeWidth={2.5 * unit} markerEnd={`url(#${uid}arrow)`} pointerEvents="none" />}
              </g>;
            })}
          </>}
          {vectors.map(vector => <g key={vector.id}>
            <VectorArrow vector={vector} unit={unit} />
            {!showTarget && tool === 'select' && <line
              x1={vector.from[0]} y1={vector.from[1]} x2={vector.to[0]} y2={vector.to[1]}
              stroke="transparent" strokeWidth={16 * unit} strokeLinecap="round" pointerEvents="stroke"
              style={{ cursor: 'move' }} onPointerDown={event => start(event, { vector })} />}
          </g>)}
          {isDraft ? visibleDraftFrames.map(({ layer, index, edit, color }) => {
            const asset = layer.reference && assetMap.get(layer.reference.assetId);
            const label = `${asset ? `[Ref ${asset.code}] ` : ''}${layer.label || draftKindLabel(layer.kind, locale)}${layer.locked ? ' · LOCK' : ''}`;
            return <g key={layer.id}>{badge(edit, `#${index + 1}`, label, color, layer.locked)}</g>;
          }) : itemFrames.map(({ item, actual, color }) => {
            const number = numbering.get(item.id);
            if (number === undefined) return null;
            const assetId = item.reference?.assetId ?? item.referenceAssetId;
            const asset = assetId && assetMap.get(assetId);
            const label = asset ? `[Ref ${asset.code}] ${item.label}` : item.label;
            return <g key={item.id}>{badge(actual, `#${number} ${critiqueOpShortLabel(item.op)}`, label, color)}</g>;
          })}
          {vectors.map((vector, index) => <g key={vector.id}>
            {badge({ vector }, `V${index + 1}`, vectorKindLabel(vector.kind, locale), vectorColors[vector.kind])}
          </g>)}
          {!showTarget && tool === 'select' && <>
            {isDraft && selectedDraft && grips(selectedDraft.edit, selectedDraft.color)}
            {!isDraft && selectedItem && grips(activePart === 'target' ? selectedItem.target ?? selectedItem.actual : selectedItem.actual, selectedItem.color)}
            {selectedVector && (['from', 'to'] as const).map(endpoint => <circle key={endpoint}
              cx={selectedVector[endpoint][0]} cy={selectedVector[endpoint][1]} r={5.5 * unit}
              fill="#f8fafc" stroke={vectorColors[selectedVector.kind]} strokeWidth={1.5 * unit}
              style={{ cursor: 'grab' }} onPointerDown={event => start(event, { vector: selectedVector, endpoint })} />)}
          </>}
        </g>
        {!showTarget && preview?.type === 'box' && preview.id === '' && tool !== 'select' && !isVectorTool(tool) &&
          <rect {...boxRect(preview.box)} fill={colors[tool]} fillOpacity=".2" stroke={colors[tool]}
            strokeWidth={2 * unit} strokeDasharray={`${6 * unit} ${4 * unit}`} pointerEvents="none" />}
        {!showTarget && preview?.type === 'vector' && preview.id === null && isVectorTool(tool) &&
          <VectorArrow vector={{ kind: tool, from: preview.from, to: preview.to }} unit={unit} />}
      </g>
    </svg>
    <div className="stage-controls">
      {targetImage && <button className="peek-button" aria-pressed={showTarget}
        onPointerDown={event => {
          if (event.button !== 0) return;
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          setPeekingTarget(true);
        }}
        onPointerUp={() => setPeekingTarget(false)}
        onPointerLeave={() => setPeekingTarget(false)}
        onPointerCancel={() => setPeekingTarget(false)}
        onKeyDown={event => {
          if (event.key !== ' ' && event.key !== 'Enter') return;
          event.preventDefault();
          event.stopPropagation();
          setPeekingTarget(true);
        }}
        onKeyUp={event => {
          if (event.key === ' ' || event.key === 'Enter') setPeekingTarget(false);
        }}
        onBlur={() => setPeekingTarget(false)}>{t('holdPeek')}</button>}
      {!isDraft && selectedItem?.item.op !== 'remove' && selectedItem?.item.reference?.visible === false && <span role="status">{t('overlayHidden')}</span>}
      {!isDraft && selectedItem?.target && <>
        <button aria-pressed={activePart === 'actual'} onClick={() => setActivePart('actual')}>{t('actualBox')}</button>
        <button aria-pressed={activePart === 'target'} onClick={() => setActivePart('target')}>{t('targetBox')}</button>
      </>}
      <span>{Math.round(view.scale * 100)}%</span>
      <button onClick={() => setCustomView(null)}>{t('resetView')}</button>
    </div>
  </section>;
}

