import { useId } from 'react';
import { editSetting, modelsFor, paths, type FlowNode } from './workflowModel';
import './WorkflowInspector.css';

type Field = {
  key: string;
  label: string;
  options?: string[];
  empty?: string;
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
    { key: 'model', label: 'Model', empty: 'Provider default' },
    { key: 'prompt', label: 'Instructions', lines: 6, required: true, limit: 8000, hint: 'Describe the task, constraints and acceptance criteria.' },
    { key: 'output', label: 'Expected handoff', lines: 3, hint: 'What should the next step receive?' },
    { key: 'timeout', label: 'Time limit (minutes)', range: [1, 1440] },
    { key: 'routing', label: 'Output mode', options: ['Decision'], empty: 'Completion (default)' },
    { key: 'primaryLabel', label: 'First output', limit: 32 },
    { key: 'secondaryLabel', label: 'Second output', limit: 32 },
    { key: 'decisionRule', label: 'Decision question', lines: 2, required: true,
      hint: 'Yes follows the first path. No follows the second. An agent decision cannot approve a ticket or merge a PR.' },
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
          <option value="">{field.empty || 'Select an option'}</option>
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

const roles = new Map([
  ['Refiner', 'Clarifies requirements, risks and acceptance criteria.'],
  ['Developer', 'Implements the ticket and writes tests in its own worktree.'],
  ['Reviewer', 'Independently checks the changes and reports findings.'],
  ['Orchestrator', 'Assigns work and coordinates handoffs between agents.'],
]);

export function WorkflowInspector({ node, update }: { node: FlowNode; update: (patch: Partial<FlowNode>) => void }) {
  const standard = fields[node.kind];
  const c = node.config;
  const decision = c.routing === 'Decision';
  const visible = standard.filter(f => f.key !== 'decisionRule' || decision).map(f => {
    if (f.key === 'role') return { ...f, hint: (roles.get(c.role) || 'Choose a project role.') + ' Roles do not grant permissions.' };
    if (f.key === 'model') {
      const options = modelsFor(c.provider);
      const hint = c.model && !options.includes(c.model) ? 'Saved model outside this preset list. Choose another to replace it.'
        : options.length ? 'Design presets only. Account availability is not checked.' : 'Select a provider first.';
      return { ...f, options, hint };
    }
    if (f.key === 'routing') return { ...f, hint: decision
      ? 'Two valid outcomes. Existing connections keep their order.'
      : 'First path on success, second on failure. Rename either path below.' };
    if (f.key === 'primaryLabel' || f.key === 'secondaryLabel') {
      const i = f.key === 'primaryLabel' ? 0 : 1;
      return { ...f, hint: 'Port ' + (i + 1) + ' · ' + paths(node)[i] };
    }
    return f;
  });
  const outputFields = ['primaryLabel', 'secondaryLabel', 'primaryHandoff', 'secondaryHandoff'];
  const extra = Object.keys(node.config).filter(key => !outputFields.includes(key) && !standard.some(field => field.key === key))
    .map(key => ({ key, label: key.replace(/([A-Z])/g, ' $1').replace(/[_-]/g, ' '), lines: 3 }));
  return (
    <div className="wfi" key={node.id}>
      <ConfigField field={{ key: 'title', label: 'Step name', required: true, limit: 80 }}
        value={node.title} change={title => update({ title })} />
      <h4>{node.kind} settings</h4>
      {node.kind === 'gate' && <div className="wfi-field"><strong>Product owner only</strong>
        <small>You decide whether to approve or request revisions. Agents cannot approve.
          Set Ready on the issue and review the final pull request in Feature review. This editor only plans the pause.</small>
      </div>}
      {[...visible, ...extra].map(field => (
        <ConfigField key={field.key} field={field} value={node.config[field.key] ?? ''}
          change={value => update({ config: editSetting(c, field.key, value) })} />
      ))}
    </div>
  );
}
