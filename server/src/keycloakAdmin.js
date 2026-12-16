// Keycloak admin REST client for the Maintenance > Users section.
// Signs in as the service account of the confidential client "home-hq-users" (client credentials). start.ps1
// creates that client with only the realm-management roles view-users and manage-users, and keeps its secret in .env.
// Keycloak does not let it map any realm-management role, so it cannot hand out Keycloak admin rights.

function upstream(status, message) {
  return Object.assign(new Error(message), { status, upstream: true });
}

export class KeycloakAdmin {
  /**
   * @param {object} o
   * @param {string} o.baseUrl   Keycloak address reachable from the API
   * @param {string} o.realm
   * @param {string} o.clientId
   * @param {string} o.clientSecret  empty = user management off
   */
  constructor({ baseUrl, realm, clientId = 'home-hq-users', clientSecret, fetchImpl = fetch }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.realm = realm;
    this.clientId = clientId;
    this.clientSecret = clientSecret ?? '';
    this.fetch = fetchImpl;
    this.token = null; // { value, exp, sub }
    this.rmId = null;
  }

  get configured() { return !!this.clientSecret; }

  async accessToken() {
    if (this.token && Date.now() < this.token.exp) return this.token;
    const res = await this.fetch(`${this.baseUrl}/realms/${encodeURIComponent(this.realm)}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      throw upstream(res.status, `service account login failed (${body.error ?? res.status}). Restart Home HQ with start.ps1 to set it up again.`);
    }
    let sub = null;
    try { sub = JSON.parse(Buffer.from(body.access_token.split('.')[1], 'base64url').toString()).sub ?? null; } catch { /* opaque token */ }
    this.token = { value: body.access_token, exp: Date.now() + Math.max(10, (body.expires_in ?? 60) - 30) * 1000, sub };
    return this.token;
  }

  async req(method, p, body) {
    const { value } = await this.accessToken();
    const res = await this.fetch(`${this.baseUrl}/admin/realms/${encodeURIComponent(this.realm)}${p}`, {
      method,
      headers: { Authorization: `Bearer ${value}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401) this.token = null;
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw upstream(res.status, `${method} ${p.split('?')[0].replace(/[0-9a-f-]{36}/gi, ':id')} returned ${res.status}${err.errorMessage || err.error ? ` (${err.errorMessage ?? err.error})` : ''}`);
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  static levelOf(realmRoles) {
    const names = new Set(realmRoles.map((r) => r.name));
    return names.has('admin') ? 'admin' : names.has('user') ? 'user' : 'none';
  }

  /** Internal id of the realm-management client, from this service account's own role mappings. */
  async realmManagementId() {
    if (this.rmId) return this.rmId;
    const { sub } = await this.accessToken();
    if (!sub) throw upstream(502, 'service account token has no subject');
    const m = await this.req('GET', `/users/${sub}/role-mappings`);
    const id = m?.clientMappings?.['realm-management']?.id;
    if (!id) throw upstream(502, 'service account has no realm-management roles; restart Home HQ with start.ps1 to repair it');
    this.rmId = id;
    return id;
  }

  /** Whether the user holds Keycloak user-admin roles (create-admin.ps1 grants them; this client cannot change them). */
  async isKeycloakAdmin(id) {
    const rm = await this.realmManagementId();
    const roles = (await this.req('GET', `/users/${id}/role-mappings/clients/${rm}`)) ?? [];
    return roles.length > 0;
  }

  /** Users of the realm (service accounts excluded) with their access level. */
  async listUsers() {
    const users = (await this.req('GET', '/users?max=200&briefRepresentation=true')) ?? [];
    const people = users.filter((u) => !u.username?.startsWith('service-account-'));
    return Promise.all(people.map(async (u) => {
      const [realmRoles, kcAdmin] = await Promise.all([this.req('GET', `/users/${u.id}/role-mappings/realm`), this.isKeycloakAdmin(u.id)]);
      return this.shape(u, realmRoles ?? [], kcAdmin);
    }));
  }

  shape(u, realmRoles, keycloakAdmin) {
    return {
      id: u.id, username: u.username, email: u.email ?? null,
      name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
      enabled: u.enabled !== false, createdAt: u.createdTimestamp ?? null,
      level: KeycloakAdmin.levelOf(realmRoles), keycloakAdmin,
    };
  }

  /** Whether any account (service accounts excluded) holds the realm role "admin". */
  async hasAdmin() {
    const users = (await this.req('GET', '/users?max=200&briefRepresentation=true')) ?? [];
    for (const u of users) {
      if (u.username?.startsWith('service-account-')) continue;
      const roles = (await this.req('GET', `/users/${u.id}/role-mappings/realm`)) ?? [];
      if (roles.some((r) => r.name === 'admin')) return true;
    }
    return false;
  }

  /**
   * Creates an enabled account with a permanent password and returns its id. The password goes to Keycloak in the
   * request body only.
   */
  async createUser({ username, email, firstName, lastName, password }) {
    await this.req('POST', '/users', {
      username, email, firstName, lastName, enabled: true, emailVerified: true,
      credentials: [{ type: 'password', value: password, temporary: false }],
    });
    const found = (await this.req('GET', `/users?username=${encodeURIComponent(username)}&exact=true&briefRepresentation=true`)) ?? [];
    const id = found.find((u) => u.username === username.toLowerCase())?.id;
    if (!id) throw upstream(502, 'the new account was created but could not be found again');
    return id;
  }

  async deleteUser(id) {
    await this.req('DELETE', `/users/${id}`);
  }

  /**
   * Sets the realm roles: none = neither "user" nor "admin" (the dashboard refuses the account), user = "user",
   * admin = "user" + "admin". Keycloak does not let a manage-users service account map or unmap realm-management roles,
   * so an account that holds them (from create-admin.ps1) is never lowered here: it could grant itself access again.
   */
  async setAccess(id, level) {
    const user = await this.req('GET', `/users/${id}`);
    if (!user || user.username?.startsWith('service-account-')) throw upstream(404, 'no such user');
    const kcAdmin = await this.isKeycloakAdmin(id);
    if (kcAdmin && level !== 'admin') {
      throw Object.assign(new Error(`${user.username} also manages users in Keycloak (from create-admin.ps1), so they could give themselves access again. `
        + `Remove their realm-management roles in the Keycloak admin console (Users > ${user.username} > Role mapping) first.`), { status: 409 });
    }
    const assigned = (await this.req('GET', `/users/${id}/role-mappings/realm`)) ?? [];
    const available = (await this.req('GET', `/users/${id}/role-mappings/realm/available`)) ?? [];
    const byName = new Map([...assigned, ...available].map((r) => [r.name, r]));
    const want = level === 'admin' ? ['user', 'admin'] : level === 'user' ? ['user'] : [];
    const add = want.filter((n) => !assigned.some((r) => r.name === n)).map((n) => byName.get(n));
    if (add.some((r) => !r)) throw upstream(502, 'realm roles "user" and "admin" not found');
    const remove = assigned.filter((r) => ['user', 'admin'].includes(r.name) && !want.includes(r.name));
    const strip = (r) => ({ id: r.id, name: r.name });

    if (add.length) await this.req('POST', `/users/${id}/role-mappings/realm`, add.map(strip));
    if (remove.length) await this.req('DELETE', `/users/${id}/role-mappings/realm`, remove.map(strip));
    return this.shape(user, (await this.req('GET', `/users/${id}/role-mappings/realm`)) ?? [], kcAdmin);
  }
}
