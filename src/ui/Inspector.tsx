import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { critiqueOps, draftKinds, fitEditedBBox, initialTarget } from '../canvas/geometry';
import { parseSourceMossDraft } from '../core/comfy-metadata';
import { sourceParameterLabels } from '../core/semantic-lens';
import { CRITIQUE_STRATEGY_LABELS, REFERENCE_ROLE_SHORT_LABELS, VECTOR_DEPTH_LABELS, VECTOR_KIND_LABELS, effectiveCritiqueStrategy,
  type AtelierBoardDocument, type BoardVector, type CritiqueItem, type CritiqueSourceContext, type CritiqueStrategy,
  type DraftElement, type ReferenceAsset, type ReferenceClipBinding, type ReferenceRole, type VectorDepthHint, type VectorKind } from '../core/schema';

export type UpdateDocument = (change: (doc: AtelierBoardDocument) => AtelierBoardDocument, coalesceKey?: string) => void;

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export function NumberField({ label, value, onChange, min, step = 1 }: {
  label: string; value: number; onChange: (value: number) => void; min?: number; step?: number | 'any';
}) {
  return <label className="field"><span>{label}</span>
    <input key={value} type="number" defaultValue={value} min={min} step={step}
      onBlur={event => {
        const input = event.currentTarget;
        const next = input.valueAsNumber;
        if (input.validity.valid && Number.isFinite(next) && next !== value) onChange(next);
        input.value = String(value);
      }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
  </label>;
}

function ReferenceProperties({ reference, asset, recrop, patch, opacityKey }: {
  reference: ReferenceClipBinding;
  asset: ReferenceAsset;
  recrop: () => void;
  patch: (reference: ReferenceClipBinding, coalesceKey?: string) => void;
  opacityKey: string;
}) {
  return <div className="reference-properties inspector-fields">
    <div className="flex items-center justify-between gap-2">
      <span className="reference-badge" title={asset.name}>Ref {asset.code}</span>
      <button type="button" className="action-btn" onClick={recrop}>重新裁选</button>
    </div>
    <Field label="参考维度"><select value={reference.role} onChange={event =>
      patch({ ...reference, role: event.target.value as ReferenceRole })}>
      {Object.entries(REFERENCE_ROLE_SHORT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></Field>
    <Field label={`贴片透明度 ${Math.round(reference.opacity * 100)}%`}>
      <input type="range" min={0} max={100} value={reference.opacity * 100} onChange={event =>
        patch({ ...reference, opacity: event.target.valueAsNumber / 100 }, opacityKey)} />
    </Field>
    <label className="check">
      <input type="checkbox" checked={reference.visible} onChange={event =>
        patch({ ...reference, visible: event.target.checked })} />
      {reference.visible ? <Eye size={15} /> : <EyeOff size={15} />} 主画布可见
    </label>
  </div>;
}

export function Inspector({ doc, layer, item, vector, update, updateLayer, updateItem, updateVector, restoreSourceDraft, pinRestoreTarget, recropReference, notify }: {
  doc: AtelierBoardDocument;
  layer?: DraftElement;
  item?: CritiqueItem;
  vector?: BoardVector;
  update: UpdateDocument;
  updateLayer: (patch: Partial<DraftElement>, coalesceKey?: string) => void;
  updateItem: (patch: Partial<CritiqueItem>, coalesceKey?: string) => void;
  updateVector: (patch: Partial<BoardVector>, coalesceKey?: string) => void;
  restoreSourceDraft?: () => void;
  pinRestoreTarget: () => void;
  recropReference: (assetId: string) => void;
  notify: (message: string) => void;
}) {
  const draft = doc.mode === 'draft';
  const { critique } = doc;
  const references = doc.references ?? [];
  const reference = layer?.reference ?? item?.reference;
  const referenceAsset = references.find(asset => asset.id === (reference?.assetId ?? item?.referenceAssetId));
  const source = critique.sourceContext;
  const hasPrompt = Boolean(source?.positivePrompt.trim());
  const strategy = effectiveCritiqueStrategy(critique);
  const strategies: CritiqueStrategy[] = hasPrompt ? ['incremental', 'reference-remix', 'iterative-restore'] : ['reference-remix', 'iterative-restore'];
  const sourcePanel = useRef<HTMLDetailsElement>(null);
  const automaticSource = source?.source === 'comfyui-png' || source?.source === 'atelier-ai' ? source : undefined;
  useEffect(() => {
    if (automaticSource && sourcePanel.current) sourcePanel.current.open = true;
  }, [automaticSource]);
  const parameters = source ? sourceParameterLabels(source) : [];
  const supplied = source && (source.positivePrompt.trim() || source.negativePrompt?.trim() || parameters.length);
  const sourceStatus = supplied ? source.source : 'missing';

  function editSourcePrompt(key: 'positivePrompt' | 'negativePrompt', value: string, coalesceKey?: string) {
    update(current => {
      const context: CritiqueSourceContext = {
        positivePrompt: '', ...current.critique.sourceContext, source: 'manual', [key]: value,
      };
      if (key === 'positivePrompt') context.hasMossLayout = parseSourceMossDraft(context, current.canvas) ? true : undefined;
      const { critique } = current;
      const strategy = key === 'positivePrompt' && value.trim() && !critique.sourceContext?.positivePrompt.trim()
        && critique.strategy !== 'iterative-restore' ? undefined : critique.strategy;
      return { ...current, critique: { ...critique, strategy, sourceContext: context } };
    }, coalesceKey);
  }
  function promptField(key: 'positivePrompt' | 'negativePrompt', label: string, rows: number) {
    async function paste() {
      try {
        editSourcePrompt(key, await navigator.clipboard.readText());
      } catch {
        notify('请点击输入框后按 Ctrl+V 粘贴');
      }
    }

    return <div className="field">
      <div className="flex items-center justify-between gap-2">
        <label className="muted" htmlFor={key}>{label}</label>
        <div className="preview-tabs text-xs">
          <button type="button" aria-label={`粘贴${label}`} onClick={paste}>粘贴</button>
          <button type="button" aria-label={`清空${label}`} onClick={() => editSourcePrompt(key, '')}>清空</button>
        </div>
      </div>
      <textarea id={key} rows={rows} value={source?.[key] ?? ''} onChange={event => editSourcePrompt(key, event.target.value, `source:${key}`)} />
    </div>;
  }
  const summaryField = (key: 'visualFocus' | 'feeling' | 'caption', label: string) =>
    <Field label={label}><textarea rows={2} value={doc.summary[key]}
      onChange={event => { const value = event.target.value; update(current => ({ ...current, summary: { ...current.summary, [key]: value } }), `summary:${key}`); }} /></Field>;
  function clearTarget() {
    update(current => ({ ...current, critique: {
      ...current.critique, targetImageName: undefined, targetImageDataUrl: undefined,
    } }));
  }
  return <>
    {!draft && <section className="panel-section inspector-fields" aria-label="改稿策略">
      <h2>改稿策略</h2>
      <div className="preview-tabs flex-wrap" role="group" aria-label="切换改稿策略">
        {strategies.map(value => <button key={value} aria-pressed={strategy === value}
          onClick={() => update(current => ({ ...current, critique: { ...current.critique, strategy: value } }))}>
          {CRITIQUE_STRATEGY_LABELS[value]}
        </button>)}
      </div>
      <p className="muted">
        {strategy === 'reference-remix' ? '保留整体构图和氛围，未锁定的细节可自由改创。'
          : strategy === 'iterative-restore' ? '高保真复原目标图，多轮出图并通过双图对比收敛。'
            : '沿用现有提示词，根据差异清单改稿。'}
      </p>
      {strategy === 'iterative-restore' && <div className="inspector-fields" role="group" aria-label="复原目标图">
        {critique.targetImageDataUrl ? <>
          <div className="flex items-center gap-2">
            <img className="h-12 w-12 rounded object-contain" src={critique.targetImageDataUrl} alt="复原目标图" />
            <span className="break-all">{critique.targetImageName ?? '复原目标图'}</span>
          </div>
          <button className="action-btn" onClick={clearTarget}>清除目标</button>
        </> : <button className="action-btn" disabled={!critique.imageDataUrl} onClick={pinRestoreTarget}>钉住当前图为复原目标</button>}
      </div>}
      {strategy !== 'iterative-restore' && critique.targetImageDataUrl && <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="muted">已保留复原目标图（当前策略不使用）</span>
        <button className="action-btn" onClick={clearTarget}>清除目标</button>
      </div>}
    </section>}
    {!draft && <details className="panel-section" ref={sourcePanel} open>
      <summary>原图提示词与参数（基底上下文） <span className="source-badge" data-source={sourceStatus}>
        {sourceStatus === 'comfyui-png' ? 'ComfyUI PNG' : sourceStatus === 'manual' ? '手动填入' : sourceStatus === 'atelier-ai' ? 'AI 回写' : '未提供'}
      </span></summary>
      <div className="inspector-fields pt-3">
        {parameters.length > 0 && <p className="muted source-parameters">{parameters.join(' ｜ ')}</p>}
        {promptField('positivePrompt', '正向提示词', 4)}
        {promptField('negativePrompt', '反向提示词', 3)}
        {restoreSourceDraft && <button className="action-btn" onClick={restoreSourceDraft}>
          {source?.source === 'comfyui-png' && doc.draftElements.length > 0 ? '从原图 MOSS JSON 还原幽灵蓝图' : '还原为幽灵蓝图'}
        </button>}
      </div>
    </details>}
    <section className="panel-section inspector-fields">
      <h2>属性</h2>
      {vector ? <Fragment key={vector.id}>
        <Field label="类型"><select value={vector.kind} onChange={event => updateVector({ kind: event.target.value as VectorKind })}>
          {Object.entries(VECTOR_KIND_LABELS).map(([value, label]) =>
            <option key={value} value={value}>{value === 'gaze' ? '视线朝向' : label}</option>)}
        </select></Field>
        <Field label="标签"><input value={vector.label} onChange={event => updateVector({ label: event.target.value }, `vector:${vector.id}:label`)} /></Field>
        <Field label="纵深倾向"><select value={vector.depthHint ?? 'neutral'} onChange={event => updateVector({ depthHint: event.target.value as VectorDepthHint })}>
          {Object.entries(VECTOR_DEPTH_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field>
        <Field label="说明"><textarea rows={3} value={vector.comment}
          onChange={event => updateVector({ comment: event.target.value }, `vector:${vector.id}:comment`)} /></Field>
        {(['from', 'to'] as const).map(endpoint => <div className="coords" key={endpoint}>
          {(['X', 'Y'] as const).map((axis, index) => <NumberField key={axis}
            label={`${endpoint === 'from' ? '起点' : '终点'} ${axis}`} value={vector[endpoint][index]} step="any" onChange={value => {
              const point: BoardVector['from'] = [...vector[endpoint]];
              point[index] = value;
              updateVector({ [endpoint]: point });
            }} />)}
        </div>)}
        <button className="action-btn" onClick={() => updateVector({ from: vector.to, to: vector.from })}>交换方向</button>
      </Fragment> : draft && layer ? <Fragment key={layer.id}>
        {reference && referenceAsset && <ReferenceProperties reference={reference} asset={referenceAsset}
          recrop={() => recropReference(referenceAsset.id)}
          patch={(binding, key) => updateLayer({ reference: binding }, key)} opacityKey={`layer:${layer.id}:opacity`} />}
        <Field label="标签"><input value={layer.label} onChange={event => updateLayer({ label: event.target.value }, `layer:${layer.id}:label`)} /></Field>
        <Field label="类型"><select value={layer.kind} onChange={event => updateLayer({ kind: event.target.value as DraftElement['kind'] })}>
          {Object.entries(draftKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field>
        <Field label="外观描述"><textarea rows={2} value={layer.caption} onChange={event => updateLayer({ caption: event.target.value }, `layer:${layer.id}:caption`)} /></Field>
        <Field label="画面文字"><textarea rows={2} value={layer.text ?? ''} onChange={event => updateLayer({ text: event.target.value }, `layer:${layer.id}:text`)} /></Field>
        <label className="check"><input type="checkbox" checked={layer.locked} onChange={event => updateLayer({ locked: event.target.checked })} /> LOCK 锁定画框</label>
        <div className="coords">{['X1', 'Y1', 'X2', 'Y2'].map((label, index) =>
          <NumberField key={label} label={label} value={layer.bbox[index]} step="any" onChange={value => {
            const bbox = [...layer.bbox] as DraftElement['bbox'];
            bbox[index] = value;
            const fitted = fitEditedBBox(bbox, doc.canvas.width, doc.canvas.height);
            if (fitted) updateLayer({ bbox: fitted });
          }} />)}</div>
      </Fragment> : !draft && item ? <Fragment key={item.id}>
        <Field label="操作"><select value={item.op} onChange={event => {
          const op = event.target.value as CritiqueItem['op'];
          updateItem({ op, targetBbox: op === 'move' ? item.targetBbox ?? initialTarget(item.actualBbox) : undefined });
        }}>
          {Object.entries(critiqueOps).map(([value, label]) => <option key={value} value={value}>{value.toUpperCase()} · {label}</option>)}
        </select></Field>
        <Field label="标签"><input value={item.label} onChange={event => updateItem({ label: event.target.value }, `item:${item.id}:label`)} /></Field>
        <Field label="修改意见"><textarea rows={3} value={item.comment} onChange={event => updateItem({ comment: event.target.value }, `item:${item.id}:comment`)} /></Field>
        {references.length > 0 && <Field label="关联参考图">
          <select value={item.reference ? 'clip' : referenceAsset ? `asset:${referenceAsset.id}` : ''} onChange={event => {
            const value = event.target.value;
            updateItem({ reference: undefined, referenceAssetId: value ? value.slice('asset:'.length) : undefined });
          }}>
            <option value="">无</option>
            {item.reference && referenceAsset && <option value="clip" disabled>Ref {referenceAsset.code} · 裁剪贴片</option>}
            {references.map(asset => <option key={asset.id} value={`asset:${asset.id}`}>Ref {asset.code} · {asset.name} · 整图</option>)}
          </select>
        </Field>}
        {referenceAsset && (item.reference ? <ReferenceProperties reference={item.reference} asset={referenceAsset}
          recrop={() => recropReference(referenceAsset.id)}
          patch={(binding, key) => updateItem({ reference: binding }, key)} opacityKey={`item:${item.id}:opacity`} />
          : <button type="button" className="action-btn" onClick={() => recropReference(referenceAsset.id)}>裁选贴片</button>)}
        <Field label="状态"><select value={item.status} onChange={event => updateItem({ status: event.target.value as CritiqueItem['status'] })}>
          <option value="open">未解决</option><option value="resolved">已解决</option>
        </select></Field>
      </Fragment> : <p className="muted">选择画框或矢量箭头以编辑属性。</p>}
    </section>
    <details className="panel-section" open>
      <summary>整图信息</summary>
      <div className="inspector-fields pt-3">{draft ? <>
        <Field label="输出意图"><select value={doc.outputIntent} onChange={event => {
          const outputIntent = event.target.value as AtelierBoardDocument['outputIntent'];
          update(current => ({ ...current, outputIntent }));
        }}>
          <option value="spatial-discussion">纯画面空间讨论</option>
          <option value="moss-layout-json">MOSS JSON 版式</option>
          <option value="regional-area">通用区域 / ComfyUI Area</option>
        </select></Field>
        {summaryField('visualFocus', '视觉重点')}
        {summaryField('feeling', '体验感受')}
        {summaryField('caption', '整图摘要')}
        <Field label="元标签（逗号分隔）"><input value={doc.summary.meta.join(',')} onChange={event => {
          const meta = event.target.value.split(/[,，]/);
          update(current => ({ ...current, summary: { ...current.summary, meta } }), 'summary:meta');
        }} /></Field>
      </> : <Field label="总体反馈"><textarea rows={4} value={doc.critique.globalNote} onChange={event => {
        const globalNote = event.target.value;
        update(current => ({ ...current, critique: { ...current.critique, globalNote } }), 'critique:globalNote');
      }} /></Field>}</div>
    </details>
  </>;
}


export function StudioActions({ offline, canAttach, submitting, onSubmit, children }: {
  offline: boolean;
  canAttach: boolean;
  submitting: boolean;
  onSubmit: (attach: boolean) => void;
  children: ReactNode;
}) {
  return <section className="panel-section exports" aria-label="画室交互">
    <button className="primary-btn" disabled={submitting} onClick={() => onSubmit(false)}>
      {submitting ? '提交中…' : '提交给画室'}
    </button>
    {canAttach && <button className="action-btn" disabled={submitting} onClick={() => onSubmit(true)}>附加到下条消息</button>}
    <details key={String(offline)} open={offline}>
      <summary>手动导出 / 兜底工具</summary>
      <div className="exports pt-2">{children}</div>
    </details>
  </section>;
}
