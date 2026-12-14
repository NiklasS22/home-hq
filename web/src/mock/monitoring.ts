/**
 * MOCK DATA, to be integrated.
 * Placeholder content for the Monitoring tab until real sources are wired up
 * (service health checks, log shipping, router syslog, Keycloak events).
 * Times are offsets in minutes before "now" so the page always looks current.
 */

export type Level = 'debug' | 'info' | 'warn' | 'error';
export type Severity = 'low' | 'medium' | 'high' | 'critical';

export type ServiceHealth = {
  name: string;
  kind: string;
  status: 'up' | 'degraded' | 'down';
  uptime: number;          // percent over 7 days
  latencyMs: number | null;
  checkedMinAgo: number;
  history: ('up' | 'degraded' | 'down')[]; // last 24 hourly checks, oldest first
  note?: string;
};

export type LogLine = { minAgo: number; source: string; level: Level; msg: string };
export type SecurityEvent = { minAgo: number; source: string; severity: Severity; title: string; detail: string; ip?: string };

const up24 = (): ServiceHealth['history'] => Array.from({ length: 24 }, () => 'up');
const withBlips = (blips: Record<number, 'degraded' | 'down'>) => up24().map((s, i) => blips[i] ?? s);

export const services: ServiceHealth[] = [
  { name: 'Home Assistant', kind: 'Automation', status: 'up', uptime: 99.98, latencyMs: 42, checkedMinAgo: 1, history: up24() },
  { name: 'Keycloak', kind: 'Auth', status: 'up', uptime: 99.9, latencyMs: 88, checkedMinAgo: 1, history: withBlips({ 9: 'degraded' }) },
  { name: 'Home HQ API', kind: 'Dashboard', status: 'up', uptime: 100, latencyMs: 12, checkedMinAgo: 0, history: up24() },
  { name: 'Node-RED', kind: 'Automation', status: 'degraded', uptime: 97.4, latencyMs: 640, checkedMinAgo: 2, history: withBlips({ 19: 'degraded', 21: 'degraded', 23: 'degraded' }), note: 'Slow responses since 16:00' },
  { name: 'Zigbee2MQTT', kind: 'Bridge', status: 'up', uptime: 99.7, latencyMs: 31, checkedMinAgo: 1, history: withBlips({ 4: 'down' }) },
  { name: 'Mosquitto MQTT', kind: 'Broker', status: 'up', uptime: 100, latencyMs: 3, checkedMinAgo: 1, history: up24() },
  { name: 'Frigate NVR', kind: 'Cameras', status: 'down', uptime: 91.2, latencyMs: null, checkedMinAgo: 1, history: withBlips({ 22: 'down', 23: 'down' }), note: 'Connection refused on :5000' },
  { name: 'Pi-hole', kind: 'DNS', status: 'up', uptime: 99.99, latencyMs: 6, checkedMinAgo: 1, history: up24() },
  { name: 'Router (UniFi)', kind: 'Network', status: 'up', uptime: 100, latencyMs: 2, checkedMinAgo: 0, history: up24() },
];

export const securityEvents: SecurityEvent[] = [
  { minAgo: 4, source: 'Router firewall', severity: 'high', title: 'Port scan blocked', detail: '143 SYN packets to 22, 23, 3389, 8080 in 10 s', ip: '185.220.101.47' },
  { minAgo: 18, source: 'Keycloak', severity: 'medium', title: 'Repeated failed logins', detail: '5 failed password attempts for user "admin"', ip: '192.168.1.84' },
  { minAgo: 37, source: 'Router', severity: 'medium', title: 'Unknown device joined Wi-Fi', detail: 'MAC 3c:22:fb:9a:11:07 on "Home-IoT", hostname "ESP_9A1107"' },
  { minAgo: 52, source: 'Pi-hole', severity: 'low', title: 'Blocked tracking domain burst', detail: 'Living room TV queried telemetry.samsung.com 412 times' },
  { minAgo: 96, source: 'Keycloak', severity: 'low', title: 'New user registered', detail: 'Self-registration: "guest-anna"' },
  { minAgo: 180, source: 'Router firewall', severity: 'critical', title: 'Outbound connection to known C2 IP blocked', detail: 'Camera "Garage cam" tried 45.137.21.9:4444 (threat list match)', ip: '45.137.21.9' },
  { minAgo: 410, source: 'SSH', severity: 'low', title: 'SSH login', detail: 'Key login for "nikla" on fridge1' , ip: '192.168.1.20' },
];

export const routerLog: LogLine[] = [
  { minAgo: 1, source: 'dhcpd', level: 'info', msg: 'DHCPACK 192.168.1.112 to 7c:2f:80:1e:44:af (Pixel-8) via br0' },
  { minAgo: 3, source: 'firewall', level: 'warn', msg: 'DROP IN=eth0 SRC=185.220.101.47 DST=WAN PROTO=TCP DPT=22' },
  { minAgo: 4, source: 'firewall', level: 'warn', msg: 'DROP IN=eth0 SRC=185.220.101.47 DST=WAN PROTO=TCP DPT=3389' },
  { minAgo: 9, source: 'wifi', level: 'info', msg: 'Home-5G: 5c:cf:7f:0a:2b:91 associated, RSSI -61 dBm' },
  { minAgo: 14, source: 'wan', level: 'info', msg: 'WAN latency 11 ms, jitter 1.2 ms, loss 0 %' },
  { minAgo: 37, source: 'wifi', level: 'warn', msg: 'Home-IoT: new client 3c:22:fb:9a:11:07 (ESP_9A1107) not in known list' },
  { minAgo: 58, source: 'dnsmasq', level: 'info', msg: 'upstream 192.168.1.5 (Pi-hole) responding' },
  { minAgo: 180, source: 'firewall', level: 'error', msg: 'BLOCK OUT SRC=192.168.30.14 DST=45.137.21.9 DPT=4444 (threat list)' },
  { minAgo: 240, source: 'wan', level: 'warn', msg: 'PPPoE session renegotiated, new IP 84.153.xx.xx' },
  { minAgo: 600, source: 'system', level: 'info', msg: 'Firmware 4.0.21 up to date' },
];

export const serviceLog: LogLine[] = [
  { minAgo: 0, source: 'Home HQ API', level: 'info', msg: 'GET /api/agents 200 4ms' },
  { minAgo: 1, source: 'Frigate NVR', level: 'error', msg: 'healthcheck failed: connect ECONNREFUSED 192.168.1.20:5000' },
  { minAgo: 2, source: 'Node-RED', level: 'warn', msg: 'flow "Morning routine" took 5.8s (threshold 2s)' },
  { minAgo: 3, source: 'Home Assistant', level: 'info', msg: 'automation.hallway_motion_light triggered by binary_sensor.hallway_motion' },
  { minAgo: 5, source: 'Zigbee2MQTT', level: 'info', msg: 'MQTT publish: zigbee2mqtt/living_room_temp {"temperature":21.4,"humidity":44}' },
  { minAgo: 6, source: 'Home Assistant', level: 'warn', msg: 'sensor.bathroom_window battery low (12 %)' },
  { minAgo: 11, source: 'Mosquitto MQTT', level: 'debug', msg: 'Client zigbee2mqtt keepalive ok' },
  { minAgo: 18, source: 'Keycloak', level: 'warn', msg: 'type=LOGIN_ERROR realm=home error=invalid_user_credentials username=admin' },
  { minAgo: 24, source: 'Frigate NVR', level: 'error', msg: 'ffmpeg for garage_cam exited with code 1' },
  { minAgo: 33, source: 'Home Assistant', level: 'info', msg: 'scene.evening activated' },
  { minAgo: 47, source: 'Zigbee2MQTT', level: 'warn', msg: 'Device "Kitchen plug" did not respond to ping' },
  { minAgo: 75, source: 'Pi-hole', level: 'info', msg: 'Gravity list updated: 182,431 domains' },
  { minAgo: 96, source: 'Keycloak', level: 'info', msg: 'type=REGISTER realm=home username=guest-anna' },
];

export const wan = { status: 'online' as const, ip: '84.153.xx.xx', down: 248.6, up: 41.2, latencyMs: 11, uptimeH: 4.0, clients: 37 };
