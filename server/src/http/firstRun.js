// First-run onboarding, reachable without a login: while no admin exists, the owner proves with the one-time setup
// code (printed by start.ps1) that they run this Home HQ, and creates the first admin account.
// Security: the code is checked before anything else is looked at, failures are rate-limited per client and overall,
// the flow is closed for good once an admin exists, and neither the code nor the password is ever logged.
import express from 'express';

const WINDOW_MS = 15 * 60_000;

/** Failed attempts in a sliding window, per client address and overall. */
export class AttemptLimiter {
  /**
   * @param {object} [o]
   * @param {number} [o.perClient] failures one address may make per window
   * @param {number} [o.overall] failures all addresses together may make per window
   * @param {number} [o.windowMs]
   * @param {() => number} [o.now]
   */
  constructor({ perClient = 5, overall = 20, windowMs = WINDOW_MS, now = Date.now } = {}) {
    Object.assign(this, { perClient, overall, windowMs, now });
    this.byClient = new Map();
    this.all = [];
  }

  prune(list) {
    const from = this.now() - this.windowMs;
    while (list.length && list[0] <= from) list.shift();
    return list;
  }

  /** Seconds until `client` may try again; 0 when it may try now. */
  retryAfter(client) {
    const wait = (list, max) => (this.prune(list).length >= max ? list[list.length - max] + this.windowMs - this.now() : 0);
    const ms = Math.max(wait(this.all, this.overall), wait(this.byClient.get(client) ?? [], this.perClient));
    return ms > 0 ? Math.ceil(ms / 1000) : 0;
  }

  fail(client) {
    const t = this.now();
    this.all.push(t);
    let list = this.byClient.get(client);
    if (!list) {
      // Bounded memory: drop clients without recent failures; the overall limit still applies to everyone.
      if (this.byClient.size >= 1000) for (const [k, l] of this.byClient) if (!this.prune(l).length) this.byClient.delete(k);
      if (this.byClient.size >= 1000) return;
      list = [];
      this.byClient.set(client, list);
    }
    list.push(t);
  }
}

const USERNAME = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Per-field problems with a new admin account, mirroring the realm's password policy. */
export function checkAdminFields(b) {
  const fields = {};
  const username = typeof b.username === 'string' ? b.username.trim().toLowerCase() : '';
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  const firstName = typeof b.firstName === 'string' ? b.firstName.trim() : '';
  const lastName = typeof b.lastName === 'string' ? b.lastName.trim() : '';
  const password = typeof b.password === 'string' ? b.password : '';
  if (!USERNAME.test(username)) fields.username = '3 to 64 characters: lowercase letters, digits and . _ -, starting with a letter or digit.';
  if (email.length > 254 || !EMAIL.test(email)) fields.email = 'Enter an email address like name@example.com.';
  if (!firstName || firstName.length > 100 || CONTROL.test(firstName)) fields.firstName = 'Enter your first name (up to 100 characters).';
  if (!lastName || lastName.length > 100 || CONTROL.test(lastName)) fields.lastName = 'Enter your last name (up to 100 characters).';
  if (password.length < 10 || password.length > 256) fields.password = 'Use 10 to 256 characters.';
  else if (password.toLowerCase() === username || password.toLowerCase() === email.toLowerCase()) fields.password = 'The password must differ from the username and the email.';
  return { fields, values: { username, email, firstName, lastName, password } };
}

/**
 * @param {object} deps
 * @param {import('../firstRun.js').FirstRunStore} deps.store
 * @param {{ configured: boolean, hasAdmin(): Promise<boolean>, createUser(u: object): Promise<string>,
 *   setAccess(id: string, level: string): Promise<unknown>, deleteUser(id: string): Promise<void> }} deps.users
 * @param {AttemptLimiter} [deps.limiter]
 * @param {Pick<Console, 'log' | 'warn'>} [deps.log]
 */
export function firstRunRouter({ store, users, limiter = new AttemptLimiter(), log = console }) {
  const r = express.Router();
  let adminCheck = null; // { at, promise } so unauthenticated polling cannot flood Keycloak
  let busy = false;

  /** 'done' (an admin exists: closed for good), 'needed', or 'unavailable' when Keycloak cannot be asked. */
  async function state({ fresh = false } = {}) {
    if (await store.completed()) return { state: 'done' };
    if (!users.configured) {
      return { state: 'unavailable', message: 'User management is not set up. Start Home HQ again (Start Home HQ on the desktop or start.ps1); it sets it up.' };
    }
    if (fresh || !adminCheck || Date.now() - adminCheck.at > 10_000) {
      adminCheck = { at: Date.now(), promise: users.hasAdmin() };
      adminCheck.promise.catch(() => { adminCheck = null; });
    }
    let hasAdmin;
    try { hasAdmin = await adminCheck.promise; } catch {
      return { state: 'unavailable', message: 'The login server (Keycloak) does not answer. Wait a minute and reload; if it stays like this, run Diagnose in the Home HQ launcher.' };
    }
    if (hasAdmin) {
      await store.complete();
      return { state: 'done' };
    }
    return { state: 'needed', codeIssued: await store.hasCode() };
  }

  const client = (req) => req.socket.remoteAddress ?? 'unknown';
  const body = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
  const refuse = (res, status, code, error, extra = {}) => res.status(status).json({ error, code, ...extra });

  /** Closed, rate-limited and code checks shared by both writes; returns false when it has answered. */
  async function admit(req, res) {
    if (await store.completed()) return refuse(res, 410, 'done', 'Home HQ already has an admin. Sign in instead.'), false;
    const wait = limiter.retryAfter(client(req));
    if (wait) {
      res.set('Retry-After', String(wait));
      return refuse(res, 429, 'rate_limited', `Too many wrong setup codes. Try again in ${Math.ceil(wait / 60)} minute(s).`, { retryAfter: wait }), false;
    }
    if (!(await store.matches(body(req).code))) {
      limiter.fail(client(req));
      log.warn(`[first-run] wrong setup code from ${client(req)}`);
      return refuse(res, 401, 'bad_code', 'That setup code is not valid. Use the newest code from the Home HQ start window, or get a new one with New setup code in the Home HQ launcher.'), false;
    }
    return true;
  }

  r.get('/', async (_req, res, next) => {
    try { res.set('Cache-Control', 'no-store').json(await state()); } catch (e) { next(e); }
  });

  r.post('/code', async (req, res, next) => {
    try {
      if (!(await admit(req, res))) return;
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  r.post('/admin', async (req, res, next) => {
    try {
      if (!(await admit(req, res))) return;
      const { fields, values } = checkAdminFields(body(req));
      if (Object.keys(fields).length) return refuse(res, 400, 'invalid', 'Some fields need attention.', { fields });
      if (busy) return refuse(res, 409, 'busy', 'An account is being created right now. Wait a moment and reload.');
      busy = true;
      try {
        const now = await state({ fresh: true });
        if (now.state === 'done') return refuse(res, 410, 'done', 'Home HQ already has an admin. Sign in instead.');
        if (now.state !== 'needed') return refuse(res, 503, 'unavailable', now.message);

        let id;
        try {
          id = await users.createUser(values);
        } catch (e) {
          if (e.status === 409) return refuse(res, 409, 'taken', 'An account with this username or email already exists. Choose another one.');
          if (e.status === 400) {
            const pw = /password/i.test(e.message);
            return refuse(res, 400, 'invalid', pw ? 'Keycloak refused the password.' : 'Keycloak refused the account.',
              { fields: pw ? { password: 'Keycloak refused this password (its policy: at least 10 characters, not the username or email).' } : {} });
          }
          log.warn(`[first-run] creating the admin failed: ${e.message}`);
          return refuse(res, 502, 'upstream', 'The login server (Keycloak) did not create the account. Try again in a moment.');
        }
        try {
          await users.setAccess(id, 'admin');
        } catch (e) {
          log.warn(`[first-run] granting admin failed, removing the new account again: ${e.message}`);
          await users.deleteUser(id).catch(() => {});
          return refuse(res, 502, 'upstream', 'The account could not be made an admin. Nothing was kept; try again in a moment.');
        }
        await store.complete();
        adminCheck = null;
        log.log(`[first-run] created the first admin account "${values.username}"; first-run setup is now closed`);
        res.status(201).json({ username: values.username });
      } finally {
        busy = false;
      }
    } catch (e) { next(e); }
  });

  return r;
}
