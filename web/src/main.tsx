import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { initAuth } from './auth';

const root = createRoot(document.getElementById('root')!);

root.render(<div className="boot">Signing in…</div>);

initAuth()
  .then(() =>
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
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
