import { useId, useState } from 'react';
import { Field } from './Field';
import type { FieldSpec, FormErrors, FormValues } from './formModel';

/**
 * Inputs built from a field schema. The parent owns the values and errors (see formModel's `validate`);
 * an error shows once its field was left or `showAllErrors` is set (after a submit attempt).
 */
export function SchemaForm({ fields, values, initial, errors, onChange, readOnly, showAllErrors }: {
  fields: FieldSpec[];
  values: FormValues;
  initial?: FormValues;
  errors: FormErrors;
  onChange: (values: FormValues) => void;
  readOnly?: boolean;
  showAllErrors?: boolean;
}) {
  const id = useId();
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  return (
    <div className="ui-form">
      {fields.map((f) => (
        <Field
          key={f.key}
          id={`${id}-${f.key}`}
          field={f}
          value={values[f.key]}
          initial={initial?.[f.key]}
          readOnly={readOnly}
          error={showAllErrors || touched.has(f.key) ? errors[f.key] : null}
          onBlur={() => setTouched((t) => (t.has(f.key) ? t : new Set(t).add(f.key)))}
          onChange={(v) => onChange({ ...values, [f.key]: v })}
        />
      ))}
    </div>
  );
}
