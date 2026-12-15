import { createContext, useContext, useState, useRef, useEffect, useMemo } from 'react';
import { Background, BaseEdge, getBezierPath, type EdgeProps, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider,
  useReactFlow, useViewport, type Node, type NodeProps, type Connection } from '@xyflow/react';
import { Bot, GitFork, Hand, Zap, Play, Expand, Shrink, X, Trash2, Undo2, Redo2, Copy, Plus, Download, Upload } from 'lucide-react';
import '@xyflow/react/dist/style.css';
import { connect, initialFlow, parseFlow, paths, retarget, type Flow, type FlowNode } from './workflowModel';
import { OutputPanel } from './OutputPanel';
import { OutputWheel } from './OutputWheel';
import { WorkflowInspector } from './WorkflowInspector';
import './WorkflowEditor.css';

const icons = { agent: Bot, gate: Hand, branch: GitFork, action: Play, trigger: Zap };
const kinds = Object.keys(icons) as FlowNode['kind'][];
type Output = { id: string; port: 0 | 1; edgeId?: string };
type Mode = 'edit' | 'connect' | 'insert' | 'disconnect';
const OpenOutput = createContext<(out: Output, x: number, y: number) => void>(() => {});

function Step({ data }: NodeProps<Node<FlowNode>>) {
  const Icon = icons[data.kind];
  const open = useContext(OpenOutput);
  const start = useRef<{x: number; y: number} | null>(null);
  function show(el: HTMLElement, index: number) {
    const box = el.getBoundingClientRect();
    open({ id: data.id, port: index === 1 ? 1 : 0 }, box.left + box.width / 2, box.top + box.height / 2);
  }
  return <div className={'wf-step wf-' + data.kind}>
    <Handle type="target" position={Position.Left} />
    <span><Icon size={15}/>{data.kind === 'gate' ? 'Owner approval' : data.kind}</span>
    <strong title={data.title}>{data.title || 'Untitled'}</strong>
    <div className="wf-outcomes">{paths(data).map((text, i) =>
      <button key={i} className="nodrag nopan" title={text} aria-label={data.title + ' output ' + (i + 1) + ': ' + text}
        aria-haspopup="menu" onKeyDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); show(e.currentTarget, i); }}>{text}</button>)}</div>
    {paths(data).map((text, i) => <Handle key={i} type="source" id={String(i)}
      position={Position.Right} title={text + ' · Click for actions or drag to connect'}
      onPointerDown={e => { start.current = { x: e.clientX, y: e.clientY }; }}
      onClick={e => {
        e.stopPropagation();
        const origin = start.current;
        if (!origin || Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < 6) show(e.currentTarget, i);
      }} style={{ top: i ? '77%' : '27%' }}/>)}
  </div>;
}
const nodeTypes = { step: Step };
// Keep feedback paths outside the source and destination cards. Normal forward
// connections use React Flow's cubic spline, including while dragging.
function Route(props: EdgeProps) {
  const { sourceX: x, sourceY: y, targetX: tx, targetY: ty, markerEnd, style } = props;
  let [path, labelX, labelY] = getBezierPath(props);
  if (tx <= x) {
    const sameRow = Math.abs(ty - y) < 70;
    const lane = sameRow ? ty + 67 : (ty + y) / 2 + (ty > y ? 12 : 9);
    const a = Math.sign(lane - y), b = Math.sign(ty - lane);
    path = `M${x},${y} q30,0 30,${20*a} V${lane-15*a} q0,${15*a} -15,${15*a}
      H${tx-15} q-15,0 -15,${15*b} V${ty-20*b} q0,${20*b} 30,${20*b}`;
    labelX = (x + tx) / 2 + (sameRow ? 40 : 0);
    labelY = lane;
  }
  return <BaseEdge path={path} markerEnd={markerEnd} style={style} interactionWidth={24}
    label={Math.abs(tx-x) > 125 || props.selected ? props.label : undefined} labelX={labelX} labelY={labelY}
    labelStyle={props.labelStyle} labelBgStyle={props.labelBgStyle}/>;
}
const edgeTypes = { route: Route };
function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2, '0')).join('');
}
function Zoom() {
  const { zoom } = useViewport();
  const api = useReactFlow();
  return <div className="wf-zoom">
    <button className="btn" title="Zoom out" onClick={() => api.zoomOut()}>−</button>
    <button className="btn" title="Reset zoom" onClick={() => api.zoomTo(1)}>{Math.round(zoom * 100)}%</button>
    <button className="btn" title="Zoom in" onClick={() => api.zoomIn()}>+</button>
    <button className="btn" title="Fit view" onClick={() => api.fitView({ padding: .21 })}>Fit</button>
  </div>;
}
function load(key: string) {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
    return { flow: raw === null ? initialFlow() : parseFlow(raw), raw, error: false };
  } catch { return { flow: initialFlow(), raw, error: true }; }
}

function Canvas({ storageKey }: { storageKey: string }) {
  const [start] = useState(() => load(storageKey));
  const [flow, setFlow] = useState(start.flow);
  const [selection, select] = useState('');
  const current = flow.nodes.find(n => n.id === selection);
  const [wheel, setWheel] = useState<(Output & { x: number; y: number }) | null>(null);
  const [output, setOutput] = useState<(Output & { mode: Mode }) | null>(null);
  const source = flow.nodes.find(n => n.id === wheel?.id);
  const [wide, widen] = useState(false);
  const [width, resize] = useState(355);
  const [full, fullscreen] = useState(false);
  const [menu, showMenu] = useState(false);
  const [notice, notify] = useState('');
  const [saved, status] = useState(start.error ? 'Cannot load draft · export changes' : 'Local draft');
  const raw = useRef(start.raw);
  const recovering = useRef(start.error);
  const canvas = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const api = useReactFlow();
  const [past, setPast] = useState<Flow[]>([]);
  const [future, setFuture] = useState<Flow[]>([]);
  const group = useRef('');
  const drag = useRef<Flow | null>(null);
  const [pending, setPending] = useState<Flow | null>(null);
  const view = pending ?? flow;

  function commit(next: Flow, key = '') {
    if (!key || key !== group.current) setPast([...past.slice(-59), flow]);
    group.current = key;
    setFuture([]);
    save(next);
    notify('');
  }

  function history(back: boolean) {
    setWheel(null);
    const next = (back ? past : future).at(-1);
    if (!next) return;
    setPast(back ? past.slice(0, -1) : [...past, flow]);
    setFuture(back ? [...future, flow] : future.slice(0, -1));
    group.current = '';
    save(next);
    notify('');
  }

  function save(next: Flow) {
    setFlow(next);
    if (recovering.current) return;
    try {
      if (localStorage.getItem(storageKey) !== raw.current) {
        status('Changed in another tab · export before reloading');
        return;
      }
      const text = JSON.stringify(next);
      localStorage.setItem(storageKey, text);
      raw.current = text;
      status('Saved locally');
    } catch { status('Save failed · export your draft'); }
  }

  useEffect(() => {
    const sync = () => fullscreen(document.fullscreenElement === editor.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  async function toggleFull() {
    if (document.fullscreenElement === editor.current) await document.exitFullscreen();
    else if (full) fullscreen(false);
    else {
      try { await editor.current!.requestFullscreen(); }
      catch { fullscreen(true); }
    }
  }

  function remove() {
    if (!selection || output) return;
    commit({ nodes: flow.nodes.filter(n => n.id !== selection),
      edges: flow.edges.filter(e => current ? e.from !== selection && e.to !== selection : e.id !== selection) });
    focus();
  }
  function focus(id = '') {
    setOutput(null); setWheel(null);
    select(id); showMenu(false); widen(false); group.current = ''; notify('');
  }
  function openWheel(out: Output, x: number, y: number) {
    const box = canvas.current!.getBoundingClientRect();
    focus(out.edgeId);
    setWheel({ ...out, x: x - box.left, y: y - box.top });
  }
  function action(mode: Mode) {
    if (!wheel) return;
    const { id, port, edgeId } = wheel;
    focus(id);
    setOutput({ id, port, edgeId, mode });
  }
  function add(kind: FlowNode['kind'], copy?: FlowNode, origin?: Output) {
    const box = canvas.current!.getBoundingClientRect();
    let { x, y } = api.screenToFlowPosition({ x: box.left + box.width * .32, y: box.top + box.height / 2 });
    x = Math.round(x - 95); y = Math.round(y - 50);
    if (origin && current) { x = current.x + 260; y = current.y + origin.port * 132; }
    while (flow.nodes.some(n => Math.abs(n.x - x) < 210 && Math.abs(n.y - y) < 120)) y += 132;
    const node: FlowNode = { id: newId(), kind, x, y,
      title: copy ? (copy.title.slice(0, 75) + ' copy') : 'New ' + kind,
      config: copy ? { ...copy.config } : {} };
    const next = { ...flow, nodes: [...flow.nodes, node] };
    commit(origin ? connect(next, { id: newId(), from: origin.id, port: origin.port, to: node.id }) : next);
    focus(node.id);
    requestAnimationFrame(() => api.setCenter(x + 95, y + 50, { zoom: api.getZoom() }));
  }
  function link(c: Connection) {
    try {
      commit(connect(flow, { id: newId(), from: c.source, to: c.target, port: c.sourceHandle === '1' ? 1 : 0 }));
    } catch { notify('Choose another target. Duplicate and self links are disabled.'); }
  }
  function download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(flow, null, 2)], { type: 'application/json' }));
    a.download = 'home-hq-workflow.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function restore(file: File) {
    try {
      if (file.size > 16000000) throw Error();
      const next = parseFlow(await file.text());
      if (recovering.current && !window.confirm('Replace the unreadable local draft with this import?')) return;
      recovering.current = false;
      commit(next); focus();
      requestAnimationFrame(() => api.fitView({ padding: .21 }));
    } catch { notify('Invalid workflow or file over 16 MB. Draft unchanged.'); }
  }

  const nodes = useMemo(() => view.nodes.map(n => ({
    id: n.id, type: 'step', data: n, position: { x: n.x, y: n.y }, selected: n.id === selection,
    width: 190, height: 100, ariaLabel: n.title,
  })), [view.nodes, selection]);
  const edges = view.edges.map(e => {
    const n = view.nodes.find(n => n.id === e.from)!;
    const color = selection === e.id ? 'var(--text)' : e.port ? 'var(--warn)' : 'var(--accent)';
    return { id: e.id, source: e.from, target: e.to, sourceHandle: String(e.port),
      selected: selection === e.id, type: 'route', interactionWidth: 24,
      label: e.port || ['gate','branch'].includes(n.kind) || n.config.routing === 'Decision' || n.config.primaryLabel
        ? paths(n)[e.port].slice(0, 24) : '',
      labelStyle: { fill: color, fontSize: 12 }, labelBgStyle: { fill: 'var(--bg)' },
      style: { stroke: color, strokeWidth: selection === e.id ? 4 : 2, strokeDasharray: e.port ? '6 4' : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, color } };
  });

  return <section ref={editor} className={'wf' + (full ? ' wf-full' : '')}
    onKeyDown={e => {
      if (wheel) {
        if (e.key === 'Escape') setWheel(null);
        if (e.key === 'Delete' && wheel.edgeId) remove();
        return;
      }
      if (e.key === 'Escape') {
        if (menu) showMenu(false); else if (wide) widen(false); else if (current) focus(); else if (full) void toggleFull();
      }
      if ((e.target as HTMLElement).closest('input,textarea,select')) return;
      if (e.key === 'Delete') remove();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); history(!e.shiftKey); }
    }}>
    <div className="wf-bar">
      <strong>Workflows</strong><small role="status">{notice || saved}</small>
      <button className="btn btn-accent" onClick={() => showMenu(!menu)} aria-expanded={menu}><Plus size={16}/>Step</button>
      <button className="btn" title="Undo" disabled={!past.length} onClick={() => history(true)}><Undo2 size={16}/></button>
      <button className="btn" title="Redo" disabled={!future.length} onClick={() => history(false)}><Redo2 size={16}/></button>
      <button className="btn" title="Delete selected" disabled={!!output || (!current && !edges.some(e => e.selected)) || (!!wheel && !wheel.edgeId)} onClick={remove}><Trash2 size={16}/></button>
      <button className="btn" title="Import JSON" onClick={() => upload.current?.click()}><Upload size={16}/></button>
      <input hidden ref={upload} type="file" accept=".json" onChange={e => {
        const f = e.target.files?.[0]; e.target.value = ''; if (f) void restore(f);
      }}/>
      <button className="btn" title="Export JSON" onClick={download}><Download size={16}/></button>
      <button className="btn" title={full ? 'Exit fullscreen' : 'Fullscreen'} onClick={toggleFull}>{full ? <Shrink size={16}/> : <Expand size={16}/>}</button>
    </div>
    {menu && <div className="wf-bar">{kinds.map(k => {
      const Icon = icons[k];
      return <button className="btn" key={k} onClick={() => add(k)}><Icon size={15}/>{k}</button>;
    })}</div>}
    <div className="wf-body">
      <div className="wf-canvas" ref={canvas}>
        <OpenOutput.Provider value={openWheel}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{ padding: .21 }}
          minZoom={.12} maxZoom={2.5} deleteKeyCode={null} multiSelectionKeyCode={null}
          onNodeClick={(_, n) => focus(n.id)} onPaneClick={() => focus()}
          onEdgeClick={(event, e) => openWheel({ id: e.source, port: e.sourceHandle === '1' ? 1 : 0,
            edgeId: e.id }, event.clientX, event.clientY)}
          onConnect={link} onNodeDragStart={() => { drag.current = flow; }}
          onNodesChange={changes => {
            const moves = changes.filter(c => c.type === 'position');
            if (!moves.length) return;
            const next = { ...view, nodes: view.nodes.map(n => {
              const move = moves.find(m => m.id === n.id);
              return move?.position ? { ...n, x: move.position.x, y: move.position.y } : n;
            }) };
            if (drag.current) setPending(next); else commit(next);
          }}
          onNodeDragStop={(_, n) => {
            drag.current = null; setPending(null);
            commit({ ...flow, nodes: flow.nodes.map(item => item.id === n.id ? { ...item, ...n.position } : item) });
          }}>
          <Background gap={20} color="var(--border-strong)" size={1.5}/>
          <Zoom/>
        </ReactFlow>
        </OpenOutput.Provider>
      </div>
      {current && <aside className={'wf-panel' + (wide ? ' wf-wide' : '')} style={{ width: wide ? '100%' : width }}>
        {!wide && <div className="wf-resize" onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              const box = editor.current!.getBoundingClientRect();
              resize(Math.max(290, Math.min(box.width - 130, box.right - e.clientX)));
            }
          }}/>}
        <div className="wf-bar"><strong>{output ? 'Output settings' : 'Step settings'}</strong>
          {output ? <button className="btn" onClick={() => focus(current.id)}>Step</button>
            : <button className="btn" title="Duplicate step" onClick={() => add(current.kind, current)}><Copy size={15}/></button>}
          <button className="btn" title={wide ? 'Restore panel' : 'Maximize panel'} onClick={() => widen(!wide)}>{wide ? <Shrink size={15}/> : <Expand size={15}/>}</button>
          <button className="btn" title="Close settings" onClick={() => focus()}><X size={15}/></button>
        </div>
        <div className="wf-scroll" key={JSON.stringify([current.id, output?.mode, output?.port])} onBlur={() => { group.current = ''; }}>
          {output ? <OutputPanel node={current} flow={flow} port={output.port} mode={output.mode} edgeId={output.edgeId}
            onPort={port => setOutput({ id: current.id, port, mode: 'edit' })}
            update={config => commit({ ...flow, nodes: flow.nodes.map(n =>
              n.id === current.id ? { ...n, config } : n) }, current.id + ':' + output.port)}
            onConnect={target => link({ source: current.id, target, sourceHandle: String(output.port), targetHandle: null })}
            onDisconnect={id => commit({ ...flow, edges: flow.edges.filter(e => e.id !== id) })}
            onInsert={kind => add(kind, undefined, output)}
            onRetarget={(id, target) => {
              try { commit(retarget(flow, id, target)); }
              catch { notify('Choose another destination. This connection is not valid.'); }
            }}/> : <>
            <div className="wf-quick">{paths(current).map((name, i) => <button key={i} className="btn" title={name}
              onClick={() => setOutput({ id: current.id, port: i ? 1 : 0, mode: 'edit' })}>↗ {name}</button>)}</div>
            <WorkflowInspector node={current} update={patch => commit({ ...flow, nodes: flow.nodes.map(n =>
              n.id === current.id ? { ...n, ...patch } : n) }, current.id)}/>
          </>}
        </div>
      </aside>}
      {wheel && source && <OutputWheel x={wheel.x} y={wheel.y} title={paths(source)[wheel.port]}
        canDisconnect={flow.edges.some(e => e.from === source.id && e.port === wheel.port)}
        onAction={action} onClose={() => setWheel(null)}/>}
    </div>
    <div className="wf-foot">Design only · Click an output or arrow for actions. Drag between ports to connect. Scroll to zoom.</div>
  </section>;
}
export default function WorkflowEditor({ storageKey }: { storageKey: string }) {
  return <ReactFlowProvider><Canvas storageKey={storageKey}/></ReactFlowProvider>;
}
