import { useRef } from 'react';
import { ArrowDown, ArrowUp, Check, Eye, EyeOff, LockKeyhole, LockKeyholeOpen, MousePointer2, Plus, Trash2, Upload, X } from 'lucide-react';
import { colors, critiqueOps, draftKinds, vectorColors, vectorKinds, type Tool } from '../canvas/geometry';
import { MAX_REFERENCE_ASSETS, REFERENCE_ROLE_SHORT_LABELS, draftOrder, openItems, type AtelierBoardDocument,
  type ReferenceAsset, type ReferenceRole, type VectorKind } from '../core/schema';
import type { UpdateDocument } from './Inspector';

type ReferenceActions = {
  loadingReferences: boolean;
  addReferences: (files: File[]) => void;
  openReference: (id: string) => void;
  removeReference: (id: string) => void;
};

function ReferenceStrip({ references, loadingReferences, addReferences, openReference, removeReference }: ReferenceActions & {
  references: ReferenceAsset[];
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const full = references.length >= MAX_REFERENCE_ASSETS;
  const addLabel = full ? '已达到 6 张参考图上限' : loadingReferences ? '正在载入参考图' : '添加参考图';
  return <section className="panel-section reference-strip" aria-busy={loadingReferences}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = full || loadingReferences ? 'none' : 'copy';
    }}
    onDrop={event => {
      event.preventDefault();
      const files = Array.from(event.dataTransfer.files);
      if (!loadingReferences && files.length) addReferences(files);
    }}>
    <h2>参考素材 ({references.length}/{MAX_REFERENCE_ASSETS})
      <span title={full || loadingReferences ? addLabel : '点击选择或拖放图片'}>
        <button type="button" className="icon-btn" aria-label={addLabel} disabled={full || loadingReferences}
          onClick={() => fileInput.current?.click()}><Plus size={17} /></button>
      </span>
    </h2>
    <input ref={fileInput} type="file" accept="image/*" multiple hidden disabled={full || loadingReferences} onChange={event => {
      addReferences(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
    {references.length > 0 && <div className="reference-thumbnails">
      {references.map(asset => <div className="reference-thumb" key={asset.id}>
        <button type="button" className="reference-thumb-image" title={`Ref ${asset.code} · ${asset.name}`}
          aria-label={`截取 Ref ${asset.code} · ${asset.name}`} onClick={() => openReference(asset.id)}>
          <img src={asset.imageDataUrl} alt="" />
          <span>{asset.code}</span>
        </button>
        <button type="button" className="reference-thumb-remove" title="删除素材及其贴片"
          aria-label={`删除参考图 Ref ${asset.code}`} onClick={() => removeReference(asset.id)}><X size={12} /></button>
      </div>)}
    </div>}
    {loadingReferences && <p className="muted" role="status">正在载入参考图…</p>}
    {!loadingReferences && full && <p className="muted">已达到参考图上限</p>}
  </section>;
}

function ReferenceBadge({ code, role = 'none' }: { code: string; role?: ReferenceRole }) {
  return <span className="reference-badge">
    Ref {code}{role === 'none' ? '' : ` · ${REFERENCE_ROLE_SHORT_LABELS[role]}`}
  </span>;
}

function ReferenceVisibility({ visible, toggle }: { visible: boolean; toggle: () => void }) {
  const label = visible ? '隐藏参考贴片' : '显示参考贴片';
  return <button type="button" className="icon-btn" title={label} aria-label={label} aria-pressed={visible} onClick={toggle}>
    {visible ? <Eye size={15} /> : <EyeOff size={15} />}
  </button>;
}

export function Sidebar({ doc, tool, selected, ghost, opacity, underlay, underlayOpacity,
  setTool, select, setGhost, setOpacity, setUnderlay, setUnderlayOpacity, image, update, ...referenceActions }: ReferenceActions & {
  doc: AtelierBoardDocument;
  tool: Tool;
  selected: string | null;
  ghost: boolean;
  opacity: number;
  underlay: boolean;
  underlayOpacity: number;
  setTool: (tool: Tool) => void;
  select: (id: string) => void;
  setGhost: (value: boolean) => void;
  setOpacity: (value: number) => void;
  setUnderlay: (value: boolean) => void;
  setUnderlayOpacity: (value: number) => void;
  image: (file: File) => void;
  update: UpdateDocument;
}) {
  const draft = doc.mode === 'draft';
  const layers = draftOrder(doc);
  const vectors = doc.vectors ?? [];
  const numbers = new Map(openItems(doc).map((item, index) => [item.id, index + 1]));
  const references = doc.references ?? [];
  const referenceCodes = new Map(references.map(asset => [asset.id, asset.code]));

  function changeRound(delta: number) {
    update(current => {
      const round = Math.max(1, current.critique.round + delta);
      return round === current.critique.round ? current : { ...current, critique: { ...current.critique, round } };
    });
  }

  function reorder(id: string, delta: number) {
    update(current => {
      const ordered = draftOrder(current);
      const index = ordered.findIndex(layer => layer.id === id);
      const next = index + delta;
      if (index < 0 || next < 0 || next >= ordered.length) return current;
      [ordered[index], ordered[next]] = [ordered[next], ordered[index]];
      return { ...current, draftElements: ordered.map((layer, rank) => ({ ...layer, zIndex: rank + 1 })) };
    });
  }

  return <aside className="sidebar" aria-label={draft ? '工具和图层' : '工具和评审列表'}>
    <section className="panel-section">
      <h2>工具</h2>
      <div className="tools-list">
        <button aria-pressed={tool === 'select'} onClick={() => setTool('select')}><MousePointer2 size={15} />选择 <kbd>V</kbd></button>
        {Object.entries(draft ? draftKinds : critiqueOps).map(([key, label], index) => {
          const kind = key as keyof typeof colors;
          return <button key={kind} aria-pressed={tool === kind} onClick={() => setTool(kind)}>
            <span className="tool-dot" style={{ color: colors[kind] }} />{draft ? label : `${key.toUpperCase()} · ${label}`} <kbd>{index + 1}</kbd>
          </button>;
        })}
      </div>
    </section>
    <section className="panel-section">
      <h2>矢量箭头</h2>
      <div className="tools-list vector-tools">
        {Object.entries(vectorKinds).map(([key, label], index) => {
          const kind = key as VectorKind;
          return <button key={kind} aria-pressed={tool === kind} onClick={() => setTool(kind)}>
            <span style={{ color: vectorColors[kind] }}>{label}</span><kbd>{index + 5}</kbd>
          </button>;
        })}
      </div>
    </section>
    {!draft && <section className="panel-section inspector-fields">
      <h2>评审底图</h2>
      <div className="round-controls">
        <span>第 {doc.critique.round} 轮</span>
        <button type="button" aria-label="减少轮次" disabled={doc.critique.round <= 1} onClick={() => changeRound(-1)}>−</button>
        <button type="button" aria-label="增加轮次" onClick={() => changeRound(1)}>+</button>
      </div>
      <label className="upload"><Upload size={16} />
        <span>{doc.critique.imageName || '上传底图'}</span>
        <small>拖入 ComfyUI 原 PNG 提取提示词，或 Ctrl+V 粘贴底图</small>
        <input type="file" className="sr-only" accept="image/*" onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) image(file);
          event.currentTarget.value = '';
        }} />
      </label>
      <label className="check"><input type="checkbox" checked={ghost} onChange={event => setGhost(event.target.checked)} /> 幽灵蓝图</label>
      <label className="field"><span>透明度 {Math.round(opacity * 100)}%</span>
        <input type="range" min={0} max={100} value={opacity * 100} disabled={!ghost} onChange={event => setOpacity(event.target.valueAsNumber / 100)} />
      </label>
    </section>}
    {draft && doc.critique.imageDataUrl && <section className="panel-section inspector-fields">
      <label className="check"><input type="checkbox" checked={underlay} onChange={event => setUnderlay(event.target.checked)} /> 参考底图</label>
      <label className="field"><span>透明度 {Math.round(underlayOpacity * 100)}%</span>
        <input type="range" min={0} max={100} value={underlayOpacity * 100} disabled={!underlay}
          onChange={event => setUnderlayOpacity(event.target.valueAsNumber / 100)} />
      </label>
    </section>}
    <ReferenceStrip references={references} {...referenceActions} />
    <section className="panel-section">
      <h2>{draft ? '图层' : '差异条目'} <span className="muted">{draft ? layers.length : `${numbers.size} 未解决`}</span></h2>
      <div className="layers-list">{draft ? layers.map((layer, index) => {
        const reference = layer.reference;
        const code = reference && referenceCodes.get(reference.assetId);
        return <div className="layer-row" data-selected={selected === layer.id} data-reference={!!reference} key={layer.id}>
          <button className="row-title" onClick={() => select(layer.id)} title={layer.label || draftKinds[layer.kind]}>
            <span className="truncate"><span style={{ color: colors[layer.kind] }}>#{index + 1}</span> {layer.label || draftKinds[layer.kind]}</span>
            {reference && code && <ReferenceBadge code={code} role={reference.role} />}
          </button>
          {reference && <ReferenceVisibility visible={reference.visible}
            toggle={() => update(current => ({ ...current, draftElements: current.draftElements.map(entry => entry.id === layer.id && entry.reference
              ? { ...entry, reference: { ...entry.reference, visible: !entry.reference.visible } } : entry) }))} />}
          <button className="icon-btn" title="上移层级" aria-label="上移层级" disabled={index === layers.length - 1} onClick={() => reorder(layer.id, 1)}><ArrowUp size={13} /></button>
          <button className="icon-btn" title="下移层级" aria-label="下移层级" disabled={index === 0} onClick={() => reorder(layer.id, -1)}><ArrowDown size={13} /></button>
          <button className="icon-btn" title={layer.locked ? '解锁' : '锁定'} aria-label={layer.locked ? '解锁' : '锁定'} onClick={() =>
            update(current => ({ ...current, draftElements: current.draftElements.map(entry => entry.id === layer.id ? { ...entry, locked: !entry.locked } : entry) }))}>
            {layer.locked ? <LockKeyhole size={13} /> : <LockKeyholeOpen size={13} />}
          </button>
          <button className="icon-btn" title="删除图层" aria-label="删除图层" onClick={() => update(current => ({ ...current, draftElements: current.draftElements.filter(entry => entry.id !== layer.id) }))}><Trash2 size={13} /></button>
        </div>;
      }) : doc.critique.items.map(item => {
        const reference = item.reference;
        const assetId = reference?.assetId ?? item.referenceAssetId;
        const code = assetId === undefined ? undefined : referenceCodes.get(assetId);
        return <div className="layer-row" data-selected={selected === item.id} data-reference={!!code} key={item.id}>
          <button className="row-title" onClick={() => select(item.id)} title={item.label || critiqueOps[item.op]}>
            <span className="truncate"><span style={{ color: colors[item.op] }}>
              {numbers.has(item.id) ? `#${numbers.get(item.id)}` : '✓'} {item.op.toUpperCase()}
            </span> {item.label}</span>
            {code && <ReferenceBadge code={code} role={reference?.role} />}
          </button>
          {reference && <ReferenceVisibility visible={reference.visible} toggle={() => update(current => ({
            ...current, critique: { ...current.critique, items: current.critique.items.map(entry => entry.id === item.id && entry.reference
              ? { ...entry, reference: { ...entry.reference, visible: !entry.reference.visible } } : entry) },
          }))} />}
          <button className="icon-btn" title={item.status === 'open' ? '标为已解决' : '重新打开'} aria-label={item.status === 'open' ? '标为已解决' : '重新打开'}
            onClick={() => update(current => ({ ...current, critique: { ...current.critique, items: current.critique.items.map(entry => entry.id === item.id
              ? { ...entry, status: entry.status === 'open' ? 'resolved' : 'open' } : entry) } }))}><Check size={14} /></button>
          <button className="icon-btn" title="删除评审项" aria-label="删除评审项" onClick={() =>
            update(current => ({ ...current, critique: { ...current.critique, items: current.critique.items.filter(entry => entry.id !== item.id) } }))}><Trash2 size={13} /></button>
        </div>;
      })}</div>
      {(draft ? layers.length === 0 : doc.critique.items.length === 0) && <p className="muted">选择工具后，在画布上拖动绘制。</p>}
    </section>
    {vectors.length > 0 && <section className="panel-section">
      <h2>矢量箭头列表 <span className="muted">{vectors.length}</span></h2>
      <div className="layers-list">{vectors.map((vector, index) => {
        const title = vector.label || vectorKinds[vector.kind];
        const number = `V${index + 1}`;
        return <div className="layer-row" data-selected={selected === vector.id} key={vector.id}>
          <button className="row-title" title={title} onClick={() => select(vector.id)}>
            <span style={{ color: vectorColors[vector.kind] }}>{number}</span> {title}
          </button>
          <button className="icon-btn" title="删除矢量箭头" aria-label={`删除矢量箭头 ${number}`} onClick={() =>
            update(current => ({ ...current, vectors: current.vectors?.filter(entry => entry.id !== vector.id) }))}><Trash2 size={13} /></button>
        </div>;
      })}</div>
    </section>}
  </aside>;
}

