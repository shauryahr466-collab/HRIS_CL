import { useState } from 'react';
import { Field, Input, Select } from '../ui';

/**
 * Common remarks. The user picks one, or picks "Other" and types the remark.
 * The stored text is the full remark, so reports and the audit trail stay
 * readable.
 */
export const REMARK_OPTIONS = [
  'Forgot to punch IN',
  'Forgot to punch OUT',
  'Device was not working',
  'Power cut',
  'Gate register verified',
  'Shift changed',
  'Official duty outside the site',
  'Worked on weekly off',
  'Checked against the attendance sheet',
  'Data entry mistake',
];

export default function RemarkChoice({
  label = 'Remarks',
  value,
  onChange,
  required,
  hint,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  hint?: string;
}) {
  const isPreset = REMARK_OPTIONS.includes(value);
  const [wantOther, setWantOther] = useState(false);
  const other = !isPreset && (wantOther || value !== '');
  const choice = isPreset ? value : other ? '__other' : '';

  return (
    <Field label={label} required={required} hint={other ? undefined : hint}>
      <Select
        value={choice}
        onChange={(e) => {
          const next = e.target.value;
          if (next === '__other') {
            setWantOther(true);
            onChange('');
          } else {
            setWantOther(false);
            onChange(next);
          }
        }}
      >
        <option value="">Select a remark</option>
        {REMARK_OPTIONS.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
        <option value="__other">Other (type your own)</option>
      </Select>
      {other ? (
        <Input
          style={{ marginTop: 6 }}
          placeholder="Type the remark"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : null}
    </Field>
  );
}
