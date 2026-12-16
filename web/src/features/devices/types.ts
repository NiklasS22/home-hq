import type { Device } from './mock';

export type ZigbeeStatus = { configured: boolean; connected: boolean; bridgeOnline: boolean; error: string | null; version: string | null; coordinator: string | null; firmware?: string | null; channel?: number | null };
export type PairingEvent = { at: number; type: 'device_joined' | 'device_interview' | 'device_announce'; data: { friendly_name: string; ieee_address: string; status?: 'started' | 'successful' | 'failed'; supported?: boolean; definition?: { model: string; vendor: string; description: string } | null } };
export type DevicesData = { zigbee: ZigbeeStatus; devices: Device[]; pairing: { enabled: boolean; endsAt: number | null } };
export type PairingData = { zigbee: ZigbeeStatus; enabled: boolean; endsAt: number | null; events: PairingEvent[]; devices: Device[] };
