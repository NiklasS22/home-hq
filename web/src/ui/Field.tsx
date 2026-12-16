import { useState, type ReactNode } from 'react';
import { Eye, EyeOff, KeyRound, Undo2 } from 'lucide-react';
import { isSecretState, type FieldSpec } from './formModel';

type FieldProps = {
  field: FieldSpec;
  value: unknown;
  /** The value loaded from the server, so a changed secret can be undone. */
  initial?: unknown;
  onChange: (v: unknown) => void;
  onBlur?: () => void;
  error?: string | null;
  readOnly?: boolean;
  id: string;
};

/** One labelled input for a schema field, with help text and a plain-language error. */
export function Field({ field, value, initial, onChange, onBlur, error, readOnly, id }: FieldProps) {
  const helpId = `${id}-help`;
  const errId = `${id}-err`;
  const describedBy = [field.help && helpId, error && errId].filter(Boolean).join(' ') || undefined;
  const common = { id, onBlur, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy, disabled: readOnly };

  let input: ReactNode;
  switch (field.type) {
    case 'boolean':
      return (
        <div className={`ui-field ui-field-bool ${error ? 'has-error' : ''}`}>
          <label className="ui-switch">
            <input type="checkbox" role="switch" checked={value === true} onChange={(e) => onChange(e.target.checked)} {...common} />
            <span className="ui-switch-track" aria-hidden><span /></span>
            <span className="ui-field-label">{field.label}</span>
          </label>
          {field.help && <div id={helpId} className="ui-field-help">{field.help}</div>}
        </div>
      );
    case 'select':
      input = (
        <select className="ui-input" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} {...common}>
          {!field.required && <option value="">–</option>}
          {(field.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
      break;
    case 'secret':
      input = <SecretInput value={value} initial={initial} onChange={onChange} required={field.required} placeholder={field.placeholder} {...common} />;
      break;
    case 'number':
      input = (
        <input className="ui-input ui-input-num" type="number" inputMode="numeric" min={field.min} max={field.max} placeholder={field.placeholder}
          value={value == null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} {...common} />
      );
      break;
    default:
      input = (
        <input className={`ui-input ${field.type === 'url' || field.type === 'host' ? 'mono' : ''}`} type={field.type === 'url' ? 'url' : 'text'}
          inputMode={field.type === 'url' ? 'url' : undefined} spellCheck={false} autoComplete="off" placeholder={field.placeholder}
          value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} {...common} />
      );
  }

  return (
    <div className={`ui-field ${error ? 'has-error' : ''}`}>
      <label className="ui-field-label" htmlFor={id}>
        {field.label}{!field.required && <span className="ui-field-opt"> (optional)</span>}
      </label>
      {input}
      {field.help && <div id={helpId} className="ui-field-help">{field.help}</div>}
      {error && <div id={errId} className="ui-field-error" role="alert">{error}</div>}
    </div>
  );
}

/**
 * Write-only secret: a stored value is never shown, only that one exists. It can be replaced or removed;
 * the change is undoable until the form is saved.
 */
function SecretInput({ value, initial, onChange, required, placeholder, id, disabled, ...aria }: {
  value: unknown; initial?: unknown; onChange: (v: unknown) => void; required?: boolean; placeholder?: string;
  id: string; disabled?: boolean; onBlur?: () => void; 'aria-invalid'?: boolean; 'aria-describedby'?: string;
}) {
  const [visible, setVisible] = useState(false);
  const stored = isSecretState(initial) && initial.set;
  const undo = () => onChange(isSecretState(initial) ? initial : { set: false });

  if (isSecretState(value) && value.set) {
    return (
      <div className="ui-secret-stored">
        <KeyRound size={14} aria-hidden /><span>Saved</span><span className="muted">(hidden for safety)</span>
        <span className="spacer" />
        {!disabled && <button type="button" className="btn btn-ghost" onClick={() => onChange('')}>Replace</button>}
        {!disabled && !required && <button type="button" className="btn btn-ghost" onClick={() => onChange(null)}>Remove</button>}
      </div>
    );
  }
  if (value === null) {
    return (
      <div className="ui-secret-stored ui-secret-removed">
        <span>Will be removed when you save.</span>
        <span className="spacer" />
        <button type="button" className="btn btn-ghost" onClick={undo}><Undo2 size={14} />Undo</button>
      </div>
    );
  }
  return (
    <div className="ui-secret">
      <input className="ui-input mono" id={id} type={visible ? 'text' : 'password'} autoComplete="new-password" spellCheck={false}
        placeholder={placeholder ?? (stored ? 'Type the new value' : '')} value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value)} disabled={disabled} {...aria} />
      <button type="button" className="btn btn-icon btn-ghost" onClick={() => setVisible((v) => !v)} disabled={disabled}
        title={visible ? 'Hide what you typed' : 'Show what you typed'} aria-label={visible ? 'Hide what you typed' : 'Show what you typed'}>
        {visible ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
      {stored && <button type="button" className="btn btn-ghost" onClick={undo}>Keep saved</button>}
    </div>
  );
}
