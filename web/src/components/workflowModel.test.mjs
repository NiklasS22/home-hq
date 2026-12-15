import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, initialFlow, parseFlow } from './workflowModel.ts';

const parse = data => parseFlow(JSON.stringify(data));
const step = (id, kind = 'action') => ({ id, kind, title: id, x: -10, y: 1.5, config: {} });
const graph = { nodes: [step('a', 'branch'), step('b'), step('c')], edges: [] };
const edge = { id: 'one', from: 'a', to: 'b', port: 0 };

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
  for (const patch of [{ id: ' ' }, { title: 2 }, { kind: 'script' }, { x: null }, { y: '0' },
    { config: null }, { config: [] }, { config: { role: {} } }, { config: { n: 1 } }]) {
    assert.throws(() => parse({ nodes: [{ ...step('a'), ...patch }], edges: [] }));
  }
  assert.throws(() => parseFlow(JSON.stringify(graph).replace('-10', '1e500')));
  assert.throws(() => parse({ nodes: [step('a'), step('a')], edges: [] }), /Duplicate/);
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

