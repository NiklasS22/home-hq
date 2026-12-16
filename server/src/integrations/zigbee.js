// Zigbee2MQTT integration: the bridge behind the Devices tab and the pairing wizard.
import { Zigbee2MQTT, coordinatorInfo, z2mApiUrl } from '../zigbee.js';
import { localNetworks, scanNetworks } from './discovery.js';
import { TestError, httpUrl, reason, testFetch } from './net.js';

const PROTOCOLS = ['http:', 'https:', 'ws:', 'wss:'];
/** Ports a Zigbee2MQTT frontend usually listens on: its default, the one this guide suggests, the HA add-on's. */
const DISCOVERY_PORTS = [8080, 8081, 8099];
const looksLikeZ2M = (text) => /zigbee2mqtt/i.test(text ?? '');

const GUIDE = [
  {
    title: 'Get a coordinator stick',
    body: 'Zigbee devices talk to a **coordinator**: a small radio stick that Zigbee2MQTT drives. If you already run '
      + 'Zigbee2MQTT, skip to step 4.\n\n'
      + 'Good choices (all well supported by Zigbee2MQTT):\n\n'
      + '| Stick | Why | `adapter:` |\n| --- | --- | --- |\n'
      + '| SONOFF Zigbee 3.0 USB Dongle Plus **ZBDongle-P** (TI CC2652P) | Cheap, strong radio, the most tested choice | `zstack` |\n'
      + '| SONOFF **ZBDongle-E** or Home Assistant **Connect ZBT-1** (Silicon Labs EFR32MG21) | Current chips with active firmware updates | `ember` |\n'
      + '| SMLIGHT **SLZB-06** (CC2652P, Ethernet/PoE) | Network stick: place it centrally, no USB needed. Best when Zigbee2MQTT runs in Docker on Windows | `zstack` |\n\n'
      + 'Avoid the old CC2531 stick: it is weak and handles only a few devices.\n\n'
      + '> [!TIP]\n> Plug a USB stick in with a 1–2 m USB extension cable, away from USB 3 ports, SSDs and the Wi-Fi router: '
      + 'they disturb the 2.4 GHz radio.',
  },
  {
    title: 'Install Zigbee2MQTT',
    body: 'Zigbee2MQTT needs an MQTT broker (Mosquitto). The easiest way is Docker on an always-on PC or a home-server node.\n\n'
      + '**Docker** (`docker-compose.yml` in a new folder):\n\n'
      + '```yaml\nservices:\n  mosquitto:\n    image: eclipse-mosquitto:2\n    restart: unless-stopped\n'
      + '    volumes:\n      - ./mosquitto.conf:/mosquitto/config/mosquitto.conf\n'
      + '  zigbee2mqtt:\n    image: ghcr.io/koenkk/zigbee2mqtt\n    restart: unless-stopped\n    depends_on: [mosquitto]\n'
      + '    ports:\n      - "8081:8080"  # web frontend\n    volumes:\n      - ./zigbee2mqtt:/app/data\n'
      + '    devices:  # USB stick, Linux only; remove for a network stick\n'
      + '      - /dev/serial/by-id/YOUR-STICK:/dev/ttyACM0\n```\n\n'
      + '`mosquitto.conf` next to it (only reachable inside Docker, so no password is needed):\n\n'
      + '```\nlistener 1883\nallow_anonymous true\n```\n\n'
      + '`zigbee2mqtt/configuration.yaml`:\n\n'
      + '```yaml\nmqtt:\n  server: mqtt://mosquitto:1883\nserial:\n  port: /dev/ttyACM0   # network stick: tcp://192.168.1.40:6638\n'
      + '  adapter: zstack        # ember for EFR32 sticks\nfrontend:\n  enabled: true\n  port: 8080\n'
      + 'advanced:\n  network_key: GENERATE\n```\n\n'
      + 'Then run `docker compose up -d`.\n\n'
      + '> [!NOTE]\n> Port **8081** is used because Home HQ\'s sign-in already uses 8080 on the Home HQ PC. Docker Desktop on '
      + 'Windows cannot pass a USB stick to a container: use a network stick there, or run Zigbee2MQTT on a Linux node.\n\n'
      + '**Without Docker:** follow the official installation guide for your system at '
      + 'https://www.zigbee2mqtt.io/guide/installation/ and use the same `configuration.yaml`.',
  },
  {
    title: 'Turn on the web frontend',
    body: 'Home HQ talks to Zigbee2MQTT through its web frontend. In `configuration.yaml`:\n\n'
      + '```yaml\nfrontend:\n  enabled: true\n  port: 8080\n```\n\n'
      + 'Restart Zigbee2MQTT, then open its address in the browser: you should see the Zigbee2MQTT page.\n\n'
      + '**Token (optional):** if you add `auth_token: some-long-random-text` under `frontend`, enter the same value in '
      + '*Frontend token* below. Without it, leave the field empty.',
  },
  {
    title: 'Find it on your network',
    body: 'Don\'t know the address? Home HQ can look for a Zigbee2MQTT page on your home network. It only checks the '
      + 'networks you tick, on the usual ports (8080, 8081, 8099), and stops after a few seconds.',
    check: 'discover',
  },
  {
    title: 'Connect and test',
    body: 'Enter the address (for example `http://192.168.1.30:8081`) and the token if you set one, then click '
      + '**Test connection**. Home HQ checks the web frontend, the token, the bridge and the coordinator one after the '
      + 'other and tells you which one fails. Click **Save** when it works.',
    check: 'test',
  },
  {
    title: 'Pair your first device',
    body: 'Open **Devices → Register device**. Home HQ lets new devices join for three minutes; reset the device '
      + '(usually: hold its button for 5–10 seconds until it blinks) close to the coordinator, and it shows up in the '
      + 'wizard, where you name it and pick its room.',
    link: { label: 'Pair a device', href: '#devices/register' },
  },
];

/** HTTP address of the frontend for any accepted form (ws/wss, with or without /api). */
function frontendUrl(raw) {
  const u = httpUrl(raw.includes('://') ? raw : `http://${raw}`, PROTOCOLS);
  u.protocol = u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:';
  u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/api$/, '') || '/';
  u.search = '';
  return u;
}

const check = (id, label, ok, message) => ({ id, label, ok, ...(message ? { message } : {}) });

/** The steps a connection passes, in order; later ones are null (not tried) after a failure. */
function verdict({ host, token, frontend, ws, bridge }) {
  const checks = [];
  checks.push(check('frontend', 'Web frontend reachable', frontend.ok, frontend.message));
  const live = ws.messages > 0;
  let liveMsg;
  if (ws.authFailed || (ws.opened && !live && ws.closed)) {
    liveMsg = token
      ? 'Zigbee2MQTT refused the token. Compare it with frontend.auth_token in configuration.yaml.'
      : 'Zigbee2MQTT asks for a token: frontend.auth_token is set in configuration.yaml. Enter that value as Frontend token.';
  } else if (!ws.tried) liveMsg = null;
  else if (!ws.opened) {
    liveMsg = frontend.ok
      ? `The Zigbee2MQTT page answers, but its live connection (WebSocket ${host}/api) does not. Behind a reverse proxy, allow WebSocket upgrades.`
      : `No live connection to ${host}.`;
  } else if (!live) liveMsg = 'Connected, but Zigbee2MQTT sent nothing in time. Is it starting up? Try again in a minute.';
  checks.push(check('live', 'Live connection and token', ws.tried ? live : null, liveMsg));
  const online = bridge.state === 'online';
  checks.push(check('bridge', 'Bridge online', live && bridge.state ? online : null,
    live && bridge.state && !online ? `The bridge reports "${bridge.state}": Zigbee2MQTT lost its MQTT broker or coordinator stick. Check its log.` : null));
  const c = coordinatorInfo(bridge.info);
  const coordOk = live && bridge.info ? Boolean(c.type) : null;
  checks.push(check('coordinator', 'Coordinator found', coordOk,
    coordOk === false ? 'Zigbee2MQTT did not report a coordinator. Check that the stick is plugged in and serial.port is right.' : null));

  const ok = live && online && Boolean(c.type);
  const version = bridge.info?.version ?? null;
  const details = Object.fromEntries(Object.entries({
    Zigbee2MQTT: version,
    Coordinator: c.type,
    Firmware: c.firmware,
    Channel: c.channel,
    'PAN ID': c.panId,
    'Devices paired': bridge.devices,
  }).filter(([, v]) => v != null));
  const firstFail = checks.find((x) => x.ok === false);
  const message = ok
    ? `Connected to Zigbee2MQTT${version ? ` ${version}` : ''} at ${host}. Coordinator ${c.type}${c.firmware ? ` (firmware ${c.firmware})` : ''}${c.channel != null ? ` on channel ${c.channel}` : ''}.`
    : firstFail?.message ?? `No answer from ${host} in time. Check the address and that the frontend is enabled.`;
  return { ok, message, checks, ...(Object.keys(details).length ? { details } : {}) };
}

/** GET on the frontend page: is something there, and is it Zigbee2MQTT? */
async function checkFrontend(url, { fetchImpl, timeoutMs }) {
  let error;
  const capture = (u, o) => fetchImpl(u, o).catch((e) => { error = e; throw e; });
  try {
    const res = await testFetch(url, { fetchImpl: capture, timeoutMs });
    if (looksLikeZ2M(res.text)) return { ok: true, reachable: true };
    return { ok: false, reachable: true, message: `Something answers at ${url.host} (HTTP ${res.status}), but it is not the Zigbee2MQTT page. Check the port: the frontend.port in configuration.yaml, or the port Docker publishes.` };
  } catch (err) {
    const code = error?.cause?.code ?? error?.code;
    if (code === 'ECONNREFUSED') {
      return { ok: false, reachable: false, message: `Nothing answers on ${url.host}. Either Zigbee2MQTT does not run there, or its frontend is off or on another port: set frontend.enabled: true in configuration.yaml and restart it.` };
    }
    return { ok: false, reachable: false, message: err instanceof TestError ? err.message : reason(error ?? err, url) };
  }
}

/**
 * Tests a Zigbee2MQTT address step by step: the frontend page over HTTP, then the WebSocket API (token), then the
 * bridge state and coordinator it reports. The token only goes into the WebSocket URL, never into messages.
 * @returns {Promise<{ ok: boolean, message: string, checks: object[], details?: object }>}
 */
export async function probeZigbee(url, token, { timeoutMs = 6_000, WebSocketImpl = globalThis.WebSocket, fetchImpl = fetch } = {}) {
  let wsUrl;
  let page;
  try {
    page = frontendUrl(url);
    wsUrl = z2mApiUrl(url, token);
  } catch (err) {
    return { ok: false, message: err instanceof TestError ? err.message : 'That is not a valid address.', checks: [] };
  }
  const host = page.host;
  const frontend = await checkFrontend(page, { fetchImpl, timeoutMs: Math.min(timeoutMs, 5_000) });
  const ws = { tried: false, opened: false, closed: false, authFailed: false, messages: 0 };
  const bridge = { state: null, info: null, devices: null };
  if (!frontend.reachable) return verdict({ host, token, frontend, ws, bridge });
  if (typeof WebSocketImpl !== 'function') {
    return { ok: false, message: 'This Node.js version has no built-in WebSocket. Use Node 22 or newer.', checks: [] };
  }

  ws.tried = true;
  await new Promise((resolve) => {
    let sock;
    const done = () => { clearTimeout(timer); try { sock?.close(); } catch { /* closed */ } resolve(); };
    const timer = setTimeout(done, timeoutMs);
    try { sock = new WebSocketImpl(wsUrl); } catch { done(); return; }
    sock.addEventListener('open', () => { ws.opened = true; });
    sock.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      ws.messages++;
      if (msg.topic === 'bridge/state') bridge.state = msg.payload?.state ?? msg.payload;
      if (msg.topic === 'bridge/info') bridge.info = msg.payload ?? {};
      if (msg.topic === 'bridge/devices' && Array.isArray(msg.payload)) bridge.devices = msg.payload.filter((d) => d?.type !== 'Coordinator').length;
      if (bridge.state && bridge.info && bridge.devices != null) done();
    });
    sock.addEventListener('error', () => done());
    sock.addEventListener('close', (ev) => {
      ws.closed = true;
      // Zigbee2MQTT closes the socket with 4401 when frontend.auth_token does not match.
      if (ev?.code === 4401) ws.authFailed = true;
      done();
    });
  });
  if (ws.messages > 0 && !frontend.ok) Object.assign(frontend, { ok: true, message: undefined });
  return verdict({ host, token, frontend, ws, bridge });
}

/** Discovery hit when host:port serves the Zigbee2MQTT page. */
async function identifyZ2M(host, port, { fetchImpl = fetch } = {}) {
  const url = `http://${host === '127.0.0.1' ? 'localhost' : host}:${port}`;
  const res = await testFetch(url, { fetchImpl, timeoutMs: 1_500 });
  return looksLikeZ2M(res.text) ? { label: `Zigbee2MQTT at ${host}:${port}`, values: { url } } : null;
}

/** @returns {import('./registry.js').Integration} */
export function zigbeeIntegration({ dataDir, probe = probeZigbee, scan = scanNetworks, networks = localNetworks }) {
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
    discover: {
      networks: () => networks(),
      run: (chosen) => scan({ networks: chosen, ports: DISCOVERY_PORTS, identify: identifyZ2M }),
    },
    status() {
      const st = client.status();
      if (st.connected && st.bridgeOnline) {
        const coord = st.coordinator ? ` · coordinator ${st.coordinator}${st.firmware ? ` (firmware ${st.firmware})` : ''}${st.channel != null ? `, channel ${st.channel}` : ''}` : '';
        return { status: 'ok', message: `${st.version ? `Zigbee2MQTT ${st.version}` : 'Connected'}${coord}` };
      }
      if (st.connected) return { status: 'warning', message: 'Connected, but the bridge reports offline: Zigbee2MQTT lost its MQTT broker or coordinator stick. Check its log.' };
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
