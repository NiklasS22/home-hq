import { resource } from '../../lib/http';
import type { HealthData, LogsData, RouterData, RouterLogData, SecurityData, ZigbeeMonitorData } from './types';

export const monitoringApi = {
  health: resource<HealthData>('/api/monitoring/health'),
  zigbee: resource<ZigbeeMonitorData>('/api/monitoring/zigbee'),
  security: resource<SecurityData>('/api/monitoring/security'),
  logs: (params: URLSearchParams) => resource<LogsData>(`/api/monitoring/logs?${params}`),
  router: resource<RouterData>('/api/monitoring/router'),
  routerLog: (params: URLSearchParams) => resource<RouterLogData>(`/api/monitoring/router/log?${params}`),
};
