import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { adToBs, bsDateLabel, bsDateLabelNepali, bsToAd } from './bs';

// ---------------------------------------------------------------- toasts
type ToastKind = 'success' | 'error' | 'info';
interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}
const ToastContext = createContext<{ push: (kind: ToastKind, message: string) => void } | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const idRef = useRef(1);

  const push = useCallback((kind: ToastKind, message: string) => {
    const id = idRef.current++;
    setItems((prev) => [...prev, { id, kind, message }]);
    setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), kind === 'error' ? 7000 : 4000);
  }, []);

  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      <div className="toast-stack" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            <span className="toast-dot" />
            <span>{t.message}</span>
            <button className="toast-close" onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))} aria-label="Dismiss">
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast requires ToastProvider');
  return {
    success: (m: string) => ctx.push('success', m),
    error: (m: string) => ctx.push('error', m),
    info: (m: string) => ctx.push('info', m),
  };
}

// ---------------------------------------------------------------- basic controls
export function Button({
  children,
  variant = 'secondary',
  size = 'md',
  loading,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'; size?: 'sm' | 'md'; loading?: boolean }) {
  return (
    <button {...rest} className={`btn btn-${variant} btn-${size} ${rest.className ?? ''}`} disabled={rest.disabled || loading}>
      {loading ? <span className="btn-spinner" /> : null}
      {children}
    </button>
  );
}

export function Card({ children, className = '', pad = true }: { children: React.ReactNode; className?: string; pad?: boolean }) {
  return <div className={`card ${pad ? 'card-pad' : ''} ${className}`}>{children}</div>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </div>
  );
}

export function StatCard({ label, value, tone = 'default', hint }: { label: string; value: React.ReactNode; tone?: string; hint?: string }) {
  return (
    <div className={`stat-card tone-${tone}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </div>
  );
}

export function Field({ label, children, hint, error, required }: { label: string; children: React.ReactNode; hint?: string; error?: string; required?: boolean }) {
  return (
    <label className="field">
      <span className="field-label">
        {label} {required ? <em>*</em> : null}
      </span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
      {error ? <span className="field-error">{error}</span> : null}
    </label>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`input ${props.className ?? ''}`} />;
}
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`input ${props.className ?? ''}`} />;
}
export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`input textarea ${props.className ?? ''}`} />;
}

/**
 * A date control that accepts either an AD picker or a typed Bikram Sambat date
 * (YYYY-MM-DD) and always reports an AD date to the caller, while showing both
 * calendars underneath in English and Nepali.
 */
export function DateField({
  label,
  value,
  onChange,
  required,
  hint,
  error,
  className = '',
  min,
  max,
  compact,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  hint?: string;
  error?: string;
  className?: string;
  min?: string;
  max?: string;
  /** Filter/header variant: no hint line, so it lines up with selects and buttons. */
  compact?: boolean;
}) {
  const [bsText, setBsText] = useState(value ? adToBs(value) : '');
  const [bsError, setBsError] = useState('');
  const emitted = useRef('');

  useEffect(() => {
    if (value && value === emitted.current) return;
    setBsText(value ? adToBs(value) : '');
    setBsError('');
  }, [value]);

  function changeBs(text: string) {
    setBsText(text);
    if (!text.trim()) {
      setBsError('');
      return;
    }
    const ad = bsToAd(text);
    if (!ad) {
      setBsError('BS date must be YYYY-MM-DD (e.g. 2083-08-11)');
      return;
    }
    setBsError('');
    emitted.current = ad;
    onChange(ad);
  }

  return (
    <label className={`field date-field ${compact ? 'compact' : ''} ${className}`}>
      {label ? (
        <span className="field-label">
          {label} {required ? <em>*</em> : null}
        </span>
      ) : null}
      <div className="date-dual">
        <input
          type="date"
          className="input"
          value={value || ''}
          min={min}
          max={max}
          required={required}
          onChange={(e) => onChange(e.target.value)}
          aria-label={label ? `${label} (AD)` : 'AD date'}
        />
        <input
          className={`input date-bs ${bsError ? 'invalid' : ''}`}
          value={bsText}
          onChange={(e) => changeBs(e.target.value)}
          placeholder="BS 2083-08-11"
          inputMode="numeric"
          title={value ? `${bsDateLabel(value)} BS (${bsDateLabelNepali(value)})` : 'Enter a Bikram Sambat date'}
          aria-label={label ? `${label} (Bikram Sambat)` : 'Bikram Sambat date'}
        />
      </div>
      {compact ? null : (
        <span className={bsError ? 'field-error' : 'field-hint'}>
          {bsError || (value ? `${bsDateLabel(value)} BS · ${bsDateLabelNepali(value)}` : 'AD or BS (YYYY-MM-DD)')}
        </span>
      )}
      {bsError && compact ? <span className="field-error">{bsError}</span> : null}
      {hint ? <span className="field-hint">{hint}</span> : null}
      {error ? <span className="field-error">{error}</span> : null}
    </label>
  );
}

// ---------------------------------------------------------------- modal
export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- table
export interface Column<T> {
  key: string;
  header: string;
  render?: (row: T) => React.ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: string | number;
  sortValue?: (row: T) => string | number;
}

export function DataTable<T extends Record<string, any>>({
  columns,
  rows,
  loading,
  empty = 'No records found',
  selectable,
  selected,
  onSelectedChange,
  rowKey = (r: T) => String(r.id ?? `${r.emp_code}-${r.work_date ?? r.date ?? ''}`),
  onRowClick,
  footer,
  compact,
}: {
  columns: Column<T>[];
  rows: T[];
  loading?: boolean;
  empty?: string;
  selectable?: boolean;
  selected?: Set<string>;
  onSelectedChange?: (next: Set<string>) => void;
  rowKey?: (row: T) => string;
  onRowClick?: (row: T) => void;
  footer?: React.ReactNode;
  compact?: boolean;
}) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const sorted = React.useMemo(() => {
    if (!sort) return rows;
    const col = columns.find((c) => c.key === sort.key);
    return [...rows].sort((a, b) => {
      const av = col?.sortValue ? col.sortValue(a) : a[sort.key];
      const bv = col?.sortValue ? col.sortValue(b) : b[sort.key];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sort.dir;
      return String(av).localeCompare(String(bv)) * sort.dir;
    });
  }, [rows, sort, columns]);

  const allKeys = rows.map(rowKey);
  const allSelected = selectable && allKeys.length > 0 && allKeys.every((k) => selected?.has(k));

  return (
    <div className={`table-wrap ${compact ? 'table-compact' : ''}`}>
      <table className="data-table">
        <thead>
          <tr>
            {selectable ? (
              <th style={{ width: 34 }}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={(e) => {
                    if (!onSelectedChange) return;
                    const next = new Set(selected ?? []);
                    for (const k of allKeys) {
                      if (e.target.checked) next.add(k);
                      else next.delete(k);
                    }
                    onSelectedChange(next);
                  }}
                  aria-label="Select all"
                />
              </th>
            ) : null}
            {columns.map((c) => (
              <th
                key={c.key}
                style={{ width: c.width, textAlign: c.align ?? 'left' }}
                className={c.sortValue !== undefined || rows.length ? 'sortable' : ''}
                onClick={() =>
                  setSort((prev) => (prev?.key === c.key ? { key: c.key, dir: prev.dir === 1 ? -1 : 1 } : { key: c.key, dir: 1 }))
                }
              >
                {c.header}
                {sort?.key === c.key ? <span className="sort-arrow">{sort.dir === 1 ? ' ▲' : ' ▼'}</span> : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr>
              <td colSpan={columns.length + (selectable ? 1 : 0)} className="table-state">
                <span className="btn-spinner dark" /> Loading…
              </td>
            </tr>
          ) : sorted.length === 0 ? (
            <tr>
              <td colSpan={columns.length + (selectable ? 1 : 0)} className="table-state">
                {empty}
              </td>
            </tr>
          ) : (
            sorted.map((row) => {
              const key = rowKey(row);
              return (
                <tr key={key} className={onRowClick ? 'clickable' : ''} onClick={onRowClick ? () => onRowClick(row) : undefined}>
                  {selectable ? (
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selected?.has(key) ?? false}
                        onChange={(e) => {
                          if (!onSelectedChange) return;
                          const next = new Set(selected ?? []);
                          if (e.target.checked) next.add(key);
                          else next.delete(key);
                          onSelectedChange(next);
                        }}
                        aria-label={`Select ${key}`}
                      />
                    </td>
                  ) : null}
                  {columns.map((c) => (
                    <td key={c.key} style={{ textAlign: c.align ?? 'left' }}>
                      {c.render ? c.render(row) : (row[c.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              );
            })
          )}
        </tbody>
        {footer ? <tfoot>{footer}</tfoot> : null}
      </table>
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pagination">
      <span>
        Showing {total === 0 ? 0 : (page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
      </span>
      <div className="pagination-controls">
        <Button size="sm" onClick={() => onPage(1)} disabled={page <= 1}>
          « First
        </Button>
        <Button size="sm" onClick={() => onPage(page - 1)} disabled={page <= 1}>
          ‹ Prev
        </Button>
        <span className="page-indicator">
          Page {page} / {pages}
        </span>
        <Button size="sm" onClick={() => onPage(page + 1)} disabled={page >= pages}>
          Next ›
        </Button>
        <Button size="sm" onClick={() => onPage(pages)} disabled={page >= pages}>
          Last »
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- badges
const STATUS_TONES: Record<string, string> = {
  P: 'green',
  OT: 'teal',
  A: 'red',
  WO: 'slate',
  PH: 'purple',
  PL: 'blue',
  UL: 'amber',
  MP: 'orange',
  OD: 'cyan',
  FD: 'emerald',
  FA: 'fuchsia',
  HD: 'yellow',
};

export function StatusBadge({ code, title }: { code?: string | null; title?: string }) {
  if (!code) return <span className="muted">—</span>;
  return (
    <span className={`badge tone-${STATUS_TONES[code] ?? 'slate'}`} title={title}>
      {code}
    </span>
  );
}

export function StageBadge({ stage }: { stage?: string | null }) {
  const map: Record<string, { label: string; tone: string }> = {
    draft: { label: 'Draft', tone: 'slate' },
    supervisor: { label: 'Supervisor ✓', tone: 'blue' },
    hod: { label: 'HOD ✓', tone: 'indigo' },
    hr: { label: 'HR ✓', tone: 'teal' },
    finalized: { label: 'Finalized', tone: 'green' },
  };
  const item = map[stage ?? 'draft'] ?? map.draft;
  return <span className={`badge tone-${item.tone}`}>{item.label}</span>;
}

export function Spinner() {
  return <span className="btn-spinner dark" aria-label="Loading" />;
}

export function EmptyState({ title, message, action }: { title: string; message?: string; action?: React.ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">▤</div>
      <h3>{title}</h3>
      {message ? <p>{message}</p> : null}
      {action}
    </div>
  );
}

export function Tabs({ tabs, active, onChange }: { tabs: Array<{ key: string; label: string; count?: number }>; active: string; onChange: (key: string) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={active === t.key} className={`tab ${active === t.key ? 'active' : ''}`} onClick={() => onChange(t.key)}>
          {t.label}
          {t.count !== undefined ? <span className="tab-count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'danger' | 'success'; children: React.ReactNode }) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}
