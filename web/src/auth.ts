import Keycloak from 'keycloak-js';

export type AppConfig = { keycloakUrl: string; realm: string; clientId: string };

let kc: Keycloak | null = null;
let appCfg: AppConfig | null = null;

export function config(): AppConfig {
  if (!appCfg) throw new Error('auth not initialised');
  return appCfg;
}

export async function initAuth(): Promise<Keycloak> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`Could not load /api/config (${res.status}). Is the API running?`);
  const cfg: AppConfig = await res.json();
  appCfg = cfg;
  kc = new Keycloak({ url: cfg.keycloakUrl, realm: cfg.realm, clientId: cfg.clientId });
  await kc.init({
    onLoad: 'login-required',
    pkceMethod: 'S256',
    checkLoginIframe: false,
    responseMode: 'query',
  });
  // Keep the session fresh while the tab is open.
  setInterval(() => kc?.updateToken(60).catch(() => kc?.login()), 30_000);
  return kc;
}

export function keycloak(): Keycloak {
  if (!kc) throw new Error('auth not initialised');
  return kc;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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
  if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText);
  return body as T;
}
