// Field schema shared by every integration: validates values for the settings store and shapes them for the API.

export const FIELD_TYPES = ['text', 'url', 'secret', 'number', 'select', 'boolean', 'host'];
const MAX_TEXT = 2000;
// Hostname (RFC 1123 labels), IPv4 or bracket-less IPv6.
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV6 = /^[0-9a-f:.]{2,45}$/i;

export function isHost(v) {
  return typeof v === 'string' && (HOST.test(v) || (v.includes(':') && IPV6.test(v)));
}

export function invalid(message, fields = {}) {
  return Object.assign(new Error(message), { status: 400, fields });
}

/** Checks one value against its field; returns the normalised value or throws a message. */
function check(field, v, protocols) {
  switch (field.type) {
    case 'boolean':
      if (typeof v !== 'boolean') throw 'must be true or false';
      return v;
    case 'number': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) throw 'must be a number';
      if (field.min != null && n < field.min) throw `must be at least ${field.min}`;
      if (field.max != null && n > field.max) throw `must be at most ${field.max}`;
      return n;
    }
    case 'select':
      if (!field.options?.some((o) => o.value === v)) throw 'is not one of the options';
      return v;
    default: {
      if (typeof v !== 'string') throw 'must be text';
      const s = field.type === 'secret' ? v : v.trim();
      if (s.length > MAX_TEXT) throw `must be at most ${MAX_TEXT} characters`;
      if (/[\0\r\n]/.test(s) && field.type !== 'text') throw 'must be one line';
      if (field.type === 'host' && s && !isHost(s)) throw 'must be a host name or IP address';
      if (field.type === 'url' && s) {
        let u;
        try { u = new URL(s); } catch { throw 'must be a full address such as http://192.168.1.30:8080'; }
        const allowed = field.protocols ?? protocols;
        if (!allowed.includes(u.protocol)) throw `must start with ${allowed.map((p) => `${p}//`).join(' or ')}`;
        if (u.username || u.password) throw 'must not contain a user name or password';
      }
      if (field.pattern && s && !new RegExp(field.pattern).test(s)) throw field.patternHelp ?? 'has the wrong format';
      return s;
    }
  }
}

/**
 * Validates a complete set of values (stored merged with the update). Unknown keys are dropped, empty strings count
 * as unset. Throws a 400 error with `fields` (key -> message) when anything is wrong.
 */
export function validateValues(schema, values, { protocols = ['http:', 'https:'] } = {}) {
  const out = {};
  const errors = {};
  for (const field of schema.fields) {
    const v = values[field.key];
    if (v == null || v === '') {
      if (field.required) errors[field.key] = `${field.label} is required`;
      continue;
    }
    try { out[field.key] = check(field, v, protocols); } catch (msg) { errors[field.key] = `${field.label} ${msg}`; }
  }
  if (Object.keys(errors).length) throw invalid(Object.values(errors).join('; '), errors);
  return out;
}

/** Fills unset fields with their defaults. */
export function withDefaults(schema, values) {
  const out = { ...values };
  for (const f of schema.fields) if (out[f.key] == null && f.default !== undefined) out[f.key] = f.default;
  return out;
}

/**
 * Applies a PUT/test body to stored values: an omitted key keeps the stored value, null clears it.
 * Keys that are not in the schema are rejected.
 */
export function mergeUpdate(schema, stored, update) {
  if (update == null || typeof update !== 'object' || Array.isArray(update)) throw invalid('values must be an object');
  const known = new Set(schema.fields.map((f) => f.key));
  const unknown = Object.keys(update).filter((k) => !known.has(k));
  if (unknown.length) throw invalid(`unknown field ${unknown.join(', ')}`);
  const out = { ...stored };
  for (const [k, v] of Object.entries(update)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** Values as the API returns them: secrets as { set }, never their content. */
export function publicValues(schema, values) {
  const out = {};
  for (const f of schema.fields) {
    const v = values[f.key];
    out[f.key] = f.type === 'secret' ? { set: v != null && v !== '' } : (v ?? null);
  }
  return out;
}

/** Fields for the API: drops server-only keys. */
export function publicSchema(schema) {
  return {
    fields: schema.fields.map(({ protocols: _p, pattern: _pt, patternHelp: _ph, ...f }) => f),
  };
}

export const secretKeys = (schema) => schema.fields.filter((f) => f.type === 'secret').map((f) => f.key);
