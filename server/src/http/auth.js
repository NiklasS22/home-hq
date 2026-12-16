// Keycloak access-token check for /api routes. Accounts need the realm role "user" or "admin" (self-registered
// accounts have neither until an admin grants one).
import { createRemoteJWKSet, jwtVerify } from 'jose';

const TOKEN_ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];
const ACCESS_ROLES = ['user', 'admin'];

export function requireRole(role) {
  return (req, res, next) =>
    req.user?.roles.includes(role) ? next() : res.status(403).json({ error: `requires the "${role}" role` });
}

export function requireAccess(req, res, next) {
  if (req.user.roles.some((r) => ACCESS_ROLES.includes(r))) return next();
  res.status(403).json({ error: 'Your account has no access yet. Ask an admin to give it the "user" role.', code: 'no_access' });
}

/**
 * @param {object} o
 * @param {string} o.keycloakPublicUrl issuer base as the browser sees it
 * @param {string} o.keycloakInternalUrl Keycloak address reachable from the API (for the signing keys)
 * @param {string} o.realm
 * @param {string} o.clientId
 */
export function keycloakAuth({ keycloakPublicUrl, keycloakInternalUrl, realm, clientId }) {
  const issuer = `${keycloakPublicUrl}/realms/${realm}`;
  const jwks = createRemoteJWKSet(new URL(`${keycloakInternalUrl}/realms/${realm}/protocol/openid-connect/certs`));

  async function requireAuth(req, res, next) {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'missing token' });
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer, algorithms: TOKEN_ALGORITHMS });
      if (payload.azp !== clientId) return res.status(401).json({ error: 'wrong client' });
      // ID tokens carry the same azp; they end up in logout URLs (id_token_hint), so only access tokens are accepted.
      if (payload.typ !== 'Bearer') return res.status(401).json({ error: 'not an access token' });
      req.user = {
        id: payload.sub,
        username: payload.preferred_username,
        name: payload.name ?? payload.preferred_username,
        email: payload.email,
        roles: payload.realm_access?.roles ?? [],
      };
      next();
    } catch (err) {
      res.status(401).json({ error: 'invalid token', detail: err.code ?? 'ERR_INVALID_TOKEN' });
    }
  }

  return { issuer, requireAuth };
}
