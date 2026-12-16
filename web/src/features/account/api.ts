import { api } from '../../lib/http';

export type Me = { isAdmin?: boolean };

export const accountApi = {
  me: () => api<Me>('/api/me'),
};
