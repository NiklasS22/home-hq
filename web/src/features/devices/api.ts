import { api, resource, send } from '../../lib/http';
import type { DeviceKind } from './mock';
import type { DevicesData, PairingData } from './types';

export const devicesApi = {
  list: resource<DevicesData>('/api/devices'),
  register: (ieee: string, body: { name: string; room: string; kind: DeviceKind }) =>
    send<unknown>('PUT', `/api/devices/${encodeURIComponent(ieee)}`, body),
  /** Pairing events newer than `since` (epoch ms). */
  pairing: (since: number) => api<PairingData>(`/api/devices/pairing?since=${since}`),
  /** Lets new devices join for `seconds`; 0 closes pairing. */
  permitJoin: (seconds: number) => send<{ now: number; seconds: number }>('POST', '/api/devices/pairing', { seconds }),
};
