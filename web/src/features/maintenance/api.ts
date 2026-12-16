import { api, resource, send } from '../../lib/http';
import type { AccessLevel, MaintenanceActionId, MaintenanceData, ManagedUser, UpdateInfo, UsersData } from './types';

export const maintenanceApi = {
  status: resource<MaintenanceData>('/api/admin/maintenance'),
  checkVersion: () => send<unknown>('POST', '/api/admin/version/check'),
  run: (id: MaintenanceActionId) => send<unknown>('POST', `/api/admin/actions/${id}`),
  users: resource<UsersData>('/api/admin/users'),
  setAccess: (userId: string, level: AccessLevel) => send<ManagedUser>('POST', `/api/admin/users/${userId}/access`, { level }),
  update: () => api<UpdateInfo>('/api/admin/update'),
  restart: (pull: boolean) => send<unknown>('POST', '/api/admin/restart', { pull }),
  /** Unauthenticated: answers while Keycloak or the token refresh is still down during a restart. */
  health: () => fetch('/api/health').then((r) => r.json() as Promise<{ startedAt?: string }>),
};
