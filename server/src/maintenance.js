// Admin-only maintenance: status, a fixed allowlist of PowerShell scripts, and Keycloak user access.
// Mounted at /api/admin behind requireAuth + requireAccess; every route here also requires the "admin" role.
import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { promisify } from 'node:util';
import { maskSecrets } from './monitoring.js';

const execFileP = promisify(execFile);

/**
 * Every script the dashboard can run. Arguments are fixed here; nothing from the request reaches the command line.
 * `update` actions run scripts/update.ps1, which writes its own status file and log (and may restart this process).
 */
export const ACTIONS = Object.freeze({
  restart: { label: 'Restart', kind: 'update', script: 'scripts/update.ps1', args: ['-NoPull'] },
  update: { label: 'Pull & restart', kind: 'update', script: 'scripts/update.ps1', args: [] },
  rebuild: { label: 'Rebuild web', kind: 'update', script: 'scripts/update.ps1', args: ['-BuildOnly'] },
  stop: { label: 'Stop Home HQ', kind: 'script', script: 'stop.ps1', args: [], delayMs: 1500 },
  hooks: { label: 'Install/repair Claude Code hooks', kind: 'script', script: 'scripts/install-claude-hooks.ps1', args: [] },
});

const psQuote = (v) => `'${String(v).replace(/'/g, "''")}'`;

/**
 * Command line for an allowlisted action, or null for anything else. `script` is the PowerShell it runs, built only
 * from the checkout root, the action's fixed script path and arguments, and (for script actions) the log file.
 *
 * Windows PowerShell started with no console (Node's detached spawn) exits at once without running anything, and a
 * detached child is needed to outlive this process. So it starts through cmd.exe, which gives it a hidden console;
 * the command goes in -EncodedCommand, so cmd.exe only ever sees fixed flags and base64.
 */
export function actionCommand(id, root, { logFile } = {}) {
  if (typeof id !== 'string' || !Object.hasOwn(ACTIONS, id)) return null;
  const a = ACTIONS[id];
  const call = `& ${psQuote(path.join(root, ...a.script.split('/')))}${a.args.map((x) => ` ${x}`).join('')}`;
  // A console started this way ignores redirected stdout, so script output is captured with a transcript.
  const script = logFile
    ? `$global:LASTEXITCODE = 0; Start-Transcript -Path ${psQuote(logFile)} -Force | Out-Null; `
      + `try { ${call}; $code = $LASTEXITCODE } catch { Write-Host $_; $code = 1 } finally { Stop-Transcript | Out-Null }; exit $code`
    : `$global:LASTEXITCODE = 0; ${call}; exit $LASTEXITCODE`;
  return {
    file: 'cmd.exe',
    args: ['/d', '/c', 'powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
      '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    script,
  };
}

/** Transcript header and footer lines (user, machine, process) are noise in the output view. */
const TRANSCRIPT_NOISE = /^(\*{10,}|Windows PowerShell transcript (start|end)|Start time:|End time:|Username:|RunAs User:|Configuration Name:|Machine:|Host Application:|Process ID:|PS\w*Version:|PSEdition:|PSCompatibleVersions:|BuildVersion:|CLRVersion:|WSManStackVersion:|SerializationVersion:|Transcript started, output file is)/;

const UPDATE_STALE_MS = 10 * 60_000;
/** update.ps1 replaces "Queued" within seconds of starting; still "Queued" after this means it never ran. */
export const QUEUED_STALE_MS = 60_000;
const OUTPUT_LINES = 60;
export const LOGON_TASK = 'Home HQ start';

/** Runs one allowlisted action at a time and remembers the last one in logs/maintenance-status.json. */
export class ActionRunner {
  constructor({ root, logsDir, spawn = nodeSpawn, log = console.log }) {
    this.root = root;
    this.logsDir = logsDir;
    this.spawn = spawn;
    this.log = log;
    this.current = null; // { id, by, startedAt } while a script action runs in this process
  }

  get statusFile() { return path.join(this.logsDir, 'maintenance-status.json'); }
  get updateStatusFile() { return path.join(this.logsDir, 'update-status.json'); }

  /** update.ps1's status, with a run that never started or stopped reporting shown as failed. */
  async updateStatus(now = Date.now()) {
    const u = await this.readJson(this.updateStatusFile);
    if (u?.state !== 'running') return u;
    const age = now - Date.parse(u.startedAt);
    if (u.message === 'Queued' && age > QUEUED_STALE_MS) {
      return { ...u, state: 'failed', message: 'update.ps1 did not start (still "Queued" after 60 s). Run it on the PC: '
        + 'powershell -ExecutionPolicy Bypass -File .\\scripts\\update.ps1, and check .local\\logs\\update.log' };
    }
    if (age > UPDATE_STALE_MS) return { ...u, state: 'failed', message: `No progress for 10 minutes (last step: ${u.message}). See .local\\logs\\update.log` };
    return u;
  }

  async readJson(file) {
    return fs.readFile(file, 'utf8').then((t) => JSON.parse(t.replace(/^﻿/, ''))).catch(() => null);
  }

  async writeStatus(s) {
    await fs.mkdir(this.logsDir, { recursive: true });
    await fs.writeFile(this.statusFile, JSON.stringify(s));
  }

  /** A script action that was running when this process stopped (stop.ps1 ends it on purpose) is closed off. */
  async recover() {
    const s = await this.readJson(this.statusFile);
    if (s?.state !== 'running' || ACTIONS[s.id]?.kind !== 'script') return;
    const stopped = s.id === 'stop';
    await this.writeStatus({ ...s, state: stopped ? 'done' : 'failed', finishedAt: new Date().toISOString(),
      message: stopped ? 'Home HQ was stopped and has started again' : 'The API restarted before the action finished' });
  }

  /** What is running now, from this process or from update.ps1's status file; null when idle. */
  async busy() {
    if (this.current) return this.current;
    const u = await this.updateStatus();
    if (u?.state === 'running') {
      const last = await this.readJson(this.statusFile);
      return { id: last?.kind === 'update' ? last.id : 'update', by: last?.kind === 'update' ? last.by : null, startedAt: u.startedAt };
    }
    return null;
  }

  async start(id, by) {
    const logFile = path.join(this.logsDir, 'maintenance.log');
    const cmd = actionCommand(id, this.root, ACTIONS[id]?.kind === 'script' ? { logFile } : {});
    if (!cmd) throw Object.assign(new Error('unknown action'), { status: 404 });
    const running = await this.busy();
    if (running) throw Object.assign(new Error(`${ACTIONS[running.id]?.label ?? 'An action'} is already running.`), { status: 409 });
    const action = ACTIONS[id];
    const startedAt = new Date().toISOString();
    await fs.mkdir(this.logsDir, { recursive: true });
    this.log(`[maintenance] ${by} started "${action.label}" (${[action.script, ...action.args].join(' ')})`);

    if (action.kind === 'update') {
      await fs.writeFile(this.updateStatusFile, JSON.stringify({ state: 'running', message: 'Queued', startedAt }));
      await this.writeStatus({ id, kind: 'update', by, startedAt, state: 'running' });
      // Detached so it survives this process being stopped by the script.
      const child = this.spawn(cmd.file, cmd.args, { cwd: this.root, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', (e) => console.error(`[maintenance] could not start ${action.script}:`, e.message));
      child.unref();
      return { id, startedAt };
    }

    this.current = { id, by, startedAt };
    await this.writeStatus({ id, kind: 'script', by, startedAt, state: 'running' });
    await fs.writeFile(logFile, '');
    const run = () => {
      let child;
      try {
        child = this.spawn(cmd.file, cmd.args, { cwd: this.root, detached: true, stdio: 'ignore', windowsHide: true });
      } catch (e) {
        this.finish(id, by, startedAt, null, e.message);
        return;
      }
      child.on('error', (e) => this.finish(id, by, startedAt, null, e.message));
      child.on('exit', (code) => this.finish(id, by, startedAt, code, null));
      child.unref();
    };
    // stop.ps1 ends this process too: give the HTTP response time to reach the browser first.
    if (action.delayMs) setTimeout(run, action.delayMs).unref?.(); else run();
    return { id, startedAt };
  }

  finish(id, by, startedAt, code, error) {
    if (this.current?.startedAt !== startedAt) return;
    this.current = null;
    const ok = code === 0 && !error;
    this.log(`[maintenance] "${ACTIONS[id].label}" by ${by} ${ok ? 'finished' : `failed (${error ?? `exit code ${code}`})`}`);
    this.writeStatus({
      id, kind: 'script', by, startedAt, finishedAt: new Date().toISOString(), state: ok ? 'done' : 'failed', exitCode: code,
      message: ok ? 'Finished' : error ? `Could not start: ${error}` : `Exit code ${code}`,
    }).catch((e) => console.error('[maintenance] could not save status:', e.message));
  }

  /** Last action with its masked output (update.log for update.ps1 actions, maintenance.log for the rest). */
  async last() {
    const s = await this.readJson(this.statusFile);
    if (!s || !Object.hasOwn(ACTIONS, s.id)) return null;
    const out = { id: s.id, label: ACTIONS[s.id].label, by: s.by ?? null, startedAt: s.startedAt, finishedAt: s.finishedAt ?? null,
      state: s.state, message: s.message ?? '' };
    let file = 'maintenance.log';
    if (s.kind === 'update') {
      file = 'update.log';
      const u = await this.updateStatus();
      if (u && u.startedAt >= s.startedAt) Object.assign(out, { state: u.state, message: u.message, finishedAt: u.finishedAt ?? null });
    }
    out.output = await fs.readFile(path.join(this.logsDir, file), 'utf8')
      .then((t) => t.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() && !TRANSCRIPT_NOISE.test(l)).slice(-OUTPUT_LINES).map(maskSecrets))
      .catch(() => []);
    return out;
  }
}

/** Commit, branch and how far origin/main is ahead. `git fetch` runs at most every 15 minutes, in the background. */
export class VersionInfo {
  constructor({ root, exec = execFileP }) {
    this.root = root;
    this.exec = exec;
    this.fetchedAt = null;
    this.fetchError = null;
    this.fetching = null;
  }

  async git(args, timeout = 5000) {
    try {
      const { stdout } = await this.exec('git', args, { cwd: this.root, timeout, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      return stdout.trim();
    } catch { return null; }
  }

  fetch() {
    if (this.fetching) return this.fetching;
    this.fetching = (async () => {
      const ok = await this.git(['fetch', '--quiet', 'origin', 'main'], 30_000);
      this.fetchedAt = new Date().toISOString();
      this.fetchError = ok == null ? 'git fetch failed (offline, or no access to origin)' : null;
    })().finally(() => { this.fetching = null; });
    return this.fetching;
  }

  async get({ allowFetch = true } = {}) {
    if (allowFetch && (!this.fetchedAt || Date.now() - Date.parse(this.fetchedAt) > 15 * 60_000)) this.fetch().catch(() => {});
    const [commit, short, branch, subject, date, behind, ahead] = await Promise.all([
      this.git(['rev-parse', 'HEAD']), this.git(['rev-parse', '--short', 'HEAD']), this.git(['rev-parse', '--abbrev-ref', 'HEAD']),
      this.git(['log', '-1', '--format=%s']), this.git(['log', '-1', '--format=%cI']),
      this.git(['rev-list', '--count', 'HEAD..origin/main']), this.git(['rev-list', '--count', 'origin/main..HEAD']),
    ]);
    return {
      commit, short, branch, subject, date,
      behind: behind == null ? null : Number(behind), ahead: ahead == null ? null : Number(ahead),
      fetchedAt: this.fetchedAt, fetchError: this.fetchError, fetching: !!this.fetching,
    };
  }
}

/** Whether the per-user "start at logon" task from install-launcher.ps1 exists (cached for a minute). */
function logonTaskChecker(exec = execFileP) {
  let cache = null;
  return async () => {
    if (process.platform !== 'win32') return null;
    if (cache && Date.now() - cache.at < 60_000) return cache.value;
    let value;
    try { await exec('schtasks.exe', ['/Query', '/TN', LOGON_TASK], { timeout: 5000, windowsHide: true }); value = true; }
    catch { value = false; }
    cache = { at: Date.now(), value };
    return value;
  };
}

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ACCESS_LEVELS = ['none', 'user', 'admin'];

/**
 * @param {object} o
 * @param {boolean} o.enabled  actions only work for the Windows start.ps1 setup
 * @param {string|null} o.root checkout root
 * @param {string|null} o.logsDir .local/logs
 * @param {(role: string) => import('express').RequestHandler} o.requireRole
 * @param {() => object} o.services  current health of API, Keycloak, Zigbee2MQTT and router
 * @param {import('./keycloakAdmin.js').KeycloakAdmin} o.keycloak
 */
export function maintenanceRouter({
  enabled, root, logsDir, requireRole, services, keycloak, startedAt,
  runner = enabled ? new ActionRunner({ root, logsDir }) : null,
  version = new VersionInfo({ root: root ?? process.cwd() }),
  logonTask = logonTaskChecker(),
}) {
  runner?.recover().catch((e) => console.error('[maintenance] could not read the last status:', e.message));
  const r = express.Router();
  r.use(requireRole('admin'));

  const notHere = (res) => res.status(501).json({ error: 'Only available when Home HQ runs on the Windows PC via start.ps1.' });

  r.get('/maintenance', async (_req, res, next) => {
    try {
      const [ver, running, last, atLogon] = await Promise.all([
        version.get({ allowFetch: !(runner && (await runner.busy())) }),
        runner ? runner.busy() : null,
        runner ? runner.last() : null,
        logonTask(),
      ]);
      res.json({
        enabled,
        actions: Object.entries(ACTIONS).map(([id, a]) => ({ id, label: a.label, script: `${a.script}${a.args.length ? ` ${a.args.join(' ')}` : ''}` })),
        running: running ? { ...running, label: ACTIONS[running.id]?.label ?? running.id } : null,
        last,
        version: ver,
        uptime: { apiStartedAt: startedAt, apiSec: Math.round(process.uptime()), hostSec: Math.round(os.uptime()) },
        services: services(),
        startAtLogon: atLogon,
        root,
        logsDir,
        users: { configured: keycloak.configured },
      });
    } catch (e) { next(e); }
  });

  r.post('/version/check', async (_req, res, next) => {
    try {
      await version.fetch();
      res.json(await version.get({ allowFetch: false }));
    } catch (e) { next(e); }
  });

  r.post('/actions/:id', async (req, res, next) => {
    try {
      if (!Object.hasOwn(ACTIONS, req.params.id)) return res.status(404).json({ error: 'unknown action' });
      if (!runner) return notHere(res);
      res.status(202).json(await runner.start(req.params.id, req.user.username));
    } catch (e) { next(e); }
  });

  // Kept for the "Update and restart" entry in the user menu; shares the one-action-at-a-time lock.
  r.get('/update', async (_req, res, next) => {
    try {
      const [commit, branch] = await Promise.all([version.git(['rev-parse', '--short', 'HEAD']), version.git(['rev-parse', '--abbrev-ref', 'HEAD'])]);
      const status = runner ? await runner.updateStatus() : null;
      const log = runner
        ? await fs.readFile(path.join(logsDir, 'update.log'), 'utf8')
          .then((t) => t.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()).slice(-40).map(maskSecrets)).catch(() => [])
        : [];
      res.json({ enabled, startedAt, commit, branch, status, log });
    } catch (e) { next(e); }
  });

  r.post('/restart', async (req, res, next) => {
    try {
      if (!runner) return notHere(res);
      const pull = req.body?.pull !== false;
      await runner.start(pull ? 'update' : 'restart', req.user.username);
      res.status(202).json({ started: true, pull });
    } catch (e) { next(e); }
  });

  // ---- users (Keycloak admin REST API through the home-hq-users service account) ----
  r.get('/users', async (_req, res, next) => {
    if (!keycloak.configured) return res.json({ configured: false, users: [] });
    try { res.json({ configured: true, users: await keycloak.listUsers() }); }
    catch (e) { keycloakError(e, res, next); }
  });

  r.post('/users/:id/access', async (req, res, next) => {
    try {
      const { id } = req.params;
      const level = req.body?.level;
      if (!USER_ID.test(id)) return res.status(400).json({ error: 'bad user id' });
      if (!ACCESS_LEVELS.includes(level)) return res.status(400).json({ error: 'level must be none, user or admin' });
      if (id === req.user.id) return res.status(400).json({ error: 'You cannot change your own access here.' });
      if (!keycloak.configured) return res.status(503).json({ error: 'User management is not set up. Restart Home HQ with start.ps1.' });
      const user = await keycloak.setAccess(id, level);
      console.log(`[users] ${req.user.username} set access of ${user.username} to ${level}`);
      res.json(user);
    } catch (e) { keycloakError(e, res, next); }
  });

  return r;
}

function keycloakError(e, res, next) {
  if (!e.upstream) return next(e);
  console.error(`[users] Keycloak: ${e.message}`);
  res.status(e.status === 404 ? 404 : 502).json({ error: `Keycloak: ${e.message}` });
}
