/** First-run API: public (no login) until the first admin exists. Contract: docs/api/integrations.md. */
export type FirstRunState =
  | { state: 'needed'; codeIssued: boolean }
  | { state: 'done' }
  | { state: 'unavailable'; message: string };

export type NewAdmin = { username: string; email: string; firstName: string; lastName: string; password: string };

/** A refused request with the server's machine-readable `code` and per-field messages. */
export class FirstRunError extends Error {
  status: number;
  code?: string;
  fields?: Record<string, string>;
  constructor(status: number, message: string, code?: string, fields?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const fields = json.fields && typeof json.fields === 'object' ? Object.fromEntries(Object.entries(json.fields).filter(([, v]) => typeof v === 'string')) as Record<string, string> : undefined;
    throw new FirstRunError(res.status, typeof json.error === 'string' ? json.error : res.statusText, json.code, fields);
  }
  return json as T;
}

export const firstRunApi = {
  /** Null when the server has no first-run API (an older server): sign in as before. */
  state: async (): Promise<FirstRunState | null> => {
    const res = await fetch('/api/setup/first-run', { cache: 'no-store' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Home HQ answered ${res.status}.`);
    return res.json();
  },
  checkCode: (code: string) => post<{ ok: true }>('/api/setup/first-run/code', { code }),
  createAdmin: (code: string, admin: NewAdmin) => post<{ username: string }>('/api/setup/first-run/admin', { code, ...admin }),
};

const HASH_KEY = 'setup-code=';

/** Takes a setup code from the address (`#setup-code=…`, set by start.ps1) and removes it from the address bar and history. */
export function takeCodeFromUrl(): string {
  const h = location.hash.slice(1);
  if (!h.startsWith(HASH_KEY)) return '';
  history.replaceState(null, '', location.pathname + location.search);
  return decodeURIComponent(h.slice(HASH_KEY.length));
}

/** The password rules of the Keycloak realm (length(10), notUsername, notEmail), for messages before sending. */
export function passwordProblem(a: Pick<NewAdmin, 'username' | 'email' | 'password'>): string | null {
  if (a.password.length < 10) return 'At least 10 characters.';
  if (a.password.length > 256) return 'At most 256 characters.';
  const p = a.password.toLowerCase();
  if (p === a.username.trim().toLowerCase() || p === a.email.trim().toLowerCase()) return 'Must differ from the username and the email.';
  return null;
}
