// Node configuration (ADR 0004, "Configuration"): declarative values from a fixed allowlist, never commands. Field keys
// and limits match what node-agent/homehq-node.mjs accepts (node-agent/README.md, "Config values the agent accepts").

export const SERVICE_NAME = /^[A-Za-z0-9@._-]{1,100}$/;
export const MAX_SERVICES = 20;
export const MAX_HTTP_CHECKS = 10;
export const MAX_VERSIONS = 10;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const LIST_FIELDS = ['watchServices', 'httpChecks'];

/** v1 config fields this node's capabilities allow, as an integration schema. */
export function configSchema(capabilities = []) {
  const has = (c) => capabilities.includes(c);
  const fields = [
    { key: 'heartbeatSeconds', label: 'Heartbeat interval (seconds)', type: 'number', min: 15, max: 300,
      help: 'Empty: the interval set for all nodes under Setup → Nodes.' },
    { key: 'metricsDisk', label: 'Send disk use', type: 'boolean', default: true },
  ];
  if (has('metrics.temperature')) fields.push({ key: 'metricsTemperature', label: 'Send CPU temperature', type: 'boolean', default: true });
  if (has('metrics.battery')) fields.push({ key: 'metricsBattery', label: 'Send battery level', type: 'boolean', default: true });
  if (has('watch.systemd') || has('watch.windows-service')) {
    const win = has('watch.windows-service') && !has('watch.systemd');
    fields.push({
      key: 'watchServices', label: win ? 'Windows services to watch' : 'systemd units to watch', type: 'text',
      placeholder: win ? 'Spooler' : 'pihole-FTL.service', help: `One name per line, at most ${MAX_SERVICES}. Letters, digits and @ . _ - only.`,
    });
  }
  if (has('watch.http-local')) {
    fields.push({
      key: 'httpChecks', label: 'Local web checks', type: 'text', placeholder: 'http://127.0.0.1:8080/',
      help: `One address per line, at most ${MAX_HTTP_CHECKS}. Only http(s)://localhost, 127.0.0.1 or [::1] on the node itself.`,
    });
  }
  fields.push({
    key: 'logLevel', label: 'Log level', type: 'select', default: 'info',
    options: ['error', 'warn', 'info', 'debug'].map((v) => ({ value: v, label: v })),
  });
  return { fields };
}

const lines = (v) => (typeof v === 'string' ? v.split(/[\s,]+/).filter(Boolean) : []);

/** Tidies list fields to one entry per line without duplicates, before validation. */
export function normalizeConfig(values) {
  const out = { ...values };
  for (const key of LIST_FIELDS) {
    if (typeof out[key] === 'string') out[key] = [...new Set(lines(out[key]))].join('\n');
  }
  return out;
}

function localUrlProblem(raw) {
  let u;
  try { u = new URL(raw); } catch { return `${raw.slice(0, 100)} is not a valid address`; }
  if (!['http:', 'https:'].includes(u.protocol) || !LOCAL_HOSTS.has(u.hostname)) {
    return `${raw.slice(0, 100)}: only http(s)://localhost, 127.0.0.1 or [::1] can be checked`;
  }
  if (u.username || u.password) return `${raw.slice(0, 100)} must not contain a user name or password`;
  return null;
}

/** Checks beyond the field types; returns { field: message } (empty when fine). */
export function configProblems(values) {
  const errors = {};
  if (values.heartbeatSeconds != null && !Number.isInteger(values.heartbeatSeconds)) {
    errors.heartbeatSeconds = 'Heartbeat interval must be a whole number of seconds';
  }
  const names = lines(values.watchServices);
  if (names.length > MAX_SERVICES) errors.watchServices = `At most ${MAX_SERVICES} services`;
  else {
    const bad = names.find((n) => !SERVICE_NAME.test(n));
    if (bad) errors.watchServices = `${bad.slice(0, 100)} is not a valid service name (letters, digits and @ . _ - only)`;
  }
  const urls = lines(values.httpChecks);
  if (urls.length > MAX_HTTP_CHECKS) errors.httpChecks = `At most ${MAX_HTTP_CHECKS} addresses`;
  else {
    const problem = urls.map(localUrlProblem).find(Boolean);
    if (problem) errors.httpChecks = problem;
  }
  return errors;
}

/** Stored values as the agent receives them: lists as arrays, unset values left out. */
export function agentValues(values) {
  const out = {};
  for (const [k, v] of Object.entries(values ?? {})) {
    if (v == null || v === '') continue;
    out[k] = LIST_FIELDS.includes(k) ? lines(v) : v;
  }
  return out;
}

/** Applied, pending, or error for the latest version. */
export function configState(node) {
  const version = node.configVersion ?? 0;
  if (node.appliedVersion === version) return 'applied';
  return node.applyError && node.applyErrorVersion === version ? 'error' : 'pending';
}
