import { resource } from '../../lib/http';
import type { ServicesData } from './types';

export const servicesApi = {
  list: resource<ServicesData>('/api/services'),
};
