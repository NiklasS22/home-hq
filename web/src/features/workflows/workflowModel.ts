export type FlowNode = {
  id: string;
  x: number;
  y: number;
  title: string;
  kind: 'agent' | 'gate' | 'action' | 'branch' | 'trigger';
  config: Record<string, string>;
};

export type FlowEdge = { id: string; from: string; to: string; port: 0 | 1 };
export type Flow = { nodes: FlowNode[]; edges: FlowEdge[] };

// Design-time choices, not a claim that the runner has access to a model.
export function modelsFor(provider: string): string[] {
  if (provider === 'Claude Code') return ['Sonnet', 'Opus', 'Haiku'];
  if (provider === 'Codex') return [
    'gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol',
    'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna',
  ];
  return [];
}

export function editSetting(config: FlowNode['config'], key: string, value: string) {
  const next = { ...config, [key]: value };
  if (key === 'provider' && value !== config.provider) next.model = '';
  return next;
}

export function paths(n: FlowNode): [string, string] {
  const c = n.config;
  if (n.kind === 'branch') return [c.yes?.trim() || 'Yes', c.no?.trim() || 'No'];
  if (n.kind === 'gate') return ['Approve', 'Revise'];
  if (n.kind === 'agent') {
    const decision = c.routing === 'Decision';
    return [c.primaryLabel?.trim() || (decision ? 'Yes' : 'Next'),
      c.secondaryLabel?.trim() || (decision ? 'No' : 'Error')];
  }
  return [c.primaryLabel?.trim() || 'Next', c.secondaryLabel?.trim() || 'Error'];
}

export function initialFlow(): Flow {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  function step(id: string, col: number, row: number, kind: FlowNode['kind'],
    title: string, config: FlowNode['config']) {
    nodes.push({ id, x: 40 + col * 260, y: 40 + row * 180, kind, title, config });
  }
  function link(from: string, to: string, port: FlowEdge['port'] = 0) {
    edges.push({ id: from + '-' + to, from, to, port });
  }

  step('idea', 0, 0, 'trigger', 'New ticket', { event: 'Label added', label: 'stage:idea' });
  step('refine', 1, 0, 'agent', 'Refine ticket', {
    role: 'Refiner', provider: 'Claude Code', model: 'Sonnet', timeout: '10',
    prompt: 'Define scope, acceptance criteria, risks and size. Update the issue only.',
    output: 'A refined ticket with a testable checklist.',
  });
  step('ready', 2, 0, 'gate', 'Approve scope', {
    question: 'Is the ticket ready for development?',
    criteria: 'Scope is clear\nAcceptance criteria are testable\nRisks are understood',
  });
  step('dispatch', 3, 0, 'agent', 'Assign worktree', {
    role: 'Orchestrator', provider: 'Codex', model: '', timeout: '5',
    prompt: 'Require stage:ready. Reserve one of three build slots and create an isolated branch.',
    output: 'Assigned worktree and branch name.',
  });

  step('build', 0, 1, 'agent', 'Build feature', {
    role: 'Developer', provider: 'Codex', model: '', timeout: '60',
    prompt: 'Implement the ticket. Open a linked draft pull request and address any review findings.',
    output: 'Pull request and test results.',
  });
  step('ci', 1, 1, 'action', 'Run checks', {
    action: 'Run checks', target: 'Pull request', instructions: 'Run server tests, web build, secrets scan and PowerShell checks.',
  });
  step('verify', 2, 1, 'agent', 'Review changes', {
    role: 'Reviewer', provider: 'Claude Code', model: 'Sonnet', timeout: '15',
    prompt: 'Check the diff against acceptance criteria and record findings on the pull request.',
    output: 'Review verdict with actionable findings.',
  });
  step('checks', 3, 1, 'branch', 'Checks passed?', {
    condition: 'Did CI pass and did the reviewer accept the changes?', yes: 'Ready for review', no: 'Fix findings',
  });

  step('review', 0, 2, 'gate', 'Approve merge', {
    question: 'Do you approve and squash-merge this pull request in Home HQ?',
    criteria: 'CI is green\nReview findings are resolved\nFeature works as expected',
  });
  step('merge', 1, 2, 'action', 'Record merge', {
    action: 'Add comment', target: 'Linked issue', instructions: 'Record the merge commit after the product owner merges the pull request.',
  });
  step('deploy', 2, 2, 'action', 'Deploy Home HQ', {
    action: 'Deploy', target: 'Home HQ', instructions: 'Update Home HQ and verify the restarted service.',
  });
  step('done', 3, 2, 'action', 'Mark done', {
    action: 'Update issue', target: 'Linked issue', instructions: 'Apply stage:done to the closed GitHub issue.',
  });

  link('idea', 'refine');
  link('refine', 'ready');
  link('ready', 'dispatch');
  link('ready', 'refine', 1);
  link('dispatch', 'build');
  link('build', 'ci');
  link('ci', 'verify');
  link('verify', 'checks');
  link('checks', 'review');
  link('checks', 'build', 1);
  link('review', 'merge');
  link('review', 'build', 1);
  link('merge', 'deploy');
  link('deploy', 'done');
  return { nodes, edges };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

function isNode(node: unknown): node is FlowNode {
  return record(node) && identifier(node.id) && typeof node.title === 'string'
    && typeof node.x === 'number' && Math.abs(node.x) <= 1000000
    && typeof node.y === 'number' && Math.abs(node.y) <= 1000000
    && typeof node.kind === 'string' && ['trigger', 'agent', 'action', 'branch', 'gate'].includes(node.kind)
    && record(node.config) && Object.values(node.config).every(value => typeof value === 'string');
}

// Imports and interactive edits use the same connection rules. A loop may span several steps.
function validateConnections(nodes: FlowNode[], edges: unknown[]): asserts edges is FlowEdge[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const ids = new Set<string>();
  const routes = new Set<string>();
  for (const edge of edges) {
    if (!record(edge) || !identifier(edge.id) || !identifier(edge.from) || !identifier(edge.to)
      || (edge.port !== 0 && edge.port !== 1)) throw new Error('Invalid connection.');
    const source = byId.get(edge.from);
    if (!source || !byId.has(edge.to)) throw new Error('Connection refers to a missing step.');
    if (edge.from === edge.to) throw new Error('A step cannot connect to itself.');

    const route = JSON.stringify([edge.from, edge.port, edge.to]);
    if (byId.has(edge.id) || ids.has(edge.id) || routes.has(route)) throw new Error('Duplicate connection.');
    ids.add(edge.id);
    routes.add(route);
  }
}

export function parseFlow(raw: string): Flow {
  const data: unknown = JSON.parse(raw);
  if (!record(data) || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
    throw new Error('Expected a workflow with nodes and edges.');
  }
  const { nodes, edges } = data;
  if (!nodes.every(isNode)) throw new Error('Invalid workflow step.');
  if (new Set(nodes.map(node => node.id)).size !== nodes.length) throw new Error('Duplicate step ID.');
  validateConnections(nodes, edges);
  return { nodes, edges };
}

export function connect(flow: Flow, edge: FlowEdge): Flow {
  const edges = [...flow.edges, edge];
  validateConnections(flow.nodes, edges);
  return { nodes: flow.nodes, edges };
}

/** Rewire one destination without changing sibling routes or the port identity. */
export function retarget(flow: Flow, id: string, to: string): Flow {
  if (!flow.edges.some(e => e.id === id)) throw new Error('Unknown connection.');
  const edges = flow.edges.map(edge => edge.id === id ? { ...edge, to } : edge);
  validateConnections(flow.nodes, edges);
  return { nodes: flow.nodes, edges };
}

