import { useId } from 'react';
import type { FlowNode } from './workflowModel';
import './WorkflowInspector.css';

type Field = {
  key: string;
  label: string;
  options?: string[];
  hint?: string;
  lines?: number;
  required?: boolean;
  limit?: number;
  range?: [number, number];
};
const fields: Record<FlowNode['kind'], Field[]> = {
  agent: [
    { key: 'role', label: 'Role', options: ['Refiner', 'Developer', 'Reviewer', 'Orchestrator'] },
    { key: 'provider', label: 'Provider', options: ['Codex', 'Claude Code'] },
    { key: 'model', label: 'Model', hint: 'Leave blank for the provider default.' },
    { key: 'prompt', label: 'Instructions', lines: 6, required: true, limit: 8000, hint: 'Describe the task, constraints and acceptance criteria.' },
    { key: 'output', label: 'Expected handoff', lines: 3, hint: 'What should the next step receive?' },
    { key: 'timeout', label: 'Time limit (minutes)', range: [1, 1440] },
  ],
  gate: [
    { key: 'question', label: 'Decision for the product owner', lines: 3, required: true },
    { key: 'criteria', label: 'Approval checklist', lines: 5, hint: 'Enter one check per line. Only the product owner can approve.' },
  ],
  action: [
    { key: 'action', label: 'Action', options: ['Update issue', 'Add comment', 'Open draft PR', 'Run checks', 'Deploy'] },
    { key: 'target', label: 'Target', hint: 'Issue, branch or environment for this action.' },
    { key: 'instructions', label: 'Parameters and constraints', lines: 5, hint: 'Keep credentials and personal information out of this field.' },
  ],
  branch: [
    { key: 'condition', label: 'Decision rule', lines: 3, required: true, hint: 'Write a yes or no question, such as “Did all CI checks pass?”' },
    { key: 'yes', label: 'Yes path label' },
    { key: 'no', label: 'No path label' },
  ],
  trigger: [
    { key: 'event', label: 'Start on', options: ['Manual start', 'Issue opened', 'Label added', 'Pull request updated', 'CI completed'] },
    { key: 'label', label: 'Issue label filter', limit: 50, hint: 'For example, stage:ready. Leave blank to match any label.' },
  ],
};

function ConfigField({ field, value, change }: { field: Field; value: string; change: (value: string) => void }) {
  const id = useId();
  const { required, hint, lines, options, range, limit = lines ? 2000 : 120 } = field;
  const error = required && !value.trim() ? 'Enter a value for this step.'
    : range && value && (!/^\d+$/.test(value) || Number(value) < range[0] || Number(value) > range[1])
      ? `Enter a whole number from ${range[0]} to ${range[1]}.`
      : value.length > limit ? `Use at most ${limit} characters.` : '';
  const props = {
    id, value, required,
    'aria-invalid': Boolean(error),
    'aria-describedby': error || hint ? id + '-note' : undefined,
    onChange: (event: { target: { value: string } }) => change(event.target.value),
  };
  return (
    <div className="wfi-field">
      <label htmlFor={id}>{field.label}{required && <span aria-hidden="true"> *</span>}</label>
      {options ? (
        <select {...props}>
          <option value="">Select an option</option>
          {value && !options.includes(value) && <option value={value}>{value}</option>}
          {options.map(option => <option key={option}>{option}</option>)}
        </select>
      ) : lines ? (
        <textarea {...props} rows={lines} maxLength={limit} />
      ) : (
        <input {...props} maxLength={limit} inputMode={range ? 'numeric' : 'text'} />
      )}
      {(error || hint) && <small id={id + '-note'} aria-live="polite">{error || hint}</small>}
    </div>
  );
}

export function WorkflowInspector({ node, update }: { node: FlowNode; update: (patch: Partial<FlowNode>) => void }) {
  const standard = fields[node.kind];
  const extra = Object.keys(node.config).filter(key => !standard.some(field => field.key === key))
    .map(key => ({ key, label: key.replace(/([A-Z])/g, ' $1').replace(/[_-]/g, ' '), lines: 3 }));
  return (
    <div className="wfi" key={node.id}>
      <ConfigField field={{ key: 'title', label: 'Step name', required: true, limit: 80 }}
        value={node.title} change={title => update({ title })} />
      <h4>{node.kind} settings</h4>
      {[...standard, ...extra].map(field => (
        <ConfigField key={field.key} field={field} value={node.config[field.key] ?? ''}
          change={value => update({ config: { ...node.config, [field.key]: value } })} />
      ))}
    </div>
  );
}
