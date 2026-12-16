// Integration registry: owns the adapters, merges stored settings with environment overrides, validates, saves and
// applies a new configuration at once (hot reconfigure). See docs/adr/0003-server-core-integrations.md.
import {
  invalid, mergeUpdate, publicSchema, publicValues, secretKeys, validateValues, withDefaults,
} from './schema.js';

export const CATEGORIES = ['core', 'network', 'devices', 'development', 'nodes'];

/**
 * @typedef {object} Integration
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {'core'|'network'|'devices'|'development'|'nodes'} category
 * @property {{ fields: object[] }} schema
 * @property {GuideStep[] | ((values: object) => GuideStep[])} [guide] setup steps; a function gets the effective values
 * @property {Record<string, (values: object) => Promise<CheckResult>>} [checks] read-only live checks named by guide steps
 * @property {Record<string, string>} [env] field key -> environment variable that overrides it
 * @property {string[]} [protocols] URL schemes accepted by its url fields (default http/https)
 * @property {(values: object) => object} [normalize] tidies values before validation (e.g. adds a missing scheme)
 * @property {(values: object) => string|null} [validate] cross-field check on complete values
 * @property {() => { status: string, message?: string }} status live state, used when configured
 * @property {(values: object) => boolean} isConfigured whether these effective values turn the integration on
 * @property {(values: object) => Promise<{ ok: boolean, message: string, checks?: object[], details?: object }>} test
 * @property {{ networks: () => { id: string, label: string }[], run: (networks: string[]) => Promise<object> }} [discover]
 *   opt-in search of the local network for the service (see integrations/discovery.js)
 * @property {(values: object) => Promise<void>} configure apply effective values (stop, rebuild, start)
 * @property {() => Promise<void>} start
 * @property {() => Promise<void>} stop
 * @property {AdapterStore} [store] keeps its own values instead of settings.json (e.g. versioned node config)
 */

/**
 * Same methods as SettingsStore for one adapter's values; the id argument is the adapter's own.
 * @typedef {object} AdapterStore
 * @property {(id: string) => Promise<{ values: object, unreadable: string[] } | null>} get
 * @property {(id: string) => boolean} has
 * @property {(id: string, values: object) => Promise<void>} set
 * @property {(id: string) => Promise<void>} remove
 */

/**
 * @typedef {object} GuideStep
 * @property {string} title
 * @property {string} body markdown
 * @property {string} [check] 'test' = Test connection; any other value names one of the adapter's `checks`
 * @property {number} [watch] seconds: the web app re-runs the check this often while the step is open and not ok
 */

/**
 * @typedef {object} CheckResult
 * @property {boolean} ok
 * @property {string} message
 * @property {boolean} [pending] not failed, still waiting for something (e.g. the first packet)
 * @property {object} [details]
 * @property {Record<string, unknown>} [fill] suggested form values by field key
 * @property {string} [command] one command for the owner to copy and run (e.g. in an admin PowerShell)
 */

const conflict = (message) => Object.assign(new Error(message), { status: 409 });
const notFound = (id) => Object.assign(new Error(`no integration "${id}"`), { status: 404 });

export class IntegrationRegistry {
  /**
   * @param {object} o
   * @param {import('../config/settings.js').SettingsStore} o.store
   * @param {Record<string, string>} o.env environment variables that are set (see config/bootstrap.js)
   * @param {(msg: string) => void} [o.log]
   */
  constructor({ store, env = {}, log = (m) => console.log(m) }) {
    this.store = store;
    this.env = env;
    this.log = log;
    /** @type {Map<string, Integration>} */
    this.adapters = new Map();
    this.problems = new Map(); // id -> message, for stored settings that could not be applied
    this.queue = Promise.resolve();
  }

  /** Adds and starts an adapter while the registry is running (e.g. a node that was approved). */
  add(adapter) {
    this.register(adapter);
    return this.serial(async () => {
      await this.apply(adapter);
      await adapter.start();
    });
  }

  /** Adds an adapter; call apply() and start() on it when the registry is already running. */
  register(adapter) {
    if (this.adapters.has(adapter.id)) throw new Error(`integration ${adapter.id} registered twice`);
    if (!CATEGORIES.includes(adapter.category)) throw new Error(`integration ${adapter.id}: bad category`);
    this.adapters.set(adapter.id, adapter);
    return adapter;
  }

  /**
   * Removes an integration at runtime (e.g. a node that left) and stops it.
   * @param {{ forget?: boolean }} [o] forget = also delete its stored settings
   */
  unregister(id, { forget = false } = {}) {
    const a = this.get(id);
    return this.serial(async () => {
      this.adapters.delete(id);
      this.problems.delete(id);
      await a.stop().catch(() => {});
      if (forget) await this.storeOf(a).remove(id);
    });
  }

  get(id) {
    const a = this.adapters.get(id);
    if (!a) throw notFound(id);
    return a;
  }

  storeOf(a) { return a.store ?? this.store; }

  /** Values from environment variables, by field key. */
  envValues(a) {
    const out = {};
    for (const [key, name] of Object.entries(a.env ?? {})) if (this.env[name] != null) out[key] = this.env[name];
    return out;
  }

  configuredBy(a) {
    if (Object.keys(this.envValues(a)).length) return 'env';
    return this.storeOf(a).has(a.id) ? 'app' : null;
  }

  /** Stored values with environment overrides on top and defaults filled in; secrets included. */
  async effective(a) {
    const stored = (await this.storeOf(a).get(a.id)) ?? { values: {}, unreadable: [] };
    return { values: this.normalize(a, withDefaults(a.schema, { ...stored.values, ...this.envValues(a) })), unreadable: stored.unreadable };
  }

  normalize(a, values) {
    return a.normalize ? a.normalize(values) : values;
  }

  async summary(a) {
    const { values, unreadable } = await this.effective(a);
    let st;
    if (this.problems.has(a.id)) st = { status: 'error', message: this.problems.get(a.id) };
    else if (unreadable.length) {
      st = { status: 'error', message: `Stored secrets (${unreadable.join(', ')}) could not be decrypted. Enter them again.` };
    } else if (!a.isConfigured(values)) st = { status: 'unconfigured' };
    else st = a.status();
    return {
      id: a.id, name: a.name, description: a.description, category: a.category,
      status: st.status, ...(st.message ? { message: st.message } : {}), configuredBy: this.configuredBy(a),
    };
  }

  async list() {
    return Promise.all([...this.adapters.values()].map((a) => this.summary(a)));
  }

  async detail(id) {
    const a = this.get(id);
    const { values } = await this.effective(a);
    return {
      ...(await this.summary(a)),
      schema: publicSchema(a.schema),
      values: publicValues(a.schema, values),
      ...(a.guide ? { guide: typeof a.guide === 'function' ? a.guide(values) : a.guide } : {}),
    };
  }

  /** Complete values for an update, validated; throws 400 with per-field messages. */
  async resolve(a, update) {
    const stored = (await this.storeOf(a).get(a.id))?.values ?? {};
    const merged = this.normalize(a, withDefaults(a.schema, { ...mergeUpdate(a.schema, stored, update ?? {}), ...this.envValues(a) }));
    // A stored secret is never sent to a new address: it has to be entered again with it.
    const before = this.normalize(a, withDefaults(a.schema, stored));
    const moved = a.schema.fields.some((f) => ['url', 'host'].includes(f.type) && (merged[f.key] ?? null) !== (before[f.key] ?? null));
    if (moved) {
      const kept = a.schema.fields.filter((f) => f.type === 'secret' && stored[f.key] != null && !Object.hasOwn(update ?? {}, f.key));
      if (kept.length) {
        throw invalid(`Enter ${kept.map((f) => f.label).join(' and ')} again when you change the address.`,
          Object.fromEntries(kept.map((f) => [f.key, 'enter it again for the new address'])));
      }
    }
    const values = validateValues(a.schema, merged, { protocols: a.protocols });
    const problem = a.validate?.(values);
    if (problem) throw invalid(problem);
    return values;
  }

  /** PUT: validate, store, apply. */
  save(id, update) {
    const a = this.get(id);
    return this.serial(async () => {
      if (this.configuredBy(a) === 'env') throw conflict(`${a.name} is set by environment variables (.env). Change it there.`);
      const values = await this.resolve(a, update);
      await this.storeOf(a).set(a.id, values, secretKeys(a.schema));
      await this.apply(a);
      return this.detail(id);
    });
  }

  /** DELETE: forget stored values and turn the integration off. */
  reset(id) {
    const a = this.get(id);
    return this.serial(async () => {
      if (this.configuredBy(a) === 'env') throw conflict(`${a.name} is set by environment variables (.env). Remove it there.`);
      await this.storeOf(a).remove(a.id);
      await this.apply(a);
      return this.detail(id);
    });
  }

  /** Tests unsaved values (merged with the stored ones) without applying them. */
  async test(id, update) {
    const a = this.get(id);
    let values;
    try {
      values = await this.resolve(a, update);
    } catch (err) {
      if (err.status === 400) return { ok: false, message: err.message, details: { fields: err.fields } };
      throw err;
    }
    try {
      return await a.test(values);
    } catch (err) {
      return { ok: false, message: err.message || 'Test failed' };
    }
  }

  /** Networks the user can let an integration search; 404 when it has no search. */
  discoveryOptions(id) {
    const a = this.get(id);
    if (!a.discover) throw notFound(`${id}/discover`);
    return { networks: a.discover.networks() };
  }

  /** Searches the chosen networks; found entries carry `values` to put into the settings form. */
  discover(id, networks) {
    const a = this.get(id);
    if (!a.discover) throw notFound(`${id}/discover`);
    return a.discover.run(networks);
  }

  /** Runs one guide-step check on unsaved values (merged with the stored ones), like test(). */
  async check(id, checkId, update) {
    const a = this.get(id);
    const fn = Object.hasOwn(a.checks ?? {}, checkId) ? a.checks[checkId] : null;
    if (!fn) throw Object.assign(new Error(`no check "${checkId}" for ${a.name}`), { status: 404 });
    let values;
    try {
      values = await this.resolve(a, update);
    } catch (err) {
      if (err.status === 400) return { ok: false, message: err.message, details: { fields: err.fields } };
      throw err;
    }
    try {
      return await fn(values);
    } catch (err) {
      return { ok: false, message: err.message || 'Check failed' };
    }
  }

  /** Configures one adapter from its effective values; a failure is shown as its status, not thrown. */
  async apply(a) {
    this.problems.delete(a.id);
    const { values } = await this.effective(a);
    let checked = values;
    if (a.isConfigured(values)) {
      try {
        checked = validateValues(a.schema, values, { protocols: a.protocols });
        const problem = a.validate?.(checked);
        if (problem) throw new Error(problem);
      } catch (err) {
        this.problems.set(a.id, `Settings are not valid: ${err.message}`);
        await a.configure(null);
        return;
      }
    }
    try {
      await a.configure(a.isConfigured(checked) ? checked : null);
    } catch (err) {
      this.problems.set(a.id, err.message);
      this.log(`[integrations] ${a.id} could not be applied: ${err.message}`);
    }
  }

  async startAll() {
    for (const a of this.adapters.values()) {
      await this.apply(a);
      await a.start();
    }
  }

  async stopAll() {
    await Promise.all([...this.adapters.values()].map((a) => a.stop().catch(() => {})));
  }

  serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }
}
