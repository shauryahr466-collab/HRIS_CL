import { Button, Notice } from '../ui';

export default function FilterTag({ label, count, onClear }: { label: string; count?: number; onClear: () => void }) {
  if (!label) return null;
  return (
    <Notice tone="info">
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        {label}{count !== undefined ? ` — ${count} record${count === 1 ? '' : 's'}` : ''}
        <Button size="sm" onClick={onClear}>×</Button>
      </span>
    </Notice>
  );
}
