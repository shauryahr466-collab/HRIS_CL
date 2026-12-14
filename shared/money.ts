/**
 * One money format for the whole app: grouping like 1,234,567.89 and always
 * two decimals. Change the rule here only, never in a page.
 *
 * The client imports this file. The server build cannot read files outside
 * server/src, so server/src/lib/money.ts holds the same rule for exports.
 */
export const MONEY_LOCALE = 'en-US';

/** A money amount as text, e.g. 1273646.92 -> "1,273,646.92". */
export function money(value: unknown): string {
  const n = Number(value ?? 0);
  return (Number.isFinite(n) ? n : 0).toLocaleString(MONEY_LOCALE, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Like money(), but an empty value shows a dash instead of 0.00. */
export function moneyOrDash(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  return money(value);
}
