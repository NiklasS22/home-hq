import { useState, type FormEvent, type ReactNode } from 'react';
import { House, KeyRound, LogIn, UserPlus } from 'lucide-react';
import { Button, Callout } from '../../ui';
import { FirstRunError, firstRunApi, passwordProblem, type FirstRunState, type NewAdmin } from './api';
import './Onboarding.css';

const EMPTY: NewAdmin = { username: '', email: '', firstName: '', lastName: '', password: '' };

/**
 * Welcome page of a fresh install, shown instead of the login while no admin exists: the setup code from the
 * start window proves this is the owner, then the first admin account is created.
 */
export function FirstRunPage({ state, initialCode, onSignIn }: {
  state: Extract<FirstRunState, { state: 'needed' }>;
  initialCode: string;
  onSignIn: (username?: string) => void;
}) {
  const [code, setCode] = useState(initialCode);
  const [codeOk, setCodeOk] = useState(false);
  const [admin, setAdmin] = useState<NewAdmin>(EMPTY);
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<string | null>(null);

  const fail = (e: unknown) => {
    if (e instanceof FirstRunError) {
      if (e.code === 'bad_code' || e.code === 'rate_limited') setCodeOk(false);
      if (e.code === 'done') { setCreated(''); return; }
      setFields(e.fields ?? {});
      setError(e.message);
    } else setError('Home HQ did not answer. Check that it is running, then try again.');
  };

  const submitCode = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true); setError(null);
    try { await firstRunApi.checkCode(code); setCodeOk(true); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const submitAdmin = async (ev: FormEvent) => {
    ev.preventDefault();
    const local: Record<string, string> = {};
    const pw = passwordProblem(admin);
    if (pw) local.password = pw;
    else if (repeat !== admin.password) local.repeat = 'The two passwords are not the same.';
    setFields(local); setError(null);
    if (Object.keys(local).length) return;
    setBusy(true);
    try { setCreated((await firstRunApi.createAdmin(code, admin)).username); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const set = (k: keyof NewAdmin) => (v: string) => setAdmin((a) => ({ ...a, [k]: v }));

  if (created != null) {
    return (
      <Shell step={3}>
        <Callout tone="ok" title={created ? `Your admin account "${created}" is ready` : 'Home HQ already has an admin'}>
          Sign in with it now. After signing in, a short checklist shows what to connect next.
        </Callout>
        <Button variant="solid" icon={<LogIn size={15} />} onClick={() => onSignIn(created || undefined)} autoFocus>Sign in</Button>
      </Shell>
    );
  }

  if (!codeOk) {
    return (
      <Shell step={1}>
        <p>This Home HQ is new and has no account yet. First, show that it is yours with the <b>setup code</b>.</p>
        <Callout tone="tip" title="Where is the setup code?">
          It is shown in the window that started Home HQ (the "Start Home HQ" icon on the desktop or <code>start.ps1</code>),
          as four groups like <code>K7Q2M-…</code>. {!state.codeIssued && 'No code has been made yet: start Home HQ again to get one. '}
          Lost it? In the Home HQ launcher click <b>New setup code</b>, or run
          <code> powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1 -SetupCode</code> in the Home HQ folder.
        </Callout>
        <form className="fr-form" onSubmit={submitCode}>
          <Input id="fr-code" label="Setup code" value={code} onChange={setCode} mono autoFocus autoComplete="off" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" />
          {error && <Callout tone="bad">{error}</Callout>}
          <div className="fr-actions"><Button type="submit" variant="solid" busy={busy} disabled={!code.trim()} icon={<KeyRound size={15} />}>Continue</Button></div>
        </form>
      </Shell>
    );
  }

  return (
    <Shell step={2}>
      <p>Create your admin account. You sign in with it, and it can set up Home HQ, approve changes and let other people in.</p>
      <form className="fr-form" onSubmit={submitAdmin} noValidate>
        <div className="fr-row">
          <Input id="fr-first" label="First name" value={admin.firstName} onChange={set('firstName')} error={fields.firstName} autoComplete="given-name" autoFocus />
          <Input id="fr-last" label="Last name" value={admin.lastName} onChange={set('lastName')} error={fields.lastName} autoComplete="family-name" />
        </div>
        <Input id="fr-user" label="Username" value={admin.username} onChange={(v) => set('username')(v.toLowerCase())} error={fields.username} autoComplete="username"
          help="What you type to sign in: lowercase letters, digits and . _ -" mono />
        <Input id="fr-email" label="Email" type="email" value={admin.email} onChange={set('email')} error={fields.email} autoComplete="email"
          help="Only stored in Home HQ's login server; nothing is sent to it." />
        <Input id="fr-pw" label="Password" type="password" value={admin.password} onChange={set('password')} error={fields.password} autoComplete="new-password"
          help="At least 10 characters, not your username or email. A few words in a row are easy to remember." />
        <Input id="fr-pw2" label="Repeat the password" type="password" value={repeat} onChange={setRepeat} error={fields.repeat} autoComplete="new-password" />
        {error && <Callout tone="bad">{error}</Callout>}
        <div className="fr-actions"><Button type="submit" variant="solid" busy={busy} icon={<UserPlus size={15} />}>Create admin account</Button></div>
      </form>
    </Shell>
  );
}

/** Shown when the first-run state cannot be determined (user management off or Keycloak down). */
export function FirstRunUnavailable({ message, onSignIn }: { message: string; onSignIn: () => void }) {
  return (
    <Shell>
      <Callout tone="warn" title="Home HQ cannot check its accounts right now">{message}</Callout>
      <div className="fr-actions">
        <Button onClick={() => location.reload()}>Try again</Button>
        <Button variant="ghost" icon={<LogIn size={15} />} onClick={onSignIn}>I already have an account: sign in</Button>
      </div>
    </Shell>
  );
}

function Shell({ step, children }: { step?: 1 | 2 | 3; children: ReactNode }) {
  const steps = ['Setup code', 'Admin account', 'Sign in'];
  return (
    <main className="fr">
      <div className="fr-card">
        <h1 className="fr-title"><span className="brand-mark"><House size={17} /></span>Welcome to Home HQ</h1>
        {step && (
          <ol className="fr-steps" aria-label="First start">
            {steps.map((s, i) => (
              <li key={s} className={i + 1 < step ? 'done' : i + 1 === step ? 'on' : ''} aria-current={i + 1 === step ? 'step' : undefined}>
                <span className="fr-num">{i + 1}</span>{s}
              </li>
            ))}
          </ol>
        )}
        {children}
      </div>
    </main>
  );
}

function Input({ id, label, value, onChange, error, help, mono, type = 'text', ...rest }: {
  id: string; label: string; value: string; onChange: (v: string) => void; error?: string; help?: string; mono?: boolean;
  type?: string; autoComplete?: string; autoFocus?: boolean; placeholder?: string;
}) {
  const describedBy = [help && `${id}-help`, error && `${id}-err`].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`ui-field ${error ? 'has-error' : ''}`}>
      <label className="ui-field-label" htmlFor={id}>{label}</label>
      <input id={id} className={`ui-input ${mono ? 'mono' : ''}`} type={type} value={value} spellCheck={false}
        onChange={(e) => onChange(e.target.value)} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...rest} />
      {help && <div id={`${id}-help`} className="ui-field-help">{help}</div>}
      {error && <div id={`${id}-err`} className="ui-field-error" role="alert">{error}</div>}
    </div>
  );
}
