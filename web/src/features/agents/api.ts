import { resource } from '../../lib/http';
import type { AgentsData } from './types';

export const agentsApi = {
  list: resource<AgentsData>('/api/agents'),
};
