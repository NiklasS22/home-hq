import { keycloak } from './auth';

export class ApiError extends Error {
  status: number;
  /** Per-field messages the server sends with a 400 for invalid values. */
  fields?: Record<string, string>;
  /** Machine-readable error code from `{ error, code }`, e.g. `enrollment_paused`. */
  code?: string;
  constructor(status: number, message: string, fields?: Record<string, string>, code?: string) {
    super(message);
    this.status = status;
    this.fields = fields;
    this.code = code;
  }
}

/** Authenticated JSON request to the Home HQ API. Only the feature API clients call this. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const k = keycloak();
  await k.updateToken(30).catch(() => k.login());
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
      Authorization: `Bearer ${k.token}`,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText, fieldMessages(body.fields), typeof body.code === 'string' ? body.code : undefined);
  return body as T;
}

/** JSON write (POST, PUT, PATCH, DELETE) with an optional body. */
export function send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  return api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

/** A readable API resource for `usePoll`: a different `key` means different data and triggers a reload. */
export type Resource<T> = { readonly key: string; load(): Promise<T> };

export function resource<T>(path: string): Resource<T> {
  return { key: path, load: () => api<T>(path) };
}

export const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;

/** Keeps only string messages from an untrusted `fields` object. */
export function fieldMessages(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out = Object.fromEntries(Object.entries(v).filter(([, m]) => typeof m === 'string'));
  return Object.keys(out).length ? out : undefined;
}
