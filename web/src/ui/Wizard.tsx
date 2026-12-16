import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react';
import { Button } from './Button';

export type StepState = 'todo' | 'done' | 'failed';
export type StepperItem = { title: string; state?: StepState };

/** Numbered steps; every step can be opened directly, so nobody gets stuck behind a step they already did. */
export function Stepper({ steps, current, onSelect, label = 'Steps' }: {
  steps: StepperItem[]; current: number; onSelect?: (i: number) => void; label?: string;
}) {
  return (
    <ol className="ui-stepper" aria-label={label}>
      {steps.map((s, i) => {
        const state = s.state ?? 'todo';
        return (
          <li key={i} className={`ui-step ui-step-${state} ${i === current ? 'is-current' : ''}`}>
            <button type="button" onClick={() => onSelect?.(i)} disabled={!onSelect} aria-current={i === current ? 'step' : undefined}
              title={state === 'done' ? `${s.title} (done)` : state === 'failed' ? `${s.title} (needs attention)` : s.title}>
              <span className="ui-step-num" aria-hidden>
                {state === 'done' ? <Check size={13} /> : state === 'failed' ? <X size={13} /> : i + 1}
              </span>
              <span className="ui-step-title">{s.title}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

export type WizardStep = StepperItem & { content: ReactNode };

/** Step-by-step flow: a stepper on top, one step at a time, Back and Next at the bottom. The parent owns `index`. */
export function Wizard({ steps, index, onIndex, label, finish }: {
  steps: WizardStep[];
  index: number;
  onIndex: (i: number) => void;
  label?: string;
  /** Shown instead of "Next" on the last step. */
  finish?: ReactNode;
}) {
  const i = Math.min(Math.max(index, 0), steps.length - 1);
  const step = steps[i];
  if (!step) return null;
  const last = i === steps.length - 1;
  return (
    <div className="ui-wizard">
      <Stepper steps={steps} current={i} onSelect={onIndex} label={label} />
      <div className="ui-wizard-body">
        <h3 className="ui-wizard-title"><span className="muted">Step {i + 1} of {steps.length}</span>{step.title}</h3>
        {step.content}
      </div>
      <div className="ui-wizard-nav">
        <Button icon={<ArrowLeft size={15} />} onClick={() => onIndex(i - 1)} disabled={i === 0}>Back</Button>
        <span className="spacer" />
        {last ? finish : <Button variant="accent" onClick={() => onIndex(i + 1)}>Next<ArrowRight size={15} /></Button>}
      </div>
    </div>
  );
}
