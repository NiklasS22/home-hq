import { api, resource, send } from '../../lib/http';
import type { FileEntry } from './types';

export type FileTree = { root: string; files: FileEntry[] };
export type FileContent = { path: string; content: string; mtime: number; size: number };
export type FileSaved = { path: string; mtime: number; size: number };

export const filesApi = {
  tree: resource<FileTree>('/api/files/tree'),
  read: (path: string) => api<FileContent>(`/api/files/content?path=${encodeURIComponent(path)}`),
  /** Without `baseMtime` the write overwrites changes made on disk since the file was opened. */
  write: (body: { path: string; content: string; baseMtime?: number }) => send<FileSaved>('PUT', '/api/files/content', body),
};
