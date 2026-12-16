import { useEffect, useRef, useState } from 'react';
import { Check, Copy, RefreshCw, Wand2 } from 'lucide-react';
import { Button, Callout } from '../../ui';
import type { FieldSpec } from '../../ui/formModel';
import { setupApi } from './api';
import type { CheckResult } from './types';

/**
 * A guide step's live check: runs when the step opens, again on "Check again", and every `watch` seconds while the
 * result is pending. Suggested values (`fill`) are applied to the form only when the owner presses "Use this".
 */
export function StepCheck({ integration, check, watch, fields, payload, canRun, result, onResult, onFill }: {
  integration: string;
  check: string;
  watch?: number;
  fields: FieldSpec[];
  /** The form's current (unsaved) values, read when the check runs. */
  payload: () => Record<string, unknown> | undefined;
  canRun: boolean;
  result?: CheckResult;
  onResult: (r: CheckResult) => void;
  onFill: (values: Record<string, unknown>) => void;
}) {
  const [runs, setRuns] = useState(0);
  const [finished, setFinished] = useState(-1);
  const busy = finished !== runs;
  const latest = useRef({ payload, onResult });
  useEffect(() => { latest.current = { payload, onResult }; });

  useEffect(() => {
    if (!canRun) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setupApi.check(integration, check, latest.current.payload())
      .catch((e: Error): CheckResult => ({ ok: false, message: e.message }))
      .then((r) => {
        if (!alive) return;
        setFinished(runs);
        latest.current.onResult(r);
        if (r.pending && watch) timer = setTimeout(() => setRuns((n) => n + 1), watch * 1000);
      });
    return () => { alive = false; clearTimeout(timer); };
  }, [integration, check, watch, canRun, runs]);

  const again = (
    <Button icon={<RefreshCw size={15} />} onClick={() => setRuns((n) => n + 1)} busy={busy && !result?.pending} disabled={!canRun}
      title={canRun ? 'Run this check again with the values in the form' : 'Only admins can run checks'}>
      Check again
    </Button>
  );
  if (!canRun) return <div className="si-step-test"><p className="muted">Only an admin can run this check.</p></div>;

  const fill = result?.fill && Object.keys(result.fill).length ? result.fill : null;
  const label = (k: string) => fields.find((f) => f.key === k)?.label ?? k;
  const secret = (k: string) => fields.find((f) => f.key === k)?.type === 'secret';
  return (
    <div className="si-step-test">
      {again}
      {!result ? <p className="muted">Checking…</p> : (
        <Callout tone={result.ok ? 'ok' : result.pending ? 'info' : 'bad'}
          title={result.ok ? 'Done' : result.pending ? (watch ? `Waiting… (checking every ${watch} s)` : 'Waiting…') : 'Not yet'}>
          <p>{result.message}</p>
          {fill && (
            <div className="si-fill">
              <span>Suggested: {Object.entries(fill).map(([k, v]) => `${label(k)} = ${secret(k) ? 'a new random value' : String(v)}`).join(', ')}</span>
              <Button variant="accent" icon={<Wand2 size={15} />} onClick={() => { onFill(fill); setRuns((n) => n + 1); }}>Use this</Button>
            </div>
          )}
          {result.command && <CopyCommand cmd={result.command} />}
        </Callout>
      )}
    </div>
  );
}

function CopyCommand({ cmd }: { cmd: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard unavailable (insecure context): the text is selectable */ }
  };
  return (
    <div className="si-cmd">
      <code className="mono">{cmd}</code>
      <button type="button" className="btn btn-icon btn-ghost" onClick={copy} title="Copy the command" aria-label="Copy the command">
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </button>
    </div>
  );
}
