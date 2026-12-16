import Keycloak from 'keycloak-js';

export type AppConfig = { keycloakUrl: string; realm: string; clientId: string };

let kc: Keycloak | null = null;
let appCfg: AppConfig | null = null;

export function config(): AppConfig {
  if (!appCfg) throw new Error('auth not initialised');
  return appCfg;
}

/** Login name to prefill on the next login page (after the first-run page created the account). */
const HINT_KEY = 'hq.loginHint';
export function setLoginHint(username: string) {
  try { sessionStorage.setItem(HINT_KEY, username); } catch { /* storage blocked */ }
}

export async function initAuth(): Promise<Keycloak> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`Could not load /api/config (${res.status}). Is the API running?`);
  const cfg: AppConfig = await res.json();
  appCfg = cfg;
  kc = new Keycloak({ url: cfg.keycloakUrl, realm: cfg.realm, clientId: cfg.clientId });
  let hint: string | null = null;
  try { hint = sessionStorage.getItem(HINT_KEY); sessionStorage.removeItem(HINT_KEY); } catch { /* storage blocked */ }
  const authenticated = await kc.init({
    ...(hint ? {} : { onLoad: 'login-required' as const }),
    pkceMethod: 'S256',
    checkLoginIframe: false,
    responseMode: 'query',
  });
  if (!authenticated) {
    await kc.login(hint ? { loginHint: hint } : undefined);
    return new Promise<never>(() => {}); // the browser is leaving for the login page
  }
  // Keep the session fresh while the tab is open.
  setInterval(() => kc?.updateToken(60).catch(() => kc?.login()), 30_000);
  return kc;
}

export function keycloak(): Keycloak {
  if (!kc) throw new Error('auth not initialised');
  return kc;
}
