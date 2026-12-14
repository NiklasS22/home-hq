/**
 * MOCK DATA, to be integrated.
 * Placeholder device list for the Devices tab until Home Assistant,
 * Zigbee2MQTT and the router client list are wired up.
 */

export type DeviceKind = 'light' | 'sensor' | 'plug' | 'thermostat' | 'camera' | 'lock' | 'speaker' | 'tv' | 'hub' | 'network' | 'unknown';
export type Device = {
  id: string;
  name: string;
  kind: DeviceKind;
  room: string;
  integration: 'Zigbee' | 'Wi-Fi' | 'Matter' | 'Z-Wave' | 'Ethernet' | 'Bluetooth';
  status: 'online' | 'offline' | 'warning';
  state: string;          // human readable current state
  lastSeenMin: number | null; // null = never seen
  model?: { vendor: string; model: string; description: string } | null;
  battery?: number;       // percent
  signal?: number;        // 0..100
  ip?: string;
  note?: string;
};

export const devices: Device[] = [
  { id: 'l1', name: 'Living room ceiling', kind: 'light', room: 'Living room', integration: 'Zigbee', status: 'online', state: 'On · 70 %', lastSeenMin: 0, signal: 88 },
  { id: 'l2', name: 'Hallway strip', kind: 'light', room: 'Hallway', integration: 'Zigbee', status: 'online', state: 'Off', lastSeenMin: 1, signal: 72 },
  { id: 'l3', name: 'Bedroom lamp', kind: 'light', room: 'Bedroom', integration: 'Matter', status: 'online', state: 'On · 25 % warm', lastSeenMin: 0, signal: 81 },
  { id: 's1', name: 'Living room climate', kind: 'sensor', room: 'Living room', integration: 'Zigbee', status: 'online', state: '21.4 °C · 44 %', lastSeenMin: 2, battery: 78, signal: 90 },
  { id: 's2', name: 'Bathroom window', kind: 'sensor', room: 'Bathroom', integration: 'Zigbee', status: 'warning', state: 'Closed', lastSeenMin: 6, battery: 12, signal: 54, note: 'Battery low' },
  { id: 's3', name: 'Hallway motion', kind: 'sensor', room: 'Hallway', integration: 'Zigbee', status: 'online', state: 'No motion', lastSeenMin: 3, battery: 64, signal: 77 },
  { id: 't1', name: 'Living room thermostat', kind: 'thermostat', room: 'Living room', integration: 'Z-Wave', status: 'online', state: 'Heating to 22 °C', lastSeenMin: 1, battery: 91, signal: 69 },
  { id: 'p1', name: 'Kitchen plug', kind: 'plug', room: 'Kitchen', integration: 'Zigbee', status: 'offline', state: 'Unreachable', lastSeenMin: 47, signal: 0, note: 'No response to ping' },
  { id: 'p2', name: 'Desk plug', kind: 'plug', room: 'Office', integration: 'Wi-Fi', status: 'online', state: 'On · 142 W', lastSeenMin: 0, signal: 66, ip: '192.168.30.21' },
  { id: 'c1', name: 'Front door cam', kind: 'camera', room: 'Outside', integration: 'Wi-Fi', status: 'online', state: 'Recording', lastSeenMin: 0, signal: 58, ip: '192.168.30.12' },
  { id: 'c2', name: 'Garage cam', kind: 'camera', room: 'Garage', integration: 'Ethernet', status: 'warning', state: 'Stream down', lastSeenMin: 24, ip: '192.168.30.14', note: 'Blocked outbound connection, see Monitoring' },
  { id: 'k1', name: 'Front door lock', kind: 'lock', room: 'Hallway', integration: 'Matter', status: 'online', state: 'Locked', lastSeenMin: 4, battery: 55, signal: 74 },
  { id: 'sp1', name: 'Kitchen speaker', kind: 'speaker', room: 'Kitchen', integration: 'Wi-Fi', status: 'online', state: 'Idle', lastSeenMin: 1, signal: 80, ip: '192.168.1.140' },
  { id: 'tv1', name: 'Living room TV', kind: 'tv', room: 'Living room', integration: 'Ethernet', status: 'online', state: 'Standby', lastSeenMin: 2, ip: '192.168.1.150' },
  { id: 'h1', name: 'Zigbee coordinator', kind: 'hub', room: 'Office', integration: 'Ethernet', status: 'online', state: '31 devices paired', lastSeenMin: 0, ip: '192.168.1.30' },
  { id: 'n1', name: 'Router', kind: 'network', room: 'Office', integration: 'Ethernet', status: 'online', state: '37 clients', lastSeenMin: 0, ip: '192.168.1.1' },
  { id: 'n2', name: 'Access point upstairs', kind: 'network', room: 'Bedroom', integration: 'Ethernet', status: 'online', state: '14 clients', lastSeenMin: 0, ip: '192.168.1.3' },
  { id: 'u1', name: 'ESP_9A1107', kind: 'unknown', room: 'Unassigned', integration: 'Wi-Fi', status: 'warning', state: 'Unknown device', lastSeenMin: 37, signal: 49, ip: '192.168.30.88', note: 'Joined Home-IoT, not in known list' },
];
