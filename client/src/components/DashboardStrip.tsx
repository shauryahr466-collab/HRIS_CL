import { Link } from 'react-router-dom';

export default function DashboardStrip({ items }: { items: { label: string; value: any; to: string }[] }) {
  const visible = (items || []).filter((it) => {
    const v = it?.value;
    // A real count of 0 is valid information and must be shown. Only hide a
    // value that is genuinely unknown.
    if (v === null || v === undefined) return false;
    return true;
  });
  if (!visible.length) return null;
  return (
    <div style={{ display: 'flex', gap: 16, padding: '8px 16px', background: '#f1f5f9', borderBottom: '1px solid #e2e8f0', flexWrap: 'wrap' }}>
      {visible.map((it, i) => (
        <Link key={i} to={it.to} style={{ textDecoration: 'none', color: '#1e3a5f' }}>
          <span style={{ fontWeight: 600 }}>{it.label}:</span> {it.value}
        </Link>
      ))}
    </div>
  );
}