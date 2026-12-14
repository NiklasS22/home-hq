/**
 * MOCK DATA.
 * Router placeholders for the Monitoring tab's "Router (coming soon)" section until the router is connected.
 * Times are offsets in minutes before "now" so the page always looks current.
 */

export type Level = 'debug' | 'info' | 'warn' | 'error';

export type LogLine = { minAgo: number; source: string; level: Level; msg: string };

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

export const wan = { status: 'online' as const, ip: '84.153.xx.xx', down: 248.6, up: 41.2, latencyMs: 11, uptimeH: 4.0, clients: 37 };
