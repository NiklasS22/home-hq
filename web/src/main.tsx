import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import './ui/ui.css';
import App from './App';
import { initAuth, keycloak, setLoginHint } from './lib/auth';
import { ApiError } from './lib/http';
import { accountApi } from './features/account/api';
import { firstRunApi, takeCodeFromUrl } from './features/onboarding/api';
import { FirstRunPage, FirstRunUnavailable } from './features/onboarding/FirstRunPage';

const root = createRoot(document.getElementById('root')!);

root.render(<div className="boot">Signing in…</div>);

/** False when the account is signed in but has neither the "user" nor the "admin" role yet. */
async function hasAccess(): Promise<boolean> {
  try {
    await accountApi.me();
    return true;
  } catch (err) {
    return !(err instanceof ApiError && err.status === 403);
  }
}

/** Before any login: a fresh install without an admin gets the welcome page instead of the login redirect. */
async function firstRun(): Promise<boolean> {
  const code = takeCodeFromUrl();
  let state;
  try { state = await firstRunApi.state(); } catch { return false; }
  if (!state || state.state === 'done') return false;
  const signIn = (username?: string) => {
    if (username) setLoginHint(username);
    root.render(<div className="boot">Signing in…</div>);
    startApp();
  };
  root.render(
    <StrictMode>
      {state.state === 'needed'
        ? <FirstRunPage state={state} initialCode={code} onSignIn={signIn} />
        : <FirstRunUnavailable message={state.message} onSignIn={() => signIn()} />}
    </StrictMode>,
  );
  return true;
}

firstRun().then((shown) => { if (!shown) startApp(); });

function startApp() {
initAuth()
  .then(hasAccess)
  .then((ok) =>
    root.render(
      ok ? (
        <StrictMode>
          <App />
        </StrictMode>
      ) : (
        <div className="boot boot-error">
          <h1>Waiting for access</h1>
          <p>You are signed in as <b>{keycloak().tokenParsed?.preferred_username ?? 'this account'}</b>, but the account has no access to Home HQ yet.</p>
          <p className="muted">Ask an admin to give it the "user" role (Manage users → Users → Role mapping), then sign out and back in.</p>
          <button className="btn" onClick={() => keycloak().logout({ redirectUri: location.origin })}>Sign out</button>
        </div>
      ),
    ),
  )
  .catch((err) =>
    root.render(
      <div className="boot boot-error">
        <h1>Could not reach the login server</h1>
        <p>{String(err?.message ?? err)}</p>
        <p className="muted">Check that Keycloak is running and that KEYCLOAK_PUBLIC_URL matches the address in your browser.</p>
        <button className="btn" onClick={() => location.reload()}>Retry</button>
      </div>,
    ),
  );
}
