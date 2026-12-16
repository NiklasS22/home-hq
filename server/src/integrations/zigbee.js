// Zigbee2MQTT integration: the bridge behind the Devices tab and the pairing wizard.
import { Zigbee2MQTT, z2mApiUrl } from '../zigbee.js';
import { TestError, httpUrl } from './net.js';

const PROTOCOLS = ['http:', 'https:', 'ws:', 'wss:'];

const GUIDE = [
  {
    title: 'Turn on the Zigbee2MQTT frontend',
    body: 'Home HQ talks to Zigbee2MQTT through its web frontend. In Zigbee2MQTT\'s `configuration.yaml` set\n\n'
      + '```yaml\nfrontend:\n  enabled: true\n  port: 8080\n```\n\nand restart Zigbee2MQTT.',
  },
  {
    title: 'Enter its address',
    body: 'The address you open the Zigbee2MQTT web page at, for example `http://192.168.1.30:8080`.',
  },
  {
    title: 'Token (only if you set one)',
    body: 'If `frontend.auth_token` is set in `configuration.yaml`, enter the same value. Otherwise leave it empty.',
  },
  { title: 'Test the connection', body: 'Home HQ connects and waits for the bridge to report its state.', check: 'test' },
];

/**
 * Opens the WebSocket API once and waits for bridge/state or bridge/info.
 * @returns {Promise<{ ok: boolean, message: string, details?: object }>}
 */
export function probeZigbee(url, token, { timeoutMs = 6_000, WebSocketImpl = globalThis.WebSocket } = {}) {
  let wsUrl;
  try {
    httpUrl(url.includes('://') ? url : `http://${url}`, PROTOCOLS);
    wsUrl = z2mApiUrl(url, token);
  } catch (err) {
    return Promise.resolve({ ok: false, message: err instanceof TestError ? err.message : 'That is not a valid address.' });
  }
  if (typeof WebSocketImpl !== 'function') {
    return Promise.resolve({ ok: false, message: 'This Node.js version has no built-in WebSocket. Use Node 22 or newer.' });
  }
  const host = new URL(wsUrl).host;
  return new Promise((resolve) => {
    let ws;
    let opened = false;
    const info = {};
    const done = (r) => { clearTimeout(timer); try { ws?.close(); } catch { /* closed */ } resolve(r); };
    const timer = setTimeout(() => done(info.state
      ? { ok: info.state === 'online', message: `Connected to ${host}; the bridge reports ${info.state}.`, details: { bridge: info.state } }
      : opened
      ? { ok: false, message: `Connected to ${host}, but the bridge did not report its state. Is Zigbee2MQTT running?` }
      : { ok: false, message: `No answer from ${host} in time. Check the address and that the frontend is enabled.` }), timeoutMs);
    try { ws = new WebSocketImpl(wsUrl); } catch (e) { done({ ok: false, message: e.message }); return; }
    ws.addEventListener('open', () => { opened = true; });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.topic === 'bridge/info') { info.version = msg.payload?.version ?? null; info.coordinator = msg.payload?.coordinator?.type ?? null; }
      if (msg.topic === 'bridge/state') info.state = msg.payload?.state ?? msg.payload;
      if (info.state && info.version !== undefined) {
        const online = info.state === 'online';
        done({
          ok: online,
          message: online ? `Connected to Zigbee2MQTT ${info.version ?? ''} at ${host}.`.replace('  ', ' ') : `Connected to ${host}, but the bridge reports ${info.state}.`,
          details: { version: info.version, coordinator: info.coordinator, bridge: info.state },
        });
      }
    });
    ws.addEventListener('error', () => done({
      ok: false,
      message: opened ? `The connection to ${host} failed.` : `Cannot reach Zigbee2MQTT at ${host}. Check the address, the token and that the frontend is enabled.`,
    }));
    ws.addEventListener('close', () => done({ ok: false, message: `${host} closed the connection. If Zigbee2MQTT has an auth_token, check the token.` }));
  });
}

/** @returns {import('./registry.js').Integration} */
export function zigbeeIntegration({ dataDir, probe = probeZigbee }) {
  let client = new Zigbee2MQTT({ url: '', token: '', dataDir });
  let started = false;

  return {
    id: 'zigbee2mqtt',
    name: 'Zigbee2MQTT',
    description: 'Zigbee devices for the Devices tab and the pairing wizard.',
    category: 'devices',
    protocols: PROTOCOLS,
    schema: {
      fields: [
        { key: 'url', label: 'Frontend address', type: 'url', required: true, placeholder: 'http://192.168.1.30:8080',
          help: 'Address of the Zigbee2MQTT web frontend.' },
        { key: 'token', label: 'Frontend token', type: 'secret', help: 'Only if frontend.auth_token is set in Zigbee2MQTT.' },
      ],
    },
    guide: GUIDE,
    env: { url: 'ZIGBEE2MQTT_URL', token: 'ZIGBEE2MQTT_TOKEN' },
    /** The current client; replaced on reconfigure. */
    get client() { return client; },
    // ZIGBEE2MQTT_URL has always accepted host:port without a scheme.
    normalize: (v) => (typeof v.url === 'string' && v.url && !v.url.includes('://') ? { ...v, url: `http://${v.url}` } : v),
    isConfigured: (v) => Boolean(v.url),
    test: (v) => probe(v.url, v.token),
    status() {
      const st = client.status();
      if (st.connected && st.bridgeOnline) return { status: 'ok', message: st.version ? `Zigbee2MQTT ${st.version}` : 'Connected' };
      if (st.connected) return { status: 'warning', message: 'Connected, but the bridge reports offline' };
      if (st.error) return { status: 'error', message: st.error };
      return { status: 'warning', message: 'Connecting…' };
    },
    async configure(v) {
      client.stop();
      client = new Zigbee2MQTT({ url: v?.url ?? '', token: v?.token ?? '', dataDir });
      if (started) await client.start();
    },
    async start() {
      started = true;
      await client.start();
    },
    async stop() {
      started = false;
      client.stop();
    },
  };
}
