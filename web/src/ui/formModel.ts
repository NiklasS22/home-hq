/** Field schema shared by the server's integration schemas and the generic Form. */
export type FieldType = 'text' | 'url' | 'secret' | 'number' | 'select' | 'boolean' | 'host';

export type FieldSpec = {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  /** Plain-language hint under the input. */
  help?: string;
  placeholder?: string;
  default?: unknown;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
};

/**
 * Secret fields are write-only: the server only says whether one is stored. In the form a secret is
 * `{ set }` (unchanged), a string (new value) or `null` (clear it).
 */
export type SecretState = { set: boolean };
export type FormValues = Record<string, unknown>;
export type FormErrors = Record<string, string>;

export const isSecretState = (v: unknown): v is SecretState =>
  typeof v === 'object' && v !== null && 'set' in v && typeof (v as SecretState).set === 'boolean';

/** Whether a secret field has a value after the pending edits: a stored one that is kept, or a new one. */
export function secretPresent(v: unknown): boolean {
  if (typeof v === 'string') return v !== '';
  return isSecretState(v) && v.set;
}

/** Form state from stored values: defaults for missing keys, secrets as `{ set }`. */
export function initialValues(fields: FieldSpec[], stored: FormValues = {}): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    const v = stored[f.key];
    if (f.type === 'secret') out[f.key] = isSecretState(v) ? { set: v.set } : { set: false };
    else if (f.type === 'boolean') out[f.key] = typeof v === 'boolean' ? v : f.default === true;
    else if (v === undefined || v === null) out[f.key] = f.default ?? (f.type === 'select' ? f.options?.[0]?.value ?? '' : '');
    else out[f.key] = f.type === 'number' ? v : String(v);
  }
  return out;
}

const URL_HINT = 'Enter a full web address that starts with http:// or https://, for example http://192.168.0.10:8080.';
const HOST_HINT = 'Enter a device name or an IP address, for example 192.168.0.1 or router.local, without http://.';
const HOSTNAME = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::\d{1,5})?$/i;
const IPV6 = /^[0-9a-f]*:[0-9a-f:]*:[0-9a-f:.]*$/i;

const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** Checks one field; returns a message written for someone who doesn't know the details, or null. */
export function validateField(f: FieldSpec, v: unknown): string | null {
  if (f.type === 'secret') return f.required && !secretPresent(v) ? 'Please fill this in.' : null;
  if (f.type === 'boolean') return null;
  if (blank(v)) return f.required ? 'Please fill this in.' : null;
  const s = String(v).trim();
  switch (f.type) {
    case 'url': {
      try {
        const u = new URL(s);
        return u.protocol === 'http:' || u.protocol === 'https:' ? null : URL_HINT;
      } catch { return URL_HINT; }
    }
    case 'host':
      return HOSTNAME.test(s) || IPV6.test(s) ? null : HOST_HINT;
    case 'number': {
      const n = Number(s);
      if (!Number.isFinite(n)) return 'Enter a number.';
      if ((f.min != null && n < f.min) || (f.max != null && n > f.max)) {
        return f.min != null && f.max != null ? `Use a number from ${f.min} to ${f.max}.`
          : f.min != null ? `Use ${f.min} or more.` : `Use ${f.max} or less.`;
      }
      return null;
    }
    case 'select':
      return f.options && !f.options.some((o) => o.value === s) ? 'Pick one of the options.' : null;
    default:
      return null;
  }
}

/**
 * Checks every field. With `initial`, a changed url or host also asks again for every stored secret: the server
 * never sends a saved secret to a new address.
 */
export function validate(fields: FieldSpec[], values: FormValues, initial?: FormValues): FormErrors {
  const errors: FormErrors = {};
  for (const f of fields) {
    const e = validateField(f, values[f.key]);
    if (e) errors[f.key] = e;
  }
  const moved = !!initial && fields.some((f) => (f.type === 'url' || f.type === 'host') && String(values[f.key] ?? '').trim() !== String(initial[f.key] ?? '').trim());
  if (moved) {
    for (const f of fields) {
      const v = values[f.key];
      if (f.type === 'secret' && isSecretState(v) && v.set && !errors[f.key]) {
        errors[f.key] = 'You changed the address, so enter this again (or remove it). A saved secret is never sent to a new address.';
      }
    }
  }
  return errors;
}

/**
 * Values to send to the server. Secrets are only sent when changed: a new string, or `null` to clear;
 * an untouched secret is left out so the stored one is kept. Numbers are sent as numbers, empty as null.
 */
export function toPayload(fields: FieldSpec[], values: FormValues): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    const v = values[f.key];
    if (f.type === 'secret') {
      if (v === null || (typeof v === 'string' && v !== '')) out[f.key] = v;
    } else if (f.type === 'number') {
      out[f.key] = blank(v) ? null : Number(String(v).trim());
    } else if (f.type === 'boolean') {
      out[f.key] = v === true;
    } else {
      out[f.key] = blank(v) ? null : String(v).trim();
    }
  }
  return out;
}
