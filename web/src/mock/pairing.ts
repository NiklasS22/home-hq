/**
 * MOCK DATA, to be integrated.
 * Simulated pairing for the "Register device" wizard. Later this becomes
 * Zigbee2MQTT's permit_join + device_joined/interview events over MQTT,
 * and Home Assistant / router lookups for Wi-Fi and Matter devices.
 */
import type { Device, DeviceKind } from './devices';

export type Protocol = 'Zigbee' | 'Wi-Fi' | 'Matter' | 'Z-Wave';
export type Discovered = { ieee?: string; ip?: string; vendor: string; model: string; description: string; kind: DeviceKind; battery?: number; signal: number };

const ZIGBEE_POOL: Omit<Discovered, 'ieee' | 'signal'>[] = [
  { vendor: 'Aqara', model: 'MCCGQ11LM', description: 'Door and window contact sensor', kind: 'sensor', battery: 100 },
  { vendor: 'IKEA', model: 'LED2201G8', description: 'TRADFRI bulb E27, white spectrum', kind: 'light' },
  { vendor: 'Sonoff', model: 'SNZB-02D', description: 'Temperature and humidity sensor with display', kind: 'sensor', battery: 100 },
  { vendor: 'Philips', model: '9290012607', description: 'Hue motion sensor', kind: 'sensor', battery: 100 },
  { vendor: 'Nous', model: 'A1Z', description: 'Smart plug with power monitoring', kind: 'plug' },
  { vendor: 'Danfoss', model: '014G2461', description: 'Ally radiator thermostat', kind: 'thermostat', battery: 100 },
];

const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('');

/** Pretend a device joined after a few seconds. */
export function simulateJoin(protocol: Protocol): Promise<Discovered> {
  const pick = ZIGBEE_POOL[Math.floor(Math.random() * ZIGBEE_POOL.length)];
  const delay = 4000 + Math.random() * 4000;
  return new Promise((resolve) => setTimeout(() => resolve({
    ...pick,
    ieee: protocol === 'Zigbee' ? `0x${hex(8)}` : undefined,
    signal: 55 + Math.floor(Math.random() * 40),
  }), delay));
}

/** Pretend we looked up a Wi-Fi / Matter / Z-Wave device. */
export function simulateLookup(protocol: Protocol, address: string): Promise<Discovered> {
  return new Promise((resolve) => setTimeout(() => resolve({
    vendor: protocol === 'Matter' ? 'Eve' : protocol === 'Z-Wave' ? 'Fibaro' : 'Shelly',
    model: protocol === 'Matter' ? 'Energy' : protocol === 'Z-Wave' ? 'FGMS-001' : 'Plus 1PM',
    description: protocol === 'Matter' ? 'Matter smart plug' : protocol === 'Z-Wave' ? 'Z-Wave motion sensor' : 'Wi-Fi relay with power metering',
    kind: protocol === 'Z-Wave' ? 'sensor' : 'plug',
    ip: protocol === 'Wi-Fi' ? address : undefined,
    signal: 70,
  }), 1800));
}

const KEY = 'homehq.mock.registeredDevices';
export function loadRegistered(): Device[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Device[]; } catch { return []; }
}
export function saveRegistered(list: Device[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
}
