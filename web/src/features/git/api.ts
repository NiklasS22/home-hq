import { resource } from '../../lib/http';
import type { GitData } from './types';

export const gitApi = {
  flow: resource<GitData>('/api/git'),
};
