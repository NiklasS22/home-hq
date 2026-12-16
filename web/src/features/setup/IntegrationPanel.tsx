import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, BookOpen, PlugZap, Save, Settings2, Trash2, Undo2 } from 'lucide-react';
import { Button, ButtonLink, Callout, Card, Loading, SchemaForm, StatusPill, Wizard, initialValues, toPayload, validate, type FormValues, type WizardStep } from '../../ui';
import { Markdown, parseMarkdown, PLAIN_MD } from '../../lib/markdown';
import { ApiError, fieldMessages } from '../../lib/http';
import { useIsAdmin } from '../account/useIsAdmin';
import { refreshSetup, setupApi, ServerUpdateNeeded } from './api';
import { Discovery } from './Discovery';
import { PreviewBadge } from './PreviewBadge';
import { STATUS } from './status';
import { StepCheck } from './StepCheck';
import { TestChecks } from './TestChecks';
import type { CheckResult, IntegrationDetail, TestResult } from './types';

/** One integration (keyed by id by the caller, so state starts fresh per integration), rendered only from what the server sends: status, guide steps and a settings form from its schema. */
export function IntegrationPanel({ id }: { id: string }) {
  const [detail, setDetail] = useState<IntegrationDetail | null>(null);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let alive = true;
    setupApi.integration(id).then(
      (r) => { if (alive) { setDetail(r.value); setPreview(r.preview); } },
      (e) => { if (alive) setError(e); },
    );
    return () => { alive = false; };
  }, [id]);

  if (error) {
    return (
      <Card icon={<Settings2 size={18} />} title="Integration">
        <Callout tone={error instanceof ServerUpdateNeeded ? 'warn' : 'bad'} title={error instanceof ServerUpdateNeeded ? 'Server update needed' : 'Could not load this integration'}>
          {(error as Error).message}
        </Callout>
      </Card>
    );
  }
  if (!detail) return <Card icon={<Settings2 size={18} />} title="Integration"><Loading /></Card>;
  return <IntegrationEditor key={detail.id} detail={detail} preview={preview} onChange={setDetail} />;
}

function IntegrationEditor({ detail, preview, onChange }: { detail: IntegrationDetail; preview: boolean; onChange: (d: IntegrationDetail) => void }) {
  const isAdmin = useIsAdmin();
  const fields = detail.schema.fields;
  const initial = useMemo(() => initialValues(fields, detail.values), [fields, detail.values]);
  const [values, setValues] = useState<FormValues>(initial);
  const [showAllErrors, setShowAllErrors] = useState(false);
  const [busy, setBusy] = useState<'test' | 'save' | 'remove' | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [step, setStep] = useState(0);
  const [checks, setChecks] = useState<Record<string, CheckResult>>({});
  /** Field messages from the last server answer; cleared on the next edit. */
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [guideOpen, setGuideOpen] = useState(detail.status !== 'ok');
  const formRef = useRef<HTMLDivElement>(null);

  const fromEnv = detail.configuredBy === 'env';
  const readOnly = !isAdmin || fromEnv;
  const errors = { ...serverErrors, ...validate(fields, values, initial) };
  const payload = toPayload(fields, values);
  const dirty = JSON.stringify(payload) !== JSON.stringify(toPayload(fields, initial));
  const st = STATUS[detail.status];

  const runTest = async () => {
    if (!fromEnv && Object.keys(errors).length) { setShowAllErrors(true); setTest(null); return; }
    setBusy('test'); setNotice(null);
    try {
      const result = await setupApi.test(detail.id, fromEnv ? undefined : payload);
      const fieldErrors = fieldMessages((result.details as { fields?: unknown } | undefined)?.fields);
      if (fieldErrors) { setServerErrors(fieldErrors); setShowAllErrors(true); }
      setTest(result);
    } catch (e) {
      setTest({ ok: false, message: (e as Error).message });
    } finally { setBusy(null); }
  };

  const save = async () => {
    if (Object.keys(errors).length) { setShowAllErrors(true); return; }
    setBusy('save'); setNotice(null);
    try {
      const next = await setupApi.save(detail.id, payload);
      onChange(next);
      setValues(initialValues(next.schema.fields, next.values));
      setShowAllErrors(false);
      setNotice({ tone: 'ok', text: 'Saved. Home HQ uses the new settings right away.' });
      refreshSetup();
    } catch (e) {
      if (e instanceof ApiError && e.fields) { setServerErrors(e.fields); setShowAllErrors(true); }
      setNotice({ tone: 'bad', text: `Not saved: ${(e as Error).message}` });
    } finally { setBusy(null); }
  };

  const remove = async () => {
    if (!confirm(`Disconnect ${detail.name}? Its saved settings, including any secrets, are deleted. You can set it up again later.`)) return;
    setBusy('remove'); setNotice(null); setTest(null);
    try {
      const next = await setupApi.remove(detail.id);
      onChange(next);
      setValues(initialValues(next.schema.fields, next.values));
      refreshSetup();
    } catch (e) {
      setNotice({ tone: 'bad', text: `Not disconnected: ${(e as Error).message}` });
    } finally { setBusy(null); }
  };

  const testButton = (
    <Button variant="accent" icon={<PlugZap size={15} />} onClick={runTest} busy={busy === 'test'} disabled={!isAdmin || busy != null}
      title={isAdmin ? 'Try the settings in the form without saving them' : 'Only admins can test'}>
      Test connection
    </Button>
  );
  const testResult = test && (
    <Callout tone={test.ok ? 'ok' : 'bad'} title={test.ok ? 'Connection works' : 'Connection failed'}>
      <p>{test.message}</p>
      <TestChecks checks={test.checks} />
      {test.details != null && <Details value={test.details} />}
    </Callout>
  );

  const applyFill = (fill: Record<string, unknown>) => {
    setValues((v) => ({ ...v, ...fill })); setNotice(null); setTest(null); setServerErrors({});
  };

  const guide = detail.guide ?? [];
  const steps: WizardStep[] = guide.map((g, i) => {
    const live = g.check && g.check !== 'test' ? g.check : null;
    const result = g.check === 'test' ? test : live ? checks[live] : null;
    return {
      title: g.title,
      state: result && !(result as CheckResult).pending ? (result.ok ? 'done' : 'failed') : detail.status === 'ok' || i < step ? 'done' : 'todo',
      content: (
        <div className="si-step">
          <Markdown blocks={parseMarkdown(g.body).blocks} ctx={PLAIN_MD} />
          {g.check === 'test' && <div className="si-step-test">{testButton}{testResult}</div>}
          {live && (
            <StepCheck key={live} integration={detail.id} check={live} watch={g.watch} fields={fields} canRun={!!isAdmin}
              payload={() => (fromEnv ? undefined : payload)} result={checks[live]}
              onResult={(r) => setChecks((c) => ({ ...c, [live]: r }))} onFill={applyFill} />
          )}
          {g.discover && (
            <Discovery id={detail.id} disabled={readOnly} onPick={(v) => { setValues((cur) => ({ ...cur, ...v })); setTest(null); setServerErrors({}); }} />
          )}
          {g.link?.href.startsWith('#') && <ButtonLink variant="accent" href={g.link.href}>{g.link.label}<ArrowRight size={15} /></ButtonLink>}
        </div>
      ),
    };
  });

  return (
    <Card
      className="si"
      icon={<Settings2 size={18} />}
      title={<>{detail.name}<StatusPill tone={st.tone}>{st.label}</StatusPill>{preview && <PreviewBadge />}</>}
      actions={isAdmin && !fromEnv && detail.status !== 'unconfigured' && (
        <Button variant="danger" icon={<Trash2 size={15} />} onClick={remove} busy={busy === 'remove'} disabled={busy != null}>Disconnect</Button>
      )}
    >
      <div className="si-body">
        <p className="si-desc">{detail.description}</p>
        {detail.message && <Callout tone={st.tone === 'bad' ? 'bad' : st.tone === 'warn' ? 'warn' : 'info'}>{detail.message}</Callout>}
        {fromEnv && (
          <Callout tone="info" title="Set in the server's .env file">
            These settings come from the <code>.env</code> file on the Home HQ PC, so they can't be changed here. To manage them in the
            app instead, delete these lines from <code>.env</code> and restart Home HQ.
          </Callout>
        )}
        {isAdmin === false && !fromEnv && <Callout tone="info">Only an admin can change these settings. You can look, but not edit.</Callout>}

        {steps.length > 0 && (
          <details className="si-guide" open={guideOpen} onToggle={(e) => setGuideOpen(e.currentTarget.open)}>
            <summary><BookOpen size={15} />How to set it up ({steps.length} steps)</summary>
            <Wizard steps={steps} index={step} onIndex={setStep} label={`${detail.name} setup steps`}
              finish={<Button variant="accent" onClick={() => formRef.current?.querySelector<HTMLElement>('input, select')?.focus()}>Go to the settings</Button>} />
          </details>
        )}

        <section className="si-settings" ref={formRef} aria-label="Settings">
          <h3 className="si-h">Settings</h3>
          {fields.length === 0 ? <p className="muted">Nothing to fill in.</p> : (
            <SchemaForm fields={fields} values={values} initial={initial} errors={errors} onChange={(v) => { setValues(v); setNotice(null); setTest(null); setServerErrors({}); }}
              readOnly={readOnly} showAllErrors={showAllErrors} />
          )}
          {(!guideOpen || guide[step]?.check !== 'test') && testResult}
          {notice && <Callout tone={notice.tone}>{notice.text}</Callout>}
          {isAdmin && (
            <div className="si-actions">
              {testButton}
              {!fromEnv && (
                <>
                  <span className="spacer" />
                  {dirty && <Button variant="ghost" icon={<Undo2 size={15} />} onClick={() => { setValues(initial); setShowAllErrors(false); }} disabled={busy != null}>Undo changes</Button>}
                  <Button variant="solid" icon={<Save size={15} />} onClick={save} busy={busy === 'save'} disabled={busy != null || (!dirty && detail.status !== 'unconfigured')}>Save</Button>
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </Card>
  );
}

/** Test details from the server: shown as text only, whatever their shape. */
function Details({ value }: { value: unknown }) {
  if (typeof value === 'string') return <p className="muted">{value}</p>;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return (
      <dl className="si-details">
        {Object.entries(value).map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd className="mono">{typeof v === 'string' ? v : JSON.stringify(v)}</dd></div>
        ))}
      </dl>
    );
  }
  return <pre className="si-pre mono">{JSON.stringify(value, null, 2)}</pre>;
}
