import { useLocale } from '../i18n/react';
import { computeVectorAnchor, resolveAnchoredPoint, syncVectorsForMovedBox } from '../core/vector-anchors';
import { appendSketchSample, prepareSketchPoints } from '../core/sketch';
import { MAX_SKETCH_POINTS, MAX_SKETCH_STROKES, facingYawShortLabel, type CameraSpec, type HorizonSpec, type SketchKind, draftKindLabel, vectorKindLabel } from '../core/schema';
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from 'react';
import { validateForMossLayout } from '../core/moss-compiler';
import { validateForRegionalLayout } from '../core/regional-compiler';
import { clampBBox, clampPoint, draftOrder, effectiveCritiqueStrategy, normalizeBBox, normalizeRotation, openItems, rotatedBBoxBounds, snapValue,
  type AtelierBoardDocument, type BBoxXYXY, type BoardVector, type CompositionGuide, type LayoutSnapshotPreview, type ReferenceClipBinding } from '../core/schema';
import { facingIndicatorGeometry, horizonColor, horizonDragUpdate, horizonLabel, horizonLineGeometry,
  isSketchTool, moveSketchPoints, sketchColors, sketchSvgPath, sketchTipHead, type HorizonHandle, annotationBadgeUnit, badgeMetrics, boxCenter, boxRect, boxTransform, critiqueOpShortLabel, colors, draftKinds, computeDragRotation, fitCanvasBBox, GRID, handleCursors, handleOffsets,
  isVectorTool, moveArrow, moveFreeBBox, moveVector, placeBadge, resizeRotatedBox, rotatePoint, vectorBadgeAnchor, vectorColors, vectorKinds,
  type Point, type Tool, type VectorEndpoints } from './geometry';
import { OldLayoutOverlay } from './OldLayoutOverlay';
import { VectorArrow } from './VectorArrow';

export type BoardSelection = { kind: 'layer' | 'item' | 'vector' | 'sketch' | 'suggestion'; id: string };
export type BoxPart = 'actual' | 'target';
type View = { x: number; y: number; scale: number };
type Edit = { id: string; part: BoxPart; box: BBoxXYXY; rotation?: number };
type VectorEdit = { vector: BoardVector; endpoint?: keyof VectorEndpoints };
type BoxGesture =
  | { type: 'draw'; start: Point }
  | ({ type: 'edit'; start: Point; handle?: number | 'rotate'; lastPoint?: Point } & Edit);
type VectorAnchors = Pick<BoardVector, 'fromAnchor' | 'toAnchor'>;
type VectorPlacement = VectorEndpoints & VectorAnchors & { highlights: Edit[] };
type SketchGesture = { type: 'draw-sketch'; kind: SketchKind; start: Point; points: Point[] }
  | { type: 'edit-sketch'; id: string; start: Point; points: Point[] };
type HorizonGesture = { type: 'horizon'; start: Point; handle: HorizonHandle; horizon: HorizonSpec; origin: Point };
type VectorGesture =
  | { type: 'draw-vector'; start: Point; fromAlt: boolean }
  | ({ type: 'edit-vector'; start: Point } & VectorEdit);
type Gesture = SketchGesture | HorizonGesture | BoxGesture | VectorGesture | { type: 'pan'; start: Point; view: View };
type Preview = ({ type: 'box'; rotating?: boolean } & Edit) | ({ type: 'vector'; id: string | null } & VectorPlacement)
  | { type: 'sketch'; id?: string; kind?: SketchKind; points: Point[] }
  | { type: 'horizon'; horizon: HorizonSpec };

export function shouldPanWithSpace({ code, target }: Pick<KeyboardEvent, 'code' | 'target'>): boolean {
  return code === 'Space' && !(target instanceof Element
    && target.closest('button, a, summary, input, textarea, select, [role="button"], [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'));
}

export type StageHandle = { cancelGesture: () => boolean };

interface StageProps {
  ref?: Ref<StageHandle>;
  doc: AtelierBoardDocument;
  tool: Tool;
  selected: BoardSelection | null;
  snap: boolean;
  showGrid: boolean;
  guide?: CompositionGuide;
  ghostOpacity: number;
  underlayOpacity?: number;
  oldLayoutOverlay?: LayoutSnapshotPreview | null;
  onSelect: (selection: BoardSelection | null) => void;
  onCreate: (box: BBoxXYXY) => void;
  onEdit: (id: string, part: BoxPart, box: BBoxXYXY, rotation?: number) => void;
  onCreateVector: (from: Point, to: Point, anchors?: VectorAnchors) => void;
  onEditCamera?: (camera: CameraSpec) => void;
  onSketchRejected?: (message: string) => void;
  onCreateSketch?: (kind: SketchKind, points: Point[]) => void;
  onEditSketch?: (id: string, points: Point[]) => void;
  onEditVector: (id: string, patch: Partial<BoardVector>) => void;
  onImage: (file: File) => void;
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

export function Stage({ ref, doc, tool, selected, snap, showGrid, guide = 'none', ghostOpacity, underlayOpacity = 0, oldLayoutOverlay,
  onSelect, onCreate, onEdit, onCreateVector, onEditVector, onImage, onEditCamera, onSketchRejected, onCreateSketch, onEditSketch }: StageProps) {
  const { locale, t } = useLocale();
  const svg = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const activePointer = useRef<number | null>(null);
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

  const cancelGesture = useCallback(() => {
    if (!gesture.current) return false;
    const pointer = activePointer.current;
    gesture.current = null;
    activePointer.current = null;
    if (pointer !== null && svg.current?.hasPointerCapture(pointer)) svg.current.releasePointerCapture(pointer);
    setPreview(null);
    return true;
  }, []);

  useLayoutEffect(() => { setCustomView(null); }, [width, height]);
  useLayoutEffect(() => { cancelGesture(); }, [cancelGesture, doc.mode, tool, width, height]);
  useImperativeHandle(ref, () => ({ cancelGesture }), [cancelGesture]);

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
      if (event.target instanceof Element && event.target.closest('dialog[open]')) return;
      updateRotationSnap(event);
      if (!shouldPanWithSpace(event)) return;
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

  function start(event: ReactPointerEvent, edit?: Edit | VectorEdit, handle?: number | 'rotate', locked = false, fromBadge = false, overlay?: SketchGesture | HorizonGesture) {
    if (gesture.current || (event.button !== 0 && event.button !== 1)) return;
    event.stopPropagation();
    if (event.button === 1 || space.current) {
      gesture.current = { type: 'pan', start: screen(event), view };
    } else if (showTarget) {
      return;
    } else if (overlay) {
      if (overlay.type === 'edit-sketch') onSelect({ kind: 'sketch', id: overlay.id });
      gesture.current = overlay;
    } else if (tool === 'select' || fromBadge) {
      if (edit && 'vector' in edit) {
        onSelect({ kind: 'vector', id: edit.vector.id });
        if (tool !== 'select') return;
        gesture.current = { type: 'edit-vector', ...edit, start: world(event) };
      } else {
        onSelect(edit ? { kind: isDraft ? 'layer' : 'item', id: edit.id } : null);
        if (!edit || locked) return;
        setActivePart(edit.part);
        gesture.current = { type: 'edit', ...edit, start: world(event), handle };
      }
    } else {
      const [x, y] = world(event);
      if (x < 0 || x > width || y < 0 || y > height) return;
      if (isSketchTool(tool) && (doc.sketches?.length ?? 0) >= MAX_SKETCH_STROKES) {
        onSketchRejected?.(t('sketchLimit', MAX_SKETCH_STROKES));
        return;
      }
      onSelect(null);
      const start: Point = [x, y];
      gesture.current = isSketchTool(tool) ? { type: 'draw-sketch', kind: tool, start, points: [start] }
        : isVectorTool(tool) ? { type: 'draw-vector', start, fromAlt: event.altKey } : { type: 'draw', start };
    }
    event.preventDefault();
    svg.current!.focus({ preventScroll: true });
    svg.current!.setPointerCapture(event.pointerId);
    activePointer.current = event.pointerId;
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

  function updatedVector(event: ReactPointerEvent, current: VectorGesture): VectorPlacement {
    const point = world(event);
    const [x, y] = point;
    const [sx, sy] = current.start;
    const align = (value: number) => snapValue(value, snap ? GRID : 1);
    const highlights: Edit[] = [];
    function place(raw: Point, aligned: Point, alt: boolean) {
      if (!alt) {
        for (const frame of anchorFrames) {
          const anchor = computeVectorAnchor(raw, frame.box, frame.rotation, frame.id);
          if (!anchor) continue;
          highlights.push(frame);
          return { point: clampPoint(resolveAnchoredPoint(frame.box, frame.rotation, anchor), width, height), anchor };
        }
      }
      return { point: clampPoint(aligned, width, height), anchor: undefined };
    }
    if (current.type === 'draw-vector') {
      const from = place(current.start, [align(sx), align(sy)], current.fromAlt);
      const to = place(point, [align(x), align(y)], event.altKey);
      return { from: from.point, to: to.point, fromAnchor: from.anchor, toAnchor: to.anchor, highlights };
    }
    const { vector, endpoint } = current;
    const base = endpoint ? vector[endpoint] : vector.from;
    const dx = x === sx ? 0 : align(base[0] + x - sx) - base[0];
    const dy = y === sy ? 0 : align(base[1] + y - sy) - base[1];
    if (!endpoint) return { ...moveVector(vector, dx, dy, width, height), highlights };
    const next = place(point, [base[0] + dx, base[1] + dy], event.altKey);
    return { from: vector.from, to: vector.to, [endpoint]: next.point, [`${endpoint}Anchor`]: next.anchor, highlights };
  }

  function updatedHorizon(event: ReactPointerEvent, current: HorizonGesture) {
    const [x, y] = world(event);
    const point: Point = [current.origin[0] + x - current.start[0], current.origin[1] + y - current.start[1]];
    return horizonDragUpdate(current.horizon, current.handle, point, width, height, event.shiftKey);
  }

  function move(event: ReactPointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (!current || activePointer.current !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (current.type === 'pan') {
      const [x, y] = screen(event);
      setCustomView({ ...current.view, x: current.view.x + x - current.start[0], y: current.view.y + y - current.start[1] });
    } else if (current.type === 'horizon') {
      setPreview({ type: 'horizon', horizon: updatedHorizon(event, current) });
    } else if (current.type === 'draw-sketch') {
      if (!appendSketchSample(current.points, clampPoint(world(event), width, height), 3 / view.scale)) return;
      setPreview({ type: 'sketch', kind: current.kind, points: [...current.points] });
    } else if (current.type === 'edit-sketch') {
      const [x, y] = world(event);
      setPreview({ type: 'sketch', id: current.id,
        points: moveSketchPoints(current.points, x - current.start[0], y - current.start[1], width, height) });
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
    if (!current || activePointer.current !== event.pointerId || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    activePointer.current = null;
    gesture.current = null;
    setPreview(null);
    if (event.type !== 'pointerup' || current.type === 'pan') return;
    const [x, y] = world(event);
    const dragDistance = Math.hypot(x - current.start[0], y - current.start[1]);
    if (current.type === 'horizon') {
      if (dragDistance) onEditCamera?.({ ...doc.camera, horizon: updatedHorizon(event, current) });
      return;
    }
    if (current.type === 'draw-sketch') {
      appendSketchSample(current.points, clampPoint([x, y], width, height), 0);
      const points = prepareSketchPoints(current.points, doc.canvas);
      if (points.length >= 2 && points.length <= MAX_SKETCH_POINTS) onCreateSketch?.(current.kind, points);
      else onSketchRejected?.(t('invalidSketch'));
      return;
    }
    if (current.type === 'edit-sketch') {
      if (dragDistance) onEditSketch?.(current.id, moveSketchPoints(current.points, x - current.start[0], y - current.start[1], width, height));
      return;
    }
    if (current.type === 'draw-vector' || current.type === 'edit-vector') {
      const { from, to, fromAnchor, toAnchor } = updatedVector(event, current);
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (current.type === 'draw-vector') {
        if (dragDistance >= 8 && length >= 8) onCreateVector(from, to, { fromAnchor, toAnchor });
      } else {
        const { vector } = current;
        if (length > 0 && (dragDistance > 0 || (event.altKey && current.endpoint))) {
          const anchors = current.endpoint === 'from' ? { fromAnchor } : current.endpoint === 'to' ? { toAnchor }
            : { fromAnchor: undefined, toAnchor: undefined };
          onEditVector(vector.id, { from, to, ...anchors });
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
  const boxPreview = preview?.type === 'box' && preview.id && preview.part === 'actual' ? preview : undefined;
  const baseVectors = boxPreview
    ? syncVectorsForMovedBox(doc.vectors, boxPreview.id, boxPreview.box, boxPreview.rotation, doc.canvas) : doc.vectors;
  const vectors = (baseVectors ?? []).map(vector =>
    preview?.type === 'vector' && preview.id === vector.id ? { ...vector, from: preview.from, to: preview.to } : vector);
  const selectedVector = vectors.find(vector => selected?.kind === 'vector' && vector.id === selected.id);
  const layers = draftOrder(doc);
  const anchorFrames: Edit[] = isDraft
    ? layers.filter(layer => layer.reference?.visible !== false).reverse()
      .map(layer => displayed(layer.id, 'actual', layer.bbox, layer.rotation))
    : openItems(doc).reverse().filter(item => item.op !== 'remove')
      .map(item => displayed(item.id, 'actual', item.actualBbox, item.actualRotation));
  const assetMap = new Map((doc.references ?? []).map(asset => [asset.id, asset]));
  const numbering = new Map(openItems(doc).map((item, index) => [item.id, index + 1]));
  const issues = isDraft && doc.outputIntent === 'regional-area' ? validateForRegionalLayout(doc)
    : isDraft && doc.outputIntent === 'moss-layout-json' ? validateForMossLayout(doc) : [];
  const errors = new Set(issues.filter(issue => issue.level === 'error').map(issue => issue.elementId));

  function frame(edit: Edit, color: string, dashed: boolean, locked = false, fillOpacity = edit.part === 'target' ? 0.08 : 0.12) {
    return <rect {...boxRect(edit.box)} fill={color} fillOpacity={fillOpacity}
      stroke={color} strokeWidth={(selected?.kind === (isDraft ? 'layer' : 'item') && selected.id === edit.id ? 2.5 : 1.6) * unit} strokeDasharray={dashed ? `${6 * unit} ${4 * unit}` : undefined}
      style={{ cursor: tool === 'select' ? locked ? 'default' : 'move' : 'crosshair' }}
      onPointerDown={event => start(event, edit, undefined, locked)} />;
  }

  function referencePatch(box: BBoxXYXY, reference?: ReferenceClipBinding, opacityFactor = 1) {
    if (!reference?.visible) return null;
    const asset = assetMap.get(reference.assetId);
    if (!asset) return null;
    const [x1, y1, x2, y2] = reference.cropBbox;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    return <svg {...boxRect(box)} viewBox={`${x1} ${y1} ${x2 - x1} ${y2 - y1}`}
      preserveAspectRatio="none" overflow="hidden" opacity={reference.opacity * opacityFactor} pointerEvents="none">
      <image href={asset.imageDataUrl} width={asset.naturalWidth} height={asset.naturalHeight} preserveAspectRatio="none"
        transform={reference.flipX || reference.flipY
          ? `translate(${cx} ${cy}) scale(${reference.flipX ? -1 : 1} ${reference.flipY ? -1 : 1}) translate(${-cx} ${-cy})`
          : undefined} />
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

  const badgeUnit = annotationBadgeUnit(doc.canvas);
  const placedBadges: ReturnType<typeof placeBadge>[] = [];
  function badge(edit: Edit | VectorEdit, number: string, label: string, color: string, locked = false) {
    const { numberWidth: badgeWidth, labelWidth, scale } = badgeMetrics(number, label, badgeUnit, doc.canvas);
    const anchor = 'vector' in edit ? vectorBadgeAnchor(edit.vector)
      : clampBBox(rotatedBBoxBounds(edit.box, edit.rotation), width, height);
    const badgeRect = placeBadge(anchor, (badgeWidth + labelWidth) * scale, 22 * scale, placedBadges, doc.canvas, 4 * badgeUnit);
    return <g transform={`translate(${badgeRect.x} ${badgeRect.y}) scale(${scale})`} fontSize="12" fontWeight="700"
      pointerEvents={isSketchTool(tool) || isVectorTool(tool) ? 'none' : undefined}
      style={{ cursor: locked ? 'pointer' : 'move' }}
      onPointerDown={event => start(event, edit, undefined, locked, true)}>
      <rect width={badgeWidth + labelWidth} height="22" rx="3" fill="#181921" />
      <rect width={badgeWidth} height="22" rx="3" fill={color} />
      <text x="6" y="15" fill="#171821">{number}</text>
      <svg x={badgeWidth} width={labelWidth} height="22" overflow="hidden"><text x="6" y="15" fill="#f5f5f8">{label}</text></svg>
    </g>;
  }

  const horizon = preview?.type === 'horizon' ? preview.horizon : doc.camera?.horizon;
  const horizonGeometry = horizon?.enabled ? horizonLineGeometry(horizon, width, height) : undefined;
  const segment = (a: Point, b: Point) => ({ x1: a[0], y1: a[1], x2: b[0], y2: b[1] });

  function sketchStroke(kind: SketchKind, points: Point[], id?: string, color: string = sketchColors[kind]) {
    const head = kind === 'flow' ? sketchTipHead(points, unit) : undefined;
    const path = sketchSvgPath(points);
    return <>
      <path d={path} fill="none" stroke={color} strokeWidth={(selected?.kind === 'sketch' && selected.id === id ? 4 : 2.5) * unit}
        strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
      {head && <polygon points={head.map(point => point.join(',')).join(' ')} fill={color} pointerEvents="none" />}
      {id && tool === 'select' && !showTarget && <path d={path} fill="none" stroke="transparent" strokeWidth={16 * unit}
        strokeLinecap="round" pointerEvents="stroke" style={{ cursor: 'move' }}
        onPointerDown={event => startSketch(event, id, points)} />}
    </>;
  }

  function startSketch(event: ReactPointerEvent, id: string, points: Point[]) {
    start(event, undefined, undefined, false, false, { type: 'edit-sketch', id, points, start: world(event) });
  }

  function frameMarks(box: BBoxXYXY, focused: boolean, yaw?: number) {
    const rect = boxRect(box);
    const scale = Math.min(unit, rect.width / 58, rect.height / 40);
    const { shoulders, tip } = facingIndicatorGeometry(yaw ?? 0, 8);
    return <g pointerEvents="none" fill="#f8fafc" stroke="#181921" paintOrder="stroke">
      {focused && <text x={rect.x + rect.width - 4 * scale} y={rect.y + 15 * scale}
        textAnchor="end" fontSize={15 * scale}>◎</text>}
      {yaw !== undefined && <g transform={`translate(${rect.x + 12 * scale} ${rect.y + rect.height - 12 * scale}) scale(${scale})`}>
        <circle r="8" fill="#181921" stroke="#f8fafc" />
        <line {...segment(...shoulders)} stroke="#f8fafc" />
        <line {...segment([0, 0], tip)} stroke={horizonColor} strokeWidth="2" />
        <text x="11" y="4" fontSize="11">{facingYawShortLabel(yaw, locale)}</text>
      </g>}
    </g>;
  }

  const draftFrames = layers.map((layer, index) => {
    const edit = displayed(layer.id, 'actual', layer.bbox, layer.rotation);
    const color = errors.has(layer.id) ? colors.fix : colors[layer.kind];
    return { layer, index, edit, color };
  });
  const visibleDraftFrames = draftFrames.filter(({ layer }) => layer.reference?.visible !== false);
  const hiddenSelection = draftFrames.find(({ layer }) => selected?.kind === 'layer' && layer.id === selected.id && layer.reference?.visible === false);
  const shownItems = doc.critique.items.filter(item => item.status === 'open' || selected?.kind === 'item' && item.id === selected.id);
  const itemFrames = shownItems.map(item => {
    const actual = displayed(item.id, 'actual', item.actualBbox, item.actualRotation);
    const target: Edit | null = item.op === 'move' && item.targetBbox
      ? displayed(item.id, 'target', item.targetBbox, item.targetRotation) : null;
    return { item, actual, target, color: colors[item.op] };
  });
  const selectedDraft = visibleDraftFrames.find(({ layer }) => selected?.kind === 'layer' && layer.id === selected.id && !layer.locked);
  const selectedItem = itemFrames.find(({ item }) => selected?.kind === 'item' && item.id === selected.id);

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
      onPointerCancel={finish} onLostPointerCapture={event => { if (activePointer.current === event.pointerId) cancelGesture(); }}>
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
        {!showTarget && horizon && horizonGeometry && <g clipPath={`url(#${uid}canvas)`} pointerEvents="none" stroke={horizonColor}>
          {horizonGeometry.rays.map(([a, b], index) => <line key={index} {...segment(a, b)} strokeOpacity=".16" strokeWidth={unit} />)}
          <line {...segment(horizonGeometry.start, horizonGeometry.end)} strokeDasharray={`${8 * unit} ${5 * unit}`}
            strokeOpacity=".8" strokeWidth={unit} />
          <text x={6 * unit} y={Math.max(14 * unit, Math.min(height - 4 * unit, horizonGeometry.start[1] - 5 * unit))}
            fill={horizonColor} stroke="#181921" paintOrder="stroke" fontSize={12 * unit}>{horizonLabel(horizon, t('horizon'))}</text>
        </g>}
        <g opacity={showTarget ? 0.18 : 1} pointerEvents={showTarget ? 'none' : undefined}>
          {isDraft ? <>
            {visibleDraftFrames.map(({ layer, edit, color }) => <g key={layer.id} transform={boxTransform(edit.box, edit.rotation)}>
              {frame(edit, color, errors.has(layer.id), layer.locked, layer.reference ? 0 : undefined)}
              {frameMarks(edit.box, doc.camera?.focusElementId === layer.id, layer.facingYaw)}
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
                      {`#${index + 1} ${layer.label || (locale === 'en' ? draftKindLabel(layer.kind, locale) : draftKinds[layer.kind])}`}
                    </text>
                  </svg>
                </g>;
              })}
            </g>}
            {!isDraft && !showTarget && doc.critique.suggestions?.map(suggestion => {
              const { id, op, actualBbox, targetBbox, severity } = suggestion;
              const active = selected?.kind === 'suggestion' && selected.id === id;
              const color = severity === 'high' ? '#fda4af' : severity === 'medium' ? '#fcd34d' : '#99c6ce';
              const target = op === 'move' ? targetBbox : undefined;
              const arrow = target && moveArrow(actualBbox, target);
              return <g key={id} pointerEvents={tool === 'select' ? 'auto' : 'none'}
                style={{ cursor: 'pointer' }} onPointerDown={event => {
                  if (gesture.current || space.current || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  event.stopPropagation();
                  onSelect({ kind: 'suggestion', id });
                }}>
                {[actualBbox, target].map((box, index) => box && <rect key={index} {...boxRect(box)}
                  transform={boxTransform(box, index === 0 ? suggestion.actualRotation ?? 0 : suggestion.targetRotation ?? 0)}
                  fill={color} fillOpacity={active ? 0.2 : 0.08} stroke={color}
                  strokeWidth={(active ? 3 : 1.6) * unit} strokeDasharray={`${6 * unit} ${4 * unit}`} />)}
                {arrow && <line x1={arrow.start[0]} y1={arrow.start[1]} x2={arrow.end[0]} y2={arrow.end[1]}
                  stroke={color} strokeWidth={2 * unit} strokeDasharray={`${6 * unit} ${4 * unit}`}
                  markerEnd={`url(#${uid}arrow)`} pointerEvents="none" />}
                <text x={actualBbox[0] + 4 * unit} y={actualBbox[1] + 14 * unit} fontSize={12 * unit}
                  fill={color} stroke="#181921" strokeWidth={3 * unit} paintOrder="stroke">{t('aiSuggestionOp', critiqueOpShortLabel(op))}</text>
              </g>;
            })}
            {itemFrames.map(({ item, actual, target, color }) => {
              const arrow = target && moveArrow(actual.box, target.box);
              const boxes = target && selected?.kind === 'item' && selected.id === item.id && activePart === 'actual' ? [target, actual] : [actual, target];
              const hidden = item.op !== 'remove' && selected?.kind === 'item' && selected.id === item.id && item.reference?.visible === false;
              return <g key={item.id} opacity={item.status === 'resolved' ? 0.45 : 1}>
                {boxes.map(edit => edit && <g key={edit.part} transform={boxTransform(edit.box, edit.rotation)}>
                  {frame(edit, color, edit.part === 'actual' && (item.op === 'move' || hidden), false,
                    item.op !== 'remove' && item.reference?.visible ? 0 : undefined)}
                  {edit.part === (target ? 'target' : 'actual') && frameMarks(edit.box, false, item.targetFacingYaw)}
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
          {!showTarget && (doc.sketches ?? []).map(sketch => <g key={sketch.id}>
            {sketchStroke(sketch.kind, preview?.type === 'sketch' && preview.id === sketch.id ? preview.points : sketch.points, sketch.id, sketch.color)}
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
            {badge({ vector }, `V${index + 1}`, locale === 'en' ? vectorKindLabel(vector.kind, locale) : vectorKinds[vector.kind], vectorColors[vector.kind])}
          </g>)}
          {!showTarget && (doc.sketches ?? []).map((sketch, index) => {
            const points = preview?.type === 'sketch' && preview.id === sketch.id ? preview.points : sketch.points;
            if (!points.length) return null;
            const [x, y] = points[0];
            const label = `S${index + 1}`;
            const { numberWidth, scale } = badgeMetrics(label, '', badgeUnit, doc.canvas);
            const rect = placeBadge([x, y, x, y], numberWidth * scale, 22 * scale, placedBadges, doc.canvas, 4 * badgeUnit);
            return <g key={sketch.id} pointerEvents={tool === 'select' ? undefined : 'none'}
              style={{ cursor: 'move' }} onPointerDown={event => startSketch(event, sketch.id, points)}>
              <rect {...rect} rx={3 * scale} fill={sketch.color ?? sketchColors[sketch.kind]} />
              <text x={rect.x + 6 * scale} y={rect.y + 15 * scale} fontSize={12 * scale} fontWeight="700" fill="#171821">{label}</text>
            </g>;
          })}
          {!showTarget && tool === 'select' && <>
            {isDraft && selectedDraft && grips(selectedDraft.edit, selectedDraft.color)}
            {!isDraft && selectedItem && grips(activePart === 'target' ? selectedItem.target ?? selectedItem.actual : selectedItem.actual, selectedItem.color)}
            {selectedVector && (['from', 'to'] as const).map(endpoint => <circle key={endpoint}
              cx={selectedVector[endpoint][0]} cy={selectedVector[endpoint][1]} r={5.5 * unit}
              fill="#f8fafc" stroke={vectorColors[selectedVector.kind]} strokeWidth={1.5 * unit}
              style={{ cursor: 'grab' }} onPointerDown={event => start(event, { vector: selectedVector, endpoint })} />)}
          </>}
        </g>
        {!showTarget && preview?.type === 'box' && preview.id === '' && tool !== 'select' && !isVectorTool(tool) && !isSketchTool(tool) &&
          <rect {...boxRect(preview.box)} fill={colors[tool]} fillOpacity=".2" stroke={colors[tool]}
            strokeWidth={2 * unit} strokeDasharray={`${6 * unit} ${4 * unit}`} pointerEvents="none" />}
        {!showTarget && preview?.type === 'sketch' && preview.kind && sketchStroke(preview.kind, preview.points)}
        {!showTarget && preview?.type === 'vector' && preview.highlights.map(({ id, part, box, rotation }, index) =>
          <rect key={`${id}-${part}-${index}`} {...boxRect(box)} transform={boxTransform(box, rotation)}
            fill={horizonColor} fillOpacity=".12" stroke={horizonColor} strokeOpacity=".8" strokeWidth={3 * unit} pointerEvents="none" />)}
        {!showTarget && horizon && horizonGeometry && (['left', 'right', 'center', 'vp'] as const).map(handle => {
          const point = handle === 'left' ? horizonGeometry.start : handle === 'right' ? horizonGeometry.end : horizonGeometry[handle];
          if (!point) return null;
          const [cx, cy] = horizonGeometry.center;
          const overlapping = handle === 'center' && horizonGeometry.vp && Math.abs(horizonGeometry.vp[0] - cx) < 14 * unit;
          const y = handle === 'left' || handle === 'right' ? Math.max(0, Math.min(height, point[1])) : point[1];
          const x = y === point[1] ? point[0] : cx + (point[0] - cx) * (y - cy) / (point[1] - cy);
          const origin: Point = [x, y];
          const handleY = overlapping ? y + (y + 16 * unit <= height ? 16 : -16) * unit : y;
          const enabled = tool === 'select' && Boolean(onEditCamera);
          return <circle key={handle} cx={x} cy={handleY} r={(handle === 'vp' ? 7 : 5) * unit}
            fill={handle === 'vp' ? '#181921' : horizonColor} stroke={horizonColor} strokeWidth={1.5 * unit}
            aria-label={t(handle === 'left' ? 'horizonLeftHandle' : handle === 'right' ? 'horizonRightHandle'
              : handle === 'center' ? 'horizonCenterHandle' : 'horizonVpHandle')}
            pointerEvents={enabled ? 'auto' : 'none'} style={{ cursor: enabled ? 'grab' : undefined }}
            onPointerDown={event => start(event, undefined, undefined, false, false,
              { type: 'horizon', start: world(event), handle, horizon, origin })} />;
        })}
        {!showTarget && preview?.type === 'vector' && preview.id === null && isVectorTool(tool) &&
          <VectorArrow vector={{ kind: tool, from: preview.from, to: preview.to }} unit={unit} />}
        {oldLayoutOverlay && <OldLayoutOverlay older={oldLayoutOverlay} canvas={doc.canvas} unit={unit}
          clipPath={`url(#${uid}canvas)`} currentBoxes={new Map(isDraft
            ? draftFrames.map(({ layer, edit }) => [layer.id, edit.box])
            : doc.critique.items.map(item => [item.id, displayed(item.id, 'actual', item.actualBbox, item.actualRotation).box]))} />}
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

