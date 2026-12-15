import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, initialFlow, parseFlow, editSetting, modelsFor, paths, retarget } from './workflowModel.ts';

const parse = data => parseFlow(JSON.stringify(data));
const step = (id, kind = 'action') => ({ id, kind, title: id, x: -10, y: 1.5, config: {} });
const graph = { nodes: [step('a', 'branch'), step('b'), step('c')], edges: [] };
const edge = { id: 'one', from: 'a', to: 'b', port: 0 };

test('rewiring keeps the original port, edge ID and sibling connections', () => {
  const one = connect(graph, edge);
  const two = connect(one, { ...edge, id: 'two', port: 1 });
  const changed = retarget(two, 'two', 'c');
  assert.deepEqual(changed.edges, [edge, { ...edge, id: 'two', port: 1, to: 'c' }]);
  assert.equal(two.edges[1].to, 'b');
  for (const to of ['missing', 'a']) assert.throws(() => retarget(two, 'two', to));
  assert.throws(() => retarget(two, 'unknown', 'c'));
  const fan = connect(one, { ...edge, id: 'third', to: 'c' });
  assert.throws(() => retarget(fan, 'third', 'b'));
});

test('action and trigger outputs support names, handoffs and legacy defaults', () => {
  for (const kind of ['action', 'trigger']) {
    const node = step('a', kind);
    assert.deepEqual(paths(node), ['Next', 'Error']);
    node.config = { primaryLabel: '  Continue ', secondaryLabel: 'Retry', secondaryHandoff: 'Send log' };
    assert.deepEqual(paths(node), ['Continue', 'Retry']);
    assert.deepEqual(parse({ nodes: [node], edges: [] }).nodes[0], node);
  }
});

test('example is independent, valid, spaced and editable', () => {
  const flow = initialFlow();
  assert.deepEqual(parse(flow), flow);
  assert.equal(new Set(flow.nodes.map(n => n.x)).size, 4);
  assert.equal(new Set(flow.nodes.map(n => [n.x, n.y].join(','))).size, flow.nodes.length);
  assert.ok(flow.edges.some(e => e.port === 1));
  flow.nodes[0].config.event = 'changed';
  assert.notDeepEqual(initialFlow(), flow);
});

test('allows an empty canvas and disconnected steps', () => {
  for (const flow of [graph, { nodes: [], edges: [] }]) assert.deepEqual(parse(flow), flow);
});

test('rejects malformed JSON and invalid canvas shapes', () => {
  assert.throws(() => parseFlow('{'));
  for (const data of [null, [], {}, false, { nodes: [], edges: {} }, { nodes: {}, edges: [] }]) {
    assert.throws(() => parse(data));
  }
});

test('rejects malformed and duplicate steps', () => {
  for (const patch of [{ id: ' ' }, { id: 'a"b' }, { x: 1e99 }, { title: 2 }, { kind: 'script' }, { x: null }, { y: '0' },
    { config: null }, { config: [] }, { config: { role: {} } }, { config: { n: 1 } }]) {
    assert.throws(() => parse({ nodes: [{ ...step('a'), ...patch }], edges: [] }));
  }
  assert.throws(() => parseFlow(JSON.stringify(graph).replace('-10', '1e500')));
  assert.throws(() => parse({ nodes: [step('a'), step('a')], edges: [] }), /Duplicate/);
});

test('model presets depend on provider and switching clears only the incompatible selection', () => {
  const original = { provider: 'Claude Code', model: 'Sonnet', prompt: 'Review' };
  assert.ok(modelsFor(original.provider).includes('Sonnet'));
  assert.deepEqual(modelsFor(''), []);
  const next = editSetting(original, 'provider', 'Codex');
  assert.deepEqual(next, { provider: 'Codex', model: '', prompt: 'Review' });
  assert.ok(modelsFor(next.provider).length && !modelsFor(next.provider).includes('Sonnet'));
  assert.equal(editSetting(original, 'prompt', 'Plan').model, 'Sonnet');
});

test('named outcomes keep their ports and cannot relabel a human gate', () => {
  const node = step('reviewer', 'agent');
  assert.deepEqual(paths(node), ['Next', 'Error']);
  node.config = { routing: 'Decision', primaryLabel: 'Proceed', secondaryLabel: 'Clarify' };
  assert.deepEqual(paths(node), ['Proceed', 'Clarify']);
  assert.deepEqual(paths({ ...node, kind: 'gate' }), ['Approve', 'Revise']);
  const flow = connect({ nodes: [node, step('b')], edges: [] }, { ...edge, from: node.id, port: 1 });
  assert.deepEqual(parse(flow), flow);
});

test('supports fan-out, separate ports and feedback without mutating input', () => {
  let flow = connect(graph, edge);
  assert.equal(graph.edges.length, 0);
  flow = connect(flow, { ...edge, id: 'two', to: 'c' });
  flow = connect(flow, { ...edge, id: 'three', port: 1 });
  flow = connect(flow, { ...edge, id: 'four', from: 'b', to: 'a' });
  assert.equal(flow.edges.length, 4);
  assert.deepEqual(parse(flow), flow);
});

test('imports and edits both reject invalid edges and duplicate IDs or routes', () => {
  const flow = connect(graph, edge);
  for (const patch of [{ id: '' }, { from: 'missing' }, { to: 'missing' }, { to: 'a' },
    { port: '0' }, { port: 2 }, { port: -1 }, { id: 'a', port: 1 }, { id: 'one', to: 'c' }, {}]) {
    const invalid = { ...edge, id: 'new', ...patch };
    assert.throws(() => connect(flow, invalid));
    assert.throws(() => parse({ ...flow, edges: [...flow.edges, invalid] }));
  }
  assert.equal(flow.edges.length, 1);
});

