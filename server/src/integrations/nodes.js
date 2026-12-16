// Nodes integration: other home servers (Raspberry Pi, ThinkPad, ...) that join Home HQ with a pairing code.
// See docs/adr/0004-home-server-nodes.md.
import crypto from 'node:crypto';
import { reason } from './net.js';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const GUIDE = [
  {
    title: 'Give Home HQ an HTTPS address in your tailnet',
    body: 'Nodes only ever dial Home HQ, over HTTPS. On this PC run `tailscale serve --bg 8088` and use the '
      + '`https://<pc>.<tailnet>.ts.net` address it prints. Never forward a router port for this.',
  },
  {
    title: 'Allow servers to reach it',
    body: 'In the Tailscale policy add a grant from `tag:server` to this PC on `tcp:443`. Stricter: publish only '
      + 'the node API on its own port with `tailscale serve --bg --https=10000 --set-path /api/node-agent '
      + 'http://127.0.0.1:8088/api/node-agent` and grant `tcp:10000` only.',
  },
  { title: 'Test the address', body: 'Home HQ calls itself through that address.', check: 'test' },
  {
    title: 'Add a node',
    body: 'Under **Nodes** choose **Add node**, run the command on the new machine and approve it only when the '
      + 'number in its terminal matches the one in the dialog.',
  },
];

/** Hub address check: an origin, https, or http on this PC only (development). Returns a problem or null. */
export function publicUrlProblem(raw) {
  let u;
  try { u = new URL(raw); } catch { return 'The node address is not a valid URL.'; }
  if (u.pathname !== '/' || u.search || u.hash) return 'The node address must be just the origin, such as https://homepc.example.ts.net.';
  if (u.protocol === 'http:' && !LOOPBACK_HOSTS.has(u.hostname)) {
    return 'Nodes need an https:// address (for example from Tailscale Serve); http:// only works for localhost.';
  }
  return null;
}

/**
 * @param {object} o
 * @param {import('../nodes/service.js').NodeService} o.nodes
 * @param {string} [o.defaultUrl] DASHBOARD_URL
 * @param {typeof fetch} [o.fetchImpl]
 * @returns {import('./registry.js').Integration}
 */
export function nodesIntegration({ nodes, defaultUrl, fetchImpl = (...a) => fetch(...a) }) {
  let values = null;

  async function test(v) {
    const problem = publicUrlProblem(v.publicUrl);
    if (problem) return { ok: false, message: problem };
    const base = new URL(v.publicUrl);
    const nonce = crypto.randomBytes(16).toString('hex');
    const url = new URL(`/api/node-agent/ping?nonce=${nonce}`, base);
    let res;
    try {
      res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(5_000), headers: { 'Home-HQ-Node-Protocol': '1' } });
    } catch (err) {
      return { ok: false, message: reason(err, url) };
    }
    if (res.status >= 300 && res.status < 400) return { ok: false, message: `${url.host} redirects; nodes do not follow redirects. Use the final address.` };
    let body = null;
    try { body = JSON.parse((await res.text()).slice(0, 4096)); } catch { /* not JSON */ }
    if (!res.ok || body?.nonce !== nonce) return { ok: false, message: `${url.host} answered, but not like Home HQ (${res.status}).` };
    if (body.hubId !== nodes.hubId) return { ok: false, message: `${url.host} is a different Home HQ.` };
    const warning = base.protocol === 'http:' ? ' Only this PC can use an http address; use https for other machines.' : '';
    return { ok: true, message: `Nodes can reach this Home HQ at ${base.origin}.${warning}`, details: { hubId: body.hubId } };
  }

  return {
    id: 'nodes',
    name: 'Nodes',
    description: 'Other home servers (Raspberry Pi, ThinkPad, …) that report to Home HQ and get their settings from it.',
    category: 'nodes',
    schema: {
      fields: [
        { key: 'publicUrl', label: 'Address for nodes', type: 'url', ...(defaultUrl ? { default: defaultUrl } : {}),
          placeholder: 'https://homepc.example.ts.net', help: 'The HTTPS address of this Home HQ that other machines dial. It is fixed in every node at enrollment.' },
        { key: 'enrollmentEnabled', label: 'Allow adding nodes', type: 'boolean', default: true,
          help: 'Off: pairing codes cannot be created or used. Enrolled nodes keep working.' },
        { key: 'heartbeatSeconds', label: 'Heartbeat interval (seconds)', type: 'number', min: 15, max: 300, default: 30 },
        { key: 'offlineAfterSeconds', label: 'Offline after (seconds)', type: 'number', min: 60, max: 3600, default: 300 },
      ],
    },
    guide: GUIDE,
    protocols: ['https:', 'http:'],
    validate: (v) => (v.publicUrl ? publicUrlProblem(v.publicUrl) : null),
    isConfigured: (v) => Boolean(v.publicUrl),
    test,
    status() {
      const o = nodes.overview();
      if (o.paused) return { status: 'error', message: `Enrollment paused after too many wrong pairing codes, until ${o.pausedUntil}.` };
      if (o.unhealthy) return { status: 'warning', message: `${o.unhealthy} node(s) late or offline.` };
      if (values && new URL(values.publicUrl).protocol === 'http:') {
        return { status: 'warning', message: 'Uses an http address: only this PC can enroll. Set an https address for other machines.' };
      }
      return { status: 'ok', message: `${o.total} node(s).` };
    },
    async configure(v) {
      values = v;
      nodes.configure(v ? { ...v, publicUrl: new URL(v.publicUrl).origin } : null);
    },
    async start() { nodes.start(); },
    async stop() { await nodes.stop(); },
  };
}
