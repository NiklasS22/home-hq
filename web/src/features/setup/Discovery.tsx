import { useEffect, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { Button, Callout } from '../../ui';
import { setupApi } from './api';
import type { DiscoveryNetwork, DiscoveryResult } from './types';

const MAX_NETWORKS = 2;

/**
 * Opt-in search of the local network for an integration's service: nothing is contacted until the admin ticks the
 * networks and clicks Search. A hit fills its values into the settings form.
 */
export function Discovery({ id, disabled, onPick }: { id: string; disabled?: boolean; onPick: (values: Record<string, unknown>) => void }) {
  const [networks, setNetworks] = useState<DiscoveryNetwork[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DiscoveryResult | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (disabled) return;
    let alive = true;
    setupApi.discoverNetworks(id).then(
      (r) => { if (alive) { setNetworks(r.networks); setChosen(r.networks.slice(0, MAX_NETWORKS).map((n) => n.id)); } },
      (e) => { if (alive) setError((e as Error).message); },
    );
    return () => { alive = false; };
  }, [id, disabled]);

  if (disabled) return <p className="muted">Only an admin can search the network.</p>;
  if (error && !networks) return <Callout tone="warn" title="Search not available">{error}</Callout>;
  if (!networks) return <p className="muted">Looking up this PC's networks…</p>;

  const toggle = (n: string) => setChosen((c) => (c.includes(n) ? c.filter((x) => x !== n) : [...c, n]));
  const search = async () => {
    setBusy(true); setError(null); setResult(null); setPicked(null);
    try { setResult(await setupApi.discover(id, chosen)); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="si-disc">
      <fieldset className="si-disc-nets" disabled={busy}>
        <legend className="muted">Search these networks (at most {MAX_NETWORKS})</legend>
        {networks.map((n) => (
          <label key={n.id}>
            <input type="checkbox" checked={chosen.includes(n.id)} onChange={() => toggle(n.id)}
              disabled={!chosen.includes(n.id) && chosen.length >= MAX_NETWORKS} />
            {n.label}
          </label>
        ))}
      </fieldset>
      <Button variant="accent" icon={<Search size={15} />} onClick={search} busy={busy} disabled={chosen.length === 0}>
        {busy ? 'Searching…' : 'Search'}
      </Button>
      {error && <Callout tone="bad">{error}</Callout>}
      {result && (result.found.length === 0 ? (
        <Callout tone="warn" title="Nothing found">
          Checked {result.scanned} addresses in {(result.ms / 1000).toFixed(1)} s. Check the earlier steps, or enter the address by
          hand below.
        </Callout>
      ) : (
        <Callout tone="ok" title={`Found ${result.found.length}`}>
          <ul className="si-disc-hits">
            {result.found.map((h) => (
              <li key={h.label}>
                <span>{h.label}</span>
                <Button icon={picked === h.label ? <Check size={15} /> : undefined} onClick={() => { setPicked(h.label); onPick(h.values); }}>
                  {picked === h.label ? 'Filled in below' : 'Use this'}
                </Button>
              </li>
            ))}
          </ul>
        </Callout>
      ))}
    </div>
  );
}
