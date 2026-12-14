/**
 * One money format for every server export: grouping like 1,273,646.92 and
 * always two decimals. This is the same rule as shared/money.ts, which the
 * client uses. The server build keeps its files under server/src, so the rule
 * is repeated here; change both if the format changes.
 */
export const MONEY_LOCALE = 'en-US';

/** A money amount as text, e.g. 165574.1 -> "165,574.10". */
export function money(value: unknown): string {
  const n = Number(value ?? 0);
  return (Number.isFinite(n) ? n : 0).toLocaleString(MONEY_LOCALE, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Number format for money cells in Excel, so the cell stays a number. */
export const MONEY_EXCEL_FORMAT = '#,##0.00';
