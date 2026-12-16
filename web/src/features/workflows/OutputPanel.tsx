import { Bot, GitFork, Hand, Link2Off, Play, Zap } from 'lucide-react';
import { paths, type FlowNode, type Flow } from './workflowModel';
import './OutputPanel.css';

type Props = {
  node: FlowNode;
  flow: Flow;
  port: 0 | 1;
  mode: 'edit' | 'connect' | 'insert' | 'disconnect';
  edgeId?: string;
  onPort: (p: 0 | 1) => void;
  update: (config: Record<string, string>) => void;
  onConnect: (target: string) => void;
  onDisconnect: (id: string) => void;
  onInsert: (kind: FlowNode['kind']) => void;
  onRetarget: (id: string, target: string) => void;
};

const questions = new Map([
  ['Refiner', 'Are the scope and acceptance criteria clear enough for approval?'],
  ['Developer', 'Is the implementation ready for verification?'],
  ['Reviewer', 'Do the changes meet every acceptance criterion?'],
  ['Orchestrator', 'Is a build slot available for this approved ticket?'],
]);

const choices = [
  ['agent', 'Agent', Bot], ['branch', 'Branch', GitFork], ['gate', 'Owner gate', Hand],
  ['action', 'Action', Play], ['trigger', 'Trigger', Zap],
] as const;

export function OutputPanel(props: Props) {
  const { node, flow, port, mode, edgeId, onPort, update, onConnect, onDisconnect, onInsert, onRetarget } = props;
  const c = node.config;
  const set = (key: string, value: string) => update({ ...c, [key]: value });
  const labels = paths(node);
  const labelKey = node.kind === 'branch' ? (port ? 'no' : 'yes') : (port ? 'secondaryLabel' : 'primaryLabel');
  const handoffKey = port ? 'secondaryHandoff' : 'primaryHandoff';
  const decision = c.routing === 'Decision';
  const suggested = questions.get(c.role) ?? 'Is the ticket ready for the next step?';
  const outgoing = flow.edges.filter(e => e.from === node.id);
  const links = outgoing.filter(e => e.port === port).sort((a, b) => Number(b.id === edgeId) - Number(a.id === edgeId));
  const taken = new Set(links.map(e => e.to));
  const candidates = flow.nodes.filter(n => n.id !== node.id && !taken.has(n.id));
  const titles = new Map<string, number>();
  for (const n of flow.nodes) titles.set(n.title, (titles.get(n.title) ?? 0) + 1);
  function name(n: FlowNode) {
    return (n.title || 'Untitled') + ((titles.get(n.title) ?? 0) > 1 ? ' · ' + n.id : '');
  }

  const edit = <section className="wfo-section">
    <h4>Configure path</h4>
    {node.kind === 'agent' && <>
      <label>Output mode
        <select value={c.routing || ''} onChange={e => set('routing', e.target.value)}>
          <option value="">Completion</option>
          <option value="Decision">Decision</option>
        </select>
      </label>
      {decision && <>
        <label>Decision question
          <textarea rows={3} maxLength={2000} required placeholder={suggested} value={c.decisionRule ?? ''}
            onChange={e => set('decisionRule', e.target.value)}/>
        </label>
        {!c.decisionRule?.trim() && <button type="button" className="wfo-suggest"
          onClick={() => set('decisionRule', suggested)}>Use suggested question</button>}
      </>}
      <small>{decision ? 'Yes follows output 1. No follows output 2.' : 'Success follows output 1. Failure follows output 2.'}</small>
    </>}
    {node.kind === 'branch' && <label>Decision rule
      <textarea rows={3} required maxLength={2000} value={c.condition ?? ''} onChange={e => set('condition', e.target.value)}/>
    </label>}
    {node.kind === 'gate'
      ? <small>Only the product owner can approve or request revisions. These labels are fixed.</small>
      : <label>Output label
        <input maxLength={32} placeholder={labels[port]} value={c[labelKey] ?? ''} onChange={e => set(labelKey, e.target.value)}/>
      </label>}
    <label>Handoff for this output
      <textarea rows={3} maxLength={2000} value={c[handoffKey] ?? ''}
        placeholder={node.kind === 'agent' && c.output ? c.output : 'What should the next step receive?'}
        onChange={e => set(handoffKey, e.target.value)}/>
    </label>
  </section>;

  const destinations = <section className="wfo-section">
    <h4>Destinations · {links.length}</h4>
    {links.length === 0 && <small>This output has no connections.</small>}
    {links.map(edge => {
      const current = flow.nodes.find(n => n.id === edge.to);
      if (!current) return null;
      return <div key={edge.id} className={'wfo-row' + (edgeId === edge.id ? ' is-selected' : '')}>
        <select aria-label={'Change destination from ' + name(current)} value={edge.to}
          onChange={e => onRetarget(edge.id, e.target.value)}>
          <option value={edge.to}>{name(current)}</option>
          {candidates.map(n => <option key={n.id} value={n.id}>{name(n)}</option>)}
        </select>
        <button type="button" title="Disconnect" aria-label={'Disconnect ' + name(current)}
          onClick={() => onDisconnect(edge.id)}><Link2Off size={15}/>{mode === 'disconnect' && 'Disconnect'}</button>
      </div>;
    })}
    {links.length > 0 && <small>Change a destination above or disconnect it to keep both steps.</small>}
  </section>;

  const connect = <section className="wfo-section">
    <h4>Connect existing step</h4>
    <select aria-label="Connect existing step" value="" disabled={!candidates.length}
      onChange={e => { if (e.target.value) onConnect(e.target.value); }}>
      <option value="" disabled>{candidates.length ? 'Choose a destination…' : 'No available steps'}</option>
      {candidates.map(n => <option key={n.id} value={n.id}>{name(n)}</option>)}
    </select>
    <small>Choosing a step adds a connection. Existing destinations stay linked.</small>
  </section>;

  const insert = <section className="wfo-section">
    <h4>Add a new destination</h4>
    <div className="wfo-kinds">{choices.map(([kind, text, Icon]) =>
      <button key={kind} type="button" onClick={() => onInsert(kind)}><Icon size={15}/>{text}</button>)}</div>
  </section>;

  const sections = { edit, disconnect: destinations, connect, insert };
  return <div className="wfo">
    <strong>{node.title || 'Untitled step'}</strong>
    <div className="wfo-ports" role="group" aria-label="Select output">
      {([0, 1] as const).map(p =>
        <button key={p} type="button" autoFocus={p === port} aria-pressed={p === port} onClick={() => onPort(p)}>
          <small>Output {p + 1} · {outgoing.filter(e => e.port === p).length} linked</small>
          <span title={labels[p]}>{labels[p]}</span>
        </button>)}
    </div>
    {[mode, ...Object.keys(sections).filter(k => k !== mode)].map(k =>
      <div key={k}>{sections[k as keyof typeof sections]}</div>)}
  </div>;
}
