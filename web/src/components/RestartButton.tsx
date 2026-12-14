import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCw, X } from 'lucide-react';
import { api } from '../auth';
import './RestartButton.css';

type UpdateStatus = { state: 'running' | 'done' | 'failed'; message: string; from?: string; to?: string; startedAt: string; finishedAt?: string };
type UpdateInfo = { enabled: boolean; startedAt: string; commit: string | null; branch: string | null; status: UpdateStatus | null; log: string[] };
type Phase = 'idle' | 'confirm' | 'running' | 'failed';

/** Admin-only "Update and restart" entry for the user menu. Runs scripts/update.ps1 on the server. */
export function RestartButton() {
  const [phase, setPhase] = useState<Phase>('idle');
  return (
    <>
      <button onClick={() => setPhase('confirm')}><RotateCw size={15} />Update and restart</button>
      {phase !== 'idle' && createPortal(<RestartDialog phase={phase} setPhase={setPhase} />, document.body)}
    </>
  );
}

function RestartDialog({ phase, setPhase }: { phase: Phase; setPhase: (p: Phase) => void }) {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pull, setPull] = useState(true);
  const [step, setStep] = useState('Starting…');
  const bootId = useRef<string | null>(null);

  useEffect(() => {
    api<UpdateInfo>('/api/admin/update').then(setInfo).catch((e: Error) => setError(e.message));
  }, []);

  // While running: follow the status file, and reload once a new server process answers.
  useEffect(() => {
    if (phase !== 'running') return;
    const deadline = Date.now() + 10 * 60_000;
    const t = setInterval(async () => {
      if (Date.now() > deadline) { setError('No answer after 10 minutes. Check .local\\logs\\update.log on the PC.'); setPhase('failed'); return; }
      try {
        const h = await fetch('/api/health').then((r) => r.json() as Promise<{ startedAt?: string }>);
        if (bootId.current && h.startedAt && h.startedAt !== bootId.current) { location.reload(); return; }
        const u = await api<UpdateInfo>('/api/admin/update');
        setInfo(u);
        if (u.status) setStep(u.status.message);
        if (u.status?.state === 'failed') { setError(u.status.message); setPhase('failed'); }
      } catch {
        setStep('Dashboard is restarting…');
      }
    }, 2000);
    return () => clearInterval(t);
  }, [phase, setPhase]);

  async function start() {
    setError(null);
    try {
      bootId.current = info?.startedAt ?? null;
      await api('/api/admin/restart', { method: 'POST', body: JSON.stringify({ pull }) });
      setStep('Starting…');
      setPhase('running');
    } catch (e) { setError((e as Error).message); }
  }

  const busy = phase === 'running';
  const last = info?.status;
  return (
    <div className="rs-backdrop" onMouseDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget && !busy) setPhase('idle'); }}>
      <div className="rs-dialog" role="dialog" aria-modal="true" aria-labelledby="rs-title">
        <header className="rs-head">
          <h2 id="rs-title"><RotateCw size={18} />Update and restart</h2>
          {!busy && <button className="btn btn-icon btn-ghost" onClick={() => setPhase('idle')} aria-label="Close"><X size={16} /></button>}
        </header>

        {phase === 'confirm' && (
          <>
            <p className="muted">Pulls the latest main from GitHub, rebuilds the site and restarts the dashboard. Keycloak keeps running. The page reloads by itself when it is back, usually within a minute.</p>
            {info && (
              <dl className="rs-facts">
                <dt>Running</dt><dd className="mono">{info.branch ?? '?'} @ {info.commit ?? 'unknown'}</dd>
                {last && <><dt>Last update</dt><dd><span className={`chip ${last.state === 'failed' ? 'chip-bad' : last.state === 'done' ? 'chip-ok' : 'chip-info'}`}>{last.state}</span> {last.message}</dd></>}
              </dl>
            )}
            {info && !info.enabled && <p className="rs-error">Not available here: this only works when Home HQ runs on the Windows PC via start.ps1.</p>}
            <label className="rs-check"><input type="checkbox" checked={pull} onChange={(e) => setPull(e.target.checked)} />Pull latest main from GitHub first</label>
          </>
        )}

        {busy && <div className="rs-progress"><span className="rs-spin" /><span>{step}</span></div>}

        {phase === 'failed' && info?.log && info.log.length > 0 && <pre className="rs-log">{info.log.join('\n')}</pre>}
        {error && <p className="rs-error">{error}</p>}

        {!busy && (
          <footer className="rs-foot">
            <button className="btn" onClick={() => setPhase('idle')}>{phase === 'failed' ? 'Close' : 'Cancel'}</button>
            {phase === 'confirm' && <button className="btn btn-solid" disabled={!info?.enabled} onClick={start}><RotateCw size={15} />Restart now</button>}
            {phase === 'failed' && <button className="btn" onClick={() => { setError(null); setPhase('confirm'); }}>Try again</button>}
          </footer>
        )}
      </div>
    </div>
  );
}
