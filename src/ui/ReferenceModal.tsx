import { MousePointer2, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { badgeMetrics, boxRect, colors, draftKinds, handleCursors, handleOffsets, isVectorTool,
  placeBadge, vectorBadgeAnchor, vectorColors, vectorKinds, type Point } from '../canvas/geometry';
import type { ReferenceSelection, ReferenceSelectionBox } from '../canvas/reference-placement';
import { VectorArrow } from '../canvas/VectorArrow';
import { useLocale } from '../i18n/react';
import { clampPoint, REFERENCE_ROLE_LABELS, referenceRoleLabel, vectorDepthLabel, vectorKindLabel, type BBoxXYXY, type BoardMode, type CritiqueItem, type ReferenceAsset, type ReferenceRole,
  type VectorDepthHint, type VectorKind } from '../core/schema';
import { Field } from './Inspector';
import {
  applyReferenceGesture, canDeleteReferenceSelection, changeReferenceTarget, createReferenceEditor,
  deleteReferenceSelection, referenceEditorSelection, selectWholeImage, setReferenceFlip, setReferenceRole, setReferenceVisibility,
  updateReferenceBox, updateReferenceVector, type EditorBox, type EditorVector, type ReferenceEditing,
  type ReferenceGesture, type ReferenceObject, type ReferenceTool,
} from './reference-selection';


type ObjectHit = { box: EditorBox; handle?: number } | { vector: EditorVector; endpoint?: 'from' | 'to' };
type ActiveGesture = { pointerId: number; gesture: ReferenceGesture };

export function ReferenceModal({ asset, mode, editing, onClose, onConfirm }: {
  asset: ReferenceAsset;
  mode: BoardMode;
  editing?: ReferenceEditing;
  onClose: () => void;
  onConfirm: (selection: ReferenceSelection) => void;
}) {
  const { locale, t } = useLocale();
  const boxTools = {
    draft: { subject: t('subject'), region: t('region'), text: t('text'), foreground: t('accent') } satisfies Record<keyof typeof draftKinds, string>,
    critique: { fix: 'FIX', add: 'ADD', move: 'MOVE', lock: 'KEEP' } satisfies Record<Exclude<CritiqueItem['op'], 'remove'>, string>,
  };
  const vectorTools = {
    light: vectorKindLabel('light', locale), gaze: vectorKindLabel('gaze', locale), direction: vectorKindLabel('direction', locale),
  } satisfies Record<keyof typeof vectorKinds, string>;
  const depthLabels: Record<VectorDepthHint, string> = {
    neutral: vectorDepthLabel('neutral', locale),
    'toward-camera': vectorDepthLabel('toward-camera', locale),
    'away-from-camera': vectorDepthLabel('away-from-camera', locale),
  };
  const modeLabels = { draft: t('draftTarget'), critique: t('critiqueTarget') };
  const titleId = useId();
  const hintId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const active = useRef<ActiveGesture | null>(null);
  const [drag, setDrag] = useState<{ gesture: ReferenceGesture; point: Point }>();
  const [previewWidth, setPreviewWidth] = useState(0);
  const [state, setState] = useState(() => createReferenceEditor(asset, mode, editing));
  const { naturalWidth: width, naturalHeight: height } = asset;
  const unit = width / (previewWidth || 420);
  const bounds = { width, height };
  const boxes = Object.entries(boxTools[state.targetMode]) as [ReferenceSelectionBox['kind'], string][];
  const vectors = Object.entries(vectorTools) as [VectorKind, string][];
  const shown = drag ? applyReferenceGesture(state, drag.gesture, drag.point, width, height) : state;
  const selectedBox = state.selected?.type === 'box' && state.boxes.find(box => box.id === state.selected?.id);
  const selectedVector = state.selected?.type === 'vector' && state.vectors.find(vector => vector.id === state.selected?.id);
  const shownBox = shown.selected?.type === 'box' && shown.boxes.find(box => box.id === shown.selected?.id);
  const shownVector = shown.selected?.type === 'vector' && shown.vectors.find(vector => vector.id === shown.selected?.id);

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    const node = svg.current!;
    const observer = new ResizeObserver(([entry]) => setPreviewWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  function select(selected: ReferenceObject | null) {
    setState(current => ({ ...current, selected }));
  }

  function setTool(tool: ReferenceTool) {
    setState(current => ({ ...current, tool }));
  }

  function sourcePoint(event: PointerEvent<SVGElement>): Point {
    const rect = svg.current!.getBoundingClientRect();
    return [(event.clientX - rect.left) * width / rect.width, (event.clientY - rect.top) * height / rect.height];
  }

  function start(event: PointerEvent<SVGElement>, hit?: ObjectHit, fromBadge = false) {
    if (event.button !== 0 || active.current) return;
    const tool = state.tool;
    const fromHandle = hit && ('box' in hit ? hit.handle !== undefined : hit.endpoint !== undefined);
    if (hit && tool !== 'select' && !fromBadge && !fromHandle) return;
    event.stopPropagation();
    event.preventDefault();
    const node = svg.current!;
    node.focus({ preventScroll: true });

    const point = sourcePoint(event);
    let gesture: ReferenceGesture;
    if (hit) {
      if ('box' in hit) {
        select({ type: 'box', id: hit.box.id });
        gesture = { type: 'edit-box', ...hit, start: point };
      } else {
        select({ type: 'vector', id: hit.vector.id });
        gesture = { type: 'edit-vector', ...hit, start: point };
      }
    } else {
      if (tool === 'select') {
        select(null);
        return;
      }
      const start = clampPoint(point, width, height);
      gesture = isVectorTool(tool) ? { type: 'draw-vector', kind: tool, start } : { type: 'draw-box', kind: tool, start };
    }
    node.setPointerCapture(event.pointerId);
    active.current = { pointerId: event.pointerId, gesture };
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    if (active.current?.pointerId !== event.pointerId) return;
    setDrag({ gesture: active.current.gesture, point: sourcePoint(event) });
  }

  function stop(event: PointerEvent<SVGSVGElement>) {
    const pending = active.current;
    if (!pending || pending.pointerId !== event.pointerId) return;
    active.current = null;
    setDrag(undefined);
    if (event.type !== 'pointerup') return;
    const point = sourcePoint(event);
    const [x, y] = pending.gesture.start;
    if (Math.hypot(point[0] - x, point[1] - y) < 2 * unit) return;
    setState(current => applyReferenceGesture(current, pending.gesture, point, width, height));
  }

  const placedBadges: ReturnType<typeof placeBadge>[] = [];
  function badge(number: string, name: string, anchor: BBoxXYXY, color: string, hit: ObjectHit) {
    const object: ReferenceObject = 'box' in hit ? { type: 'box', id: hit.box.id } : { type: 'vector', id: hit.vector.id };
    const { numberWidth, scale } = badgeMetrics(number, '', unit, bounds);
    const { x, y } = placeBadge(anchor, numberWidth * scale, 22 * scale, placedBadges, bounds, 4 * unit);
    return <g key={object.id} className="reference-object-badge" role="button" tabIndex={0}
      aria-label={name} aria-pressed={shown.selected?.id === object.id}
      transform={`translate(${x} ${y}) scale(${scale})`} onPointerDown={event => start(event, hit, true)}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        select(object);
      }}>
      <rect width={numberWidth} height="22" rx="3" fill={color} stroke="#181921" />
      <text x="6" y="15" fill="#171821" fontWeight="700" fontSize="12">{number}</text>
    </g>;
  }

  const mask = shown.boxes.length === 1 ? shown.boxes[0].cropBbox : undefined;
  const sortedBoxes = shown.boxes.map(box => ({ box, rect: boxRect(box.cropBbox) }))
    .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
  const boxCount = state.boxes.length;

  return <dialog className="reference-dialog" aria-labelledby={titleId} ref={dialog}
    onPaste={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey
        || (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) return;
      if (event.key.toLowerCase() === 'v') {
        event.preventDefault();
        setTool('select');
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && state.selected) {
        event.preventDefault();
        setState(deleteReferenceSelection);
      }
    }}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!boxCount) return;
      onConfirm(referenceEditorSelection(state));
      close();
    }}>
      <div className="reference-dialog-header">
        <h2 id={titleId}>Ref {asset.code} · {asset.name}</h2>
        {editing ? <span className="muted">{t('targetCanvasPrefix')} {modeLabels[state.targetMode]}</span>
          : <div className="mode-tabs reference-targets" role="group" aria-label={t('targetCanvas')}>
            {(['draft', 'critique'] as const).map(targetMode =>
              <button type="button" key={targetMode} aria-pressed={state.targetMode === targetMode}
                onClick={() => setState(current => changeReferenceTarget(current, targetMode))}>
                {t('overlayInto')} {modeLabels[targetMode]}
              </button>)}
          </div>}
      </div>
      <div className="reference-tools" role="toolbar" aria-label={t('cropTools')}>
        <button type="button" className="action-btn" aria-pressed={state.tool === 'select'} aria-keyshortcuts="V" onClick={() => setTool('select')}>
          <MousePointer2 size={14} />{t('select')} <kbd>V</kbd>
        </button>
        <div className="reference-tool-group" role="group" aria-label={t('cropBoxTools')}>
          {boxes.map(([kind, label]) => <button type="button" className="action-btn" key={kind} aria-pressed={state.tool === kind}
            onClick={() => setTool(kind)}>
            <span className="tool-dot" style={{ color: colors[kind] }} />{label}
          </button>)}
        </div>
        <div className="reference-tool-group" role="group" aria-label={t('sourceVectorTools')}>
          {vectors.map(([kind, label]) => <button type="button" className="action-btn" key={kind} aria-pressed={state.tool === kind}
            onClick={() => setTool(kind)}>
            <span className="tool-dot" style={{ color: vectorColors[kind] }} />{label}
          </button>)}
        </div>
        <div className="reference-tool-group" role="group" aria-label={t('cropActions')}>
          <button type="button" className="action-btn" onClick={() => setState(current => selectWholeImage(current, asset))}>{t('selectWhole')}</button>
          <button type="button" className="action-btn" disabled={!canDeleteReferenceSelection(state)} aria-keyshortcuts="Delete Backspace"
            onClick={() => setState(deleteReferenceSelection)}><Trash2 size={14} />{t('deleteSelected')}</button>
        </div>
      </div>
      <div className="reference-workspace">
        <div className="reference-preview-frame">
          <svg ref={svg} tabIndex={0} className="reference-preview" data-select={state.tool === 'select'}
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: `min(100%, ${50 * width / height}dvh)`, aspectRatio: `${width} / ${height}` }}
            aria-label={t('cropCanvas')} onPointerDown={event => start(event)} onPointerMove={move}
            onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}>
            <rect width={width} height={height} fill="transparent" />
            <image href={asset.imageDataUrl} width={width} height={height} pointerEvents="none" />
            {mask && <path d={`M0 0H${width}V${height}H0Z M${mask[0]} ${mask[1]}H${mask[2]}V${mask[3]}H${mask[0]}Z`}
              fillRule="evenodd" fill="#03030a55" pointerEvents="none" />}
            {sortedBoxes.map(({ box, rect }) => <rect {...rect} key={box.id} fill={colors[box.kind]}
              fillOpacity={shownBox && shownBox.id === box.id ? 0.08 : 0}
              className="reference-object-frame" stroke={colors[box.kind]}
              strokeWidth={shownBox && shownBox.id === box.id ? 2.5 : 1.6} vectorEffect="non-scaling-stroke"
              onPointerDown={event => start(event, { box })} />)}
            {shown.vectors.map(vector => <g className="reference-preview-arrow" key={vector.id}>
              <VectorArrow vector={vector} unit={unit} />
              <line className="reference-object-hit" stroke="transparent" strokeWidth="16" vectorEffect="non-scaling-stroke" pointerEvents="stroke"
                x1={vector.from[0]} y1={vector.from[1]} x2={vector.to[0]} y2={vector.to[1]}
                onPointerDown={event => start(event, { vector })} />
            </g>)}
            {shown.boxes.map((box, index) => {
              const label = `#${index + 1}${box.flipX ? ' ⇄' : ''}${box.flipY ? ' ⇅' : ''}`;
              const title = [t('selectCropNumber', index + 1), box.flipX && t('flipX'), box.flipY && t('flipY')].filter(Boolean).join(' · ');
              return badge(label, title, box.cropBbox, colors[box.kind], { box });
            })}
            {shown.vectors.map((vector, index) => badge(`V${index + 1}`, t('selectArrowNumber', index + 1, vectorTools[vector.kind]),
              vectorBadgeAnchor(vector), vectorColors[vector.kind], { vector }))}
            {shownBox && handleOffsets.map(([hx, hy], handle) => {
              const [x, y, right, bottom] = shownBox.cropBbox;
              return <rect key={handle} width={8 * unit} height={8 * unit} rx={unit}
                x={x + (right - x) * hx - 4 * unit} y={y + (bottom - y) * hy - 4 * unit}
                fill="#f8fafc" stroke={colors[shownBox.kind]} strokeWidth={unit}
                style={{ cursor: `${handleCursors[handle]}-resize` }}
                onPointerDown={event => start(event, { box: shownBox, handle })} />;
            })}
            {shownVector && (['from', 'to'] as const).map(endpoint => <circle key={endpoint}
              cx={shownVector[endpoint][0]} cy={shownVector[endpoint][1]} r={5 * unit}
              fill="#f8fafc" stroke={vectorColors[shownVector.kind]} strokeWidth={1.5 * unit}
              style={{ cursor: 'grab' }} onPointerDown={event => start(event, { vector: shownVector, endpoint })} />)}
          </svg>
        </div>

        <section className="reference-selection-properties" aria-label={t('cropProperties')}>
          {selectedBox ? <>
            <h3>{t('cropNumber')}{state.boxes.indexOf(selectedBox) + 1}</h3>
            <Field label={t('type')}><select value={selectedBox.kind} onChange={event => {
              const kind = event.target.value as ReferenceSelectionBox['kind'];
              setState(current => updateReferenceBox(current, selectedBox.id, { kind }));
            }}>
              {boxes.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
            </select></Field>
            <Field label={t('label')}><input value={selectedBox.label} placeholder={asset.name} onChange={event => {
              const label = event.target.value;
              setState(current => updateReferenceBox(current, selectedBox.id, { label }));
            }} /></Field>
            <Field label={t('referenceRole')}><select value={selectedBox.role} onChange={event => {
              const role = event.target.value as ReferenceRole;
              setState(current => setReferenceRole(current, selectedBox.id, role));
            }}>
              {Object.keys(REFERENCE_ROLE_LABELS).map(value => <option key={value} value={value}>{referenceRoleLabel(value as ReferenceRole, locale)}</option>)}
            </select></Field>
            <Field label={t('referenceNotes')}><textarea rows={2} value={selectedBox.caption} placeholder={t('referenceNoteExample')} onChange={event => {
              const caption = event.target.value;
              setState(current => updateReferenceBox(current, selectedBox.id, { caption }));
            }} /></Field>
            {(['flipX', 'flipY'] as const).map(axis => <label key={axis} className="check">
              <input type="checkbox" checked={!!selectedBox[axis]} onChange={event => {
                const enabled = event.target.checked;
                setState(current => setReferenceFlip(current, selectedBox.id, axis, enabled));
              }} />{t(axis)}
            </label>)}
            <label className="check"><input type="checkbox" checked={!selectedBox.visible} onChange={event => {
              const visible = !event.target.checked;
              setState(current => setReferenceVisibility(current, selectedBox.id, visible));
            }} />{t('hideAfterOverlay')}</label>
          </> : selectedVector ? <>
            <h3>{t('arrowNumber')}{state.vectors.indexOf(selectedVector) + 1}</h3>
            <Field label={t('type')}><select value={selectedVector.kind} onChange={event => {
              const kind = event.target.value as VectorKind;
              setState(current => updateReferenceVector(current, selectedVector.id, { kind }));
            }}>
              {vectors.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
            </select></Field>
            <Field label={t('depth')}><select value={selectedVector.depthHint ?? 'neutral'} onChange={event => {
              const depthHint = event.target.value as VectorDepthHint;
              setState(current => updateReferenceVector(current, selectedVector.id, { depthHint }));
            }}>
              {Object.entries(depthLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></Field>
            <button type="button" className="action-btn" onClick={() => setState(deleteReferenceSelection)}>{t('deleteThisArrow')}</button>
          </> : <p className="muted">{t('cropPropertiesHint')}</p>}
          {state.vectors.length > 0 && <label className="check reference-vector-sync">
            <input type="checkbox" checked={state.addCanvasVectors} onChange={event => {
              const addCanvasVectors = event.target.checked;
              setState(current => ({ ...current, addCanvasVectors }));
            }} />{t('createMatchingArrows')}
          </label>}
        </section>
      </div>
      <div className="dialog-actions reference-dialog-actions">
        <button type="button" className="action-btn" onClick={close}>{editing ? t('cancel') : t('keepAssetOnly')}</button>
        {!boxCount && <span id={hintId} className="muted">{t('cropHint')}</span>}
        <button type="submit" className="primary-btn" disabled={!boxCount} aria-describedby={!boxCount ? hintId : undefined}>
          {editing ? t('applyCrop') : t('overlayItems', modeLabels[state.targetMode], boxCount)}
        </button>
      </div>
    </form>
  </dialog>;
}
