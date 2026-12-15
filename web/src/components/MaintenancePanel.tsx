import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity, Check, Copy, FolderOpen, GitBranch, Hammer, KeyRound, Play, Power, RefreshCw, RotateCw, Terminal, Users, Webhook, Wrench, X,
} from 'lucide-react';
import { Card, Loading } from './Card';
import { api, keycloak } from '../auth';
import { ago, usePoll } from '../usePoll';
import type { AccessLevel, MaintenanceActionId, MaintenanceData, ManagedUser, UsersData } from '../types';
import './RestartButton.css';
import './Maintenance.css';

const ACTION_INFO: Record<MaintenanceActionId, { icon: ReactNode; text: string; confirm: string; danger?: boolean }> = {
  restart: {
    icon: <RotateCw size={15} />,
    text: 'Stops the dashboard and starts it again with start.ps1. Keycloak keeps running.',
    confirm: 'The dashboard is down for a few seconds. This page reloads by itself when it is back.',
  },
  update: {
    icon: <GitBranch size={15} />,
    text: 'Pulls main from GitHub (clean main checkout only), installs changed dependencies, rebuilds and restarts.',
    confirm: 'Runs scripts\\update.ps1: git pull --ff-only, npm ci where a lockfile changed, web build, restart. If any step fails, the running dashboard is left alone.',
  },
  rebuild: {
    icon: <Hammer size={15} />,
    text: 'Rebuilds the web app from the current checkout without a restart.',
    confirm: 'Runs scripts\\update.ps1 -BuildOnly. While it builds, reloading the page may briefly fail. Reload once it is done.',
  },
  hooks: {
    icon: <Webhook size={15} />,
    text: 'Adds or repairs the Home HQ hooks in the Claude Code user settings on the PC (with a backup).',
    confirm: 'Runs scripts\\install-claude-hooks.ps1 for the Windows account Home HQ runs under. Restart Claude Code sessions afterwards.',
  },
  stop: {
    icon: <Power size={15} />,
    danger: true,
    text: 'Stops Keycloak and the dashboard.',
    confirm: 'This stops Keycloak and the dashboard on the PC, so this page stops working and nobody can sign in. To start Home HQ again you need the PC: the Home HQ launcher (desktop shortcut), .\\start.ps1, or the next Windows logon if logon start is on.',
  },
};
const ORDER: MaintenanceActionId[] = ['restart', 'update', 'rebuild', 'hooks', 'stop'];
const RESTARTS: MaintenanceActionId[] = ['restart', 'update'];

const STATE_CHIP = { running: 'chip-info', done: 'chip-ok', failed: 'chip-bad' } as const;

function duration(sec: number) {
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

const ps = (root: string | null, rel: string, args = '') =>
  `powershell -ExecutionPolicy Bypass -File "${root ? `${root}\\${rel}` : `.\\${rel}`}"${args ? ` ${args}` : ''}`;

/** Admin-only Setup > Maintenance: what the Home HQ launcher does, run on the server through fixed scripts. */
export function MaintenancePanel({ openGuide }: { openGuide: (slug: string) => void }) {
  const [busy, setBusy] = useState(false);
  const m = usePoll<MaintenanceData>('/api/admin/maintenance', busy ? 2000 : 15_000);
  const running = !!m.data?.running;
  useEffect(() => setBusy(running), [running]);

  if (!m.data) {
    return <Card className="mt-card" icon={<Wrench size={18} />} title="Maintenance"><Loading error={m.error} /></Card>;
  }
  const d = m.data;
  return (
    <div className="mt">
      <StatusCard d={d} error={m.error} reload={m.reload} />
      <ActionsCard d={d} error={m.error} reload={m.reload} setBusy={setBusy} />
      <UsersCard d={d} />
      <ScriptsCard root={d.root} openGuide={openGuide} />
      <FoldersCard d={d} />
    </div>
  );
}

// ---------- status ----------
function StatusCard({ d, error, reload }: { d: MaintenanceData; error: string | null; reload: () => void }) {
  const check = (id: string) => d.services.checks.find((c) => c.id === id);
  const v = d.version;
  const [checking, setChecking] = useState(false);
  const checkNow = async () => {
    setChecking(true);
    try { await api('/api/admin/version/check', { method: 'POST' }); reload(); } catch { /* shown via fetchError */ } finally { setChecking(false); }
  };
  const kc = check('keycloak');
  const zb = check('zigbee2mqtt');
  const { syslog, snmp } = d.services;

  return (
    <Card className="mt-card" icon={<Activity size={18} />} title="Status" meta={error ? <span className="mt-bad">{error}</span> : undefined}>
      <div className="mt-tiles">
        <Tile label="API" tone="ok" value="Running" sub={`up ${duration(d.uptime.apiSec)} · PC up ${duration(d.uptime.hostSec)}`} />
        <Tile label="Keycloak" tone={!kc ? 'neutral' : kc.status === 'up' ? 'ok' : kc.status === 'degraded' ? 'warn' : 'bad'}
          value={kc ? kc.status : 'Not checked yet'} sub={kc?.error ?? (kc?.since ? `since ${ago(new Date(kc.since))}` : '')} />
        <Tile label="Zigbee2MQTT" tone={!d.services.zigbee.configured ? 'neutral' : zb?.status === 'up' ? 'ok' : zb?.status === 'degraded' ? 'warn' : 'bad'}
          value={!d.services.zigbee.configured ? 'Off' : zb?.status ?? 'Not checked yet'} sub={!d.services.zigbee.configured ? 'ZIGBEE2MQTT_URL not set' : zb?.error ?? ''} />
        <Tile label="Router syslog" tone={!syslog.configured ? 'neutral' : syslog.error ? 'bad' : syslog.listening ? 'ok' : 'warn'}
          value={!syslog.configured ? 'Off' : syslog.error ? 'Error' : syslog.listening ? `Listening on ${syslog.port}` : 'Not listening'}
          sub={!syslog.configured ? 'ROUTER_SYSLOG_PORT not set' : syslog.error ?? (syslog.lastPacketAt ? `last packet ${ago(new Date(syslog.lastPacketAt))}` : 'no packets yet')} />
        <Tile label="Router SNMP" tone={!snmp.configured ? 'neutral' : snmp.error ? 'bad' : 'ok'}
          value={!snmp.configured ? 'Off' : snmp.error ? 'Not answering' : 'Polling'}
          sub={!snmp.configured ? 'ROUTER_SNMP_COMMUNITY not set' : snmp.error ?? (snmp.lastOkAt ? `last answer ${ago(new Date(snmp.lastOkAt))}` : '')} />
        <Tile label="Start at logon" tone={d.startAtLogon ? 'ok' : 'neutral'} value={d.startAtLogon == null ? 'Unknown' : d.startAtLogon ? 'On' : 'Off'}
          sub={d.startAtLogon ? 'scheduled task "Home HQ start"' : 'see Run in PowerShell below'} />
      </div>
      <div className="mt-version">
        <GitBranch size={15} />
        <span className="mono">{v.branch ?? '?'} @ {v.short ?? 'unknown'}</span>
        {v.behind != null && (v.behind > 0
          ? <span className="chip chip-warn">behind by {v.behind}</span>
          : <span className="chip chip-ok">up to date</span>)}
        {!!v.ahead && <span className="chip chip-info">{v.ahead} ahead</span>}
        <span className="muted mt-subject">{v.subject}</span>
        <span className="mt-spacer" />
        <span className="muted mt-small">{v.fetchError ?? (v.fetchedAt ? `checked ${ago(new Date(v.fetchedAt))}` : v.fetching ? 'checking…' : '')}</span>
        <button type="button" className="btn btn-ghost" onClick={checkNow} disabled={checking || v.fetching} title="git fetch origin main">
          <RefreshCw size={14} className={checking ? 'mt-spinning' : ''} />Check now
        </button>
      </div>
    </Card>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }) {
  return (
    <div className={`mt-tile mt-${tone}`}>
      <div className="mt-tile-label"><span className={`dot ${tone === 'ok' ? 'dot-ok' : tone === 'warn' ? 'dot-warn' : tone === 'bad' ? 'dot-bad' : 'mt-dot-off'}`} />{label}</div>
      <div className="mt-tile-value">{value}</div>
      {sub && <div className="mt-tile-sub muted" title={sub}>{sub}</div>}
    </div>
  );
}

// ---------- actions ----------
function ActionsCard({ d, error, reload, setBusy }: { d: MaintenanceData; error: string | null; reload: () => void; setBusy: (b: boolean) => void }) {
  const [confirm, setConfirm] = useState<MaintenanceActionId | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const bootId = useRef<string | null>(null);

  // After Restart / Pull & restart: reload once a new API process answers.
  useEffect(() => {
    if (bootId.current && d.uptime.apiStartedAt !== bootId.current) location.reload();
  }, [d.uptime.apiStartedAt]);

  const run = async (id: MaintenanceActionId) => {
    setFailure(null);
    try {
      if (RESTARTS.includes(id)) bootId.current = d.uptime.apiStartedAt;
      await api(`/api/admin/actions/${id}`, { method: 'POST' });
      setConfirm(null);
      if (id === 'stop') setStopped(true);
      setBusy(true);
      reload();
    } catch (e) { setFailure((e as Error).message); }
  };

  const running = d.running;
  const last = d.last;
  const waitingForRestart = !!bootId.current && !!error;
  return (
    <Card className="mt-card" icon={<Wrench size={18} />} title="Actions"
      meta={running ? <span className="chip chip-info">{running.label} running</span> : undefined}>
      {!d.enabled && <p className="rs-error">Actions only work when Home HQ runs on the Windows PC via start.ps1.</p>}
      {stopped && (
        <div className="mt-banner mt-banner-bad">
          <Power size={16} />
          <span>Home HQ is stopping. Start it again on the PC with the Home HQ launcher or <code>.\start.ps1</code>{d.startAtLogon ? ', or at the next Windows logon' : ''}.</span>
        </div>
      )}
      {waitingForRestart && !stopped && <div className="rs-progress"><span className="rs-spin" /><span>Dashboard is restarting…</span></div>}
      <div className="mt-actions">
        {ORDER.map((id) => {
          const a = d.actions.find((x) => x.id === id);
          if (!a) return null;
          const info = ACTION_INFO[id];
          return (
            <div key={id} className="mt-action">
              <button type="button" className={`btn ${info.danger ? 'btn-danger' : ''}`} disabled={!d.enabled || !!running || stopped} onClick={() => setConfirm(id)}>
                {info.icon}{a.label}
              </button>
              <div className="mt-action-text">
                <span>{info.text}</span>
                <span className="mono muted mt-small">{a.script}</span>
              </div>
            </div>
          );
        })}
      </div>
      <p className="muted mt-small">One action at a time. Each runs a fixed script on the PC and is written to the API log with your username.</p>

      {(running || last) && (
        <div className="mt-last">
          <div className="mt-last-head">
            {running
              ? <><span className="rs-spin" /><b>{running.label}</b><span className="muted">started by {running.by ?? 'unknown'} {ago(new Date(running.startedAt))}</span></>
              : last && <><span className={`chip ${STATE_CHIP[last.state]}`}>{last.state}</span><b>{last.label}</b>
                <span className="muted">by {last.by ?? 'unknown'} {ago(new Date(last.finishedAt ?? last.startedAt))}{last.message ? ` · ${last.message}` : ''}</span></>}
            {!running && last?.id === 'rebuild' && last.state === 'done' && (
              <button type="button" className="btn btn-ghost" onClick={() => location.reload()}><RefreshCw size={14} />Reload page</button>
            )}
          </div>
          {last && last.output.length > 0 && <pre className="rs-log mt-log">{last.output.join('\n')}</pre>}
        </div>
      )}

      {confirm && (
        <ConfirmDialog
          title={d.actions.find((a) => a.id === confirm)?.label ?? confirm}
          icon={ACTION_INFO[confirm].icon}
          danger={ACTION_INFO[confirm].danger}
          confirmLabel={confirm === 'stop' ? 'Stop Home HQ' : 'Run now'}
          error={failure}
          onClose={() => { setConfirm(null); setFailure(null); }}
          onConfirm={() => run(confirm)}
        >
          <p className="muted">{ACTION_INFO[confirm].confirm}</p>
          <p className="mono mt-small">{d.actions.find((a) => a.id === confirm)?.script}</p>
        </ConfirmDialog>
      )}
    </Card>
  );
}

function ConfirmDialog(props: {
  title: string; icon: ReactNode; danger?: boolean; confirmLabel: string; error?: string | null;
  onClose: () => void; onConfirm: () => Promise<void> | void; children: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !pending) props.onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const go = async () => { setPending(true); try { await props.onConfirm(); } finally { setPending(false); } };
  return createPortal(
    <div className="rs-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !pending) props.onClose(); }}>
      <div className="rs-dialog" role="alertdialog" aria-modal="true" aria-labelledby="mt-confirm-title">
        <header className="rs-head">
          <h2 id="mt-confirm-title" className={props.danger ? 'mt-danger-title' : ''}>{props.icon}{props.title}</h2>
          <button className="btn btn-icon btn-ghost" onClick={props.onClose} aria-label="Close" disabled={pending}><X size={16} /></button>
        </header>
        {props.children}
        {props.error && <p className="rs-error">{props.error}</p>}
        <footer className="rs-foot">
          <button className="btn" onClick={props.onClose} disabled={pending}>Cancel</button>
          <button className={`btn ${props.danger ? 'btn-danger' : 'btn-solid'}`} onClick={go} disabled={pending} autoFocus={!props.danger}>
            {props.danger ? <Power size={15} /> : <Play size={15} />}{props.confirmLabel}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

// ---------- users ----------
const LEVEL_CHIP: Record<AccessLevel, string> = { admin: 'chip-info', user: 'chip-ok', none: 'chip-warn' };
const LEVEL_LABEL: Record<AccessLevel, string> = { admin: 'Admin', user: 'User', none: 'No access' };
const CHANGES: Record<AccessLevel, { to: AccessLevel; label: string; danger?: boolean }[]> = {
  none: [{ to: 'user', label: 'Grant access' }, { to: 'admin', label: 'Make admin' }],
  user: [{ to: 'admin', label: 'Make admin' }, { to: 'none', label: 'Remove access', danger: true }],
  admin: [{ to: 'user', label: 'Remove admin' }, { to: 'none', label: 'Remove access', danger: true }],
};
const CHANGE_TEXT: Record<AccessLevel, string> = {
  user: 'gets the realm role "user": they can use the dashboard, but not approve PRs, run maintenance or see logs.',
  admin: 'gets the realm roles "user" and "admin": they can merge PRs, see logs, run every action here and manage access here. Keycloak console rights need create-admin.ps1 -PromoteOnly.',
  none: 'loses the realm roles "user" and "admin", so the dashboard refuses them. A token they already hold stays valid for at most a few minutes.',
};

function UsersCard({ d }: { d: MaintenanceData }) {
  const users = usePoll<UsersData>(d.users.configured ? '/api/admin/users' : null, 60_000);
  const [change, setChange] = useState<{ user: ManagedUser; to: AccessLevel } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const me = keycloak().tokenParsed?.sub;

  const apply = async () => {
    if (!change) return;
    setFailure(null);
    try {
      const updated = await api<ManagedUser>(`/api/admin/users/${change.user.id}/access`, { method: 'POST', body: JSON.stringify({ level: change.to }) });
      users.setData((u) => u && { ...u, users: u.users.map((x) => (x.id === updated.id ? { ...x, level: updated.level } : x)) });
      setChange(null);
    } catch (e) { setFailure((e as Error).message); }
  };

  if (!d.users.configured) {
    return (
      <Card className="mt-card" icon={<Users size={18} />} title="Users">
        <p className="muted">User management in the dashboard is off: HOME_HQ_USERS_CLIENT_SECRET is not set (start.ps1 sets it up; Docker does not). Use these commands on the PC instead:</p>
        <UserCommands root={d.root} />
      </Card>
    );
  }
  const list = users.data?.users ?? [];
  return (
    <Card className="mt-card" icon={<Users size={18} />} title="Users" meta={users.data ? `${list.length} accounts` : undefined}
      actions={<button type="button" className="btn btn-icon btn-ghost" onClick={users.reload} title="Reload"><RefreshCw size={15} /></button>}>
      {users.error && <p className="rs-error">{users.error}</p>}
      {!users.data && !users.error && <Loading />}
      {users.data && (
        <div className="mt-table-wrap">
          <table className="mt-table">
            <thead><tr><th>User</th><th>Email</th><th>Access</th><th aria-label="Change access" /></tr></thead>
            <tbody>
              {list.map((u) => (
                <tr key={u.id}>
                  <td><b>{u.username}</b>{u.name && <div className="muted mt-small">{u.name}</div>}{!u.enabled && <span className="chip chip-bad">disabled</span>}</td>
                  <td className="muted">{u.email ?? '–'}</td>
                  <td>
                    <span className={`chip ${LEVEL_CHIP[u.level]}`}>{LEVEL_LABEL[u.level]}</span>
                    {u.keycloakAdmin && <span className="chip chip-warn" title="Holds manage-users in Keycloak (create-admin.ps1)">Keycloak admin</span>}
                  </td>
                  <td className="mt-row-actions">
                    {u.id === me ? <span className="muted mt-small">you</span> : u.keycloakAdmin && u.level === 'admin'
                      ? <span className="muted mt-small" title="Remove their realm-management roles in the Keycloak admin console first">change in Keycloak</span>
                      : CHANGES[u.level].filter((c) => !u.keycloakAdmin || c.to === 'admin').map((c) => (
                      <button key={c.to} type="button" className={`btn ${c.danger ? 'btn-danger' : ''}`} onClick={() => { setFailure(null); setChange({ user: u, to: c.to }); }}>{c.label}</button>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted mt-small">
        New accounts register on the sign-in page and have no access until you grant it. Passwords stay in Keycloak: users change their own
        under Account and password. Accounts marked Keycloak admin (made with create-admin.ps1) can also manage users in Keycloak; lower them
        there (Users &gt; name &gt; Role mapping), because the dashboard's service account may not touch Keycloak admin rights.
      </p>
      {change && (
        <ConfirmDialog
          title={`${CHANGES[change.user.level].find((c) => c.to === change.to)?.label}: ${change.user.username}`}
          icon={<KeyRound size={18} />}
          danger={change.to === 'none'}
          confirmLabel={CHANGES[change.user.level].find((c) => c.to === change.to)?.label ?? 'Apply'}
          error={failure}
          onClose={() => setChange(null)}
          onConfirm={apply}
        >
          <p className="muted"><b>{change.user.username}</b> {CHANGE_TEXT[change.to]} They see the change after signing in again.</p>
        </ConfirmDialog>
      )}
    </Card>
  );
}

function UserCommands({ root }: { root: string | null }) {
  return (
    <div className="mt-cmds">
      <CopyLine label="Grant access (role user)" cmd={ps(root, 'scripts\\create-admin.ps1', '-Username <name> -PromoteOnly -AccessOnly')} />
      <CopyLine label="Make admin" cmd={ps(root, 'scripts\\create-admin.ps1', '-Username <name> -PromoteOnly')} />
      <CopyLine label="Create a new admin (asks for email and password)" cmd={ps(root, 'scripts\\create-admin.ps1')} />
      <p className="muted mt-small">Removing access: Keycloak admin console, Users &gt; name &gt; Role mapping, unassign "user" and "admin".</p>
    </div>
  );
}

// ---------- script-only ----------
function ScriptsCard({ root, openGuide }: { root: string | null; openGuide: (slug: string) => void }) {
  return (
    <Card className="mt-card" icon={<Terminal size={18} />} title="Run in PowerShell">
      <p className="muted">
        These stay scripts on purpose: they handle tokens and passwords, which are typed hidden into a console on the PC and written
        straight to <code>.env</code> or Keycloak. Through the browser a secret would pass through the page, the network and the API
        process, and anyone with an admin session could replace it.
      </p>
      <div className="mt-cmds">
        <CopyLine label="Connect GitHub (fine-grained token)" cmd={ps(root, 'scripts\\setup-github.ps1')} />
        <CopyLine label="Router: SNMP community, syslog port and firewall rule" cmd={ps(root, 'scripts\\setup-router.ps1')} />
        <CopyLine label="Create an admin or set a password (asks for it hidden)" cmd={ps(root, 'scripts\\create-admin.ps1')} />
        <CopyLine label="Start Home HQ at Windows logon (no admin rights; -NoStartAtLogon turns it off)" cmd={ps(root, 'scripts\\install-launcher.ps1', '-StartAtLogon')} />
        <div className="mt-cmd">
          <div className="mt-cmd-label">Home Assistant token</div>
          <div className="muted mt-small">
            Stored with the snippet in the Home Assistant guide, step 16.{' '}
            <button type="button" className="mt-link" onClick={() => openGuide('home-assistant')}>Open the guide</button>
          </div>
        </div>
      </div>
    </Card>
  );
}

// ---------- folders ----------
function FoldersCard({ d }: { d: MaintenanceData }) {
  return (
    <Card className="mt-card" icon={<FolderOpen size={18} />} title="Logs and folders">
      <p className="muted">
        Logs are in the <a href="#monitoring">Monitoring tab</a> (Service logs: API, Keycloak, Zigbee2MQTT, router), masked like here.
        To open a folder on the PC, paste its path into Explorer.
      </p>
      <div className="mt-cmds">
        {d.logsDir && <CopyLine label="Logs folder" cmd={d.logsDir} />}
        {d.root && <CopyLine label="Home HQ folder" cmd={d.root} />}
        {!d.root && <p className="muted mt-small">Folder paths are only known when Home HQ runs via start.ps1.</p>}
      </div>
      <p className="muted mt-small">
        The Home HQ launcher (<code>scripts\launcher.ps1</code>) is still the way to start Home HQ when it is down; with logon start on you rarely need it.
      </p>
    </Card>
  );
}

function CopyLine({ label, cmd }: { label: string; cmd: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable (insecure context): the text is selectable */ }
  };
  return (
    <div className="mt-cmd">
      <div className="mt-cmd-label">{label}</div>
      <div className="mt-cmd-row">
        <code className="mt-cmd-text">{cmd}</code>
        <button type="button" className="btn btn-icon btn-ghost" onClick={copy} title="Copy" aria-label={`Copy: ${label}`}>
          {copied ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </div>
    </div>
  );
}
