/**
 * Cell formatting shared by the xlsx and the PDF export (Laravel `ExportColumns` helpers).
 * Dates are dd-MMM-yyyy (25-Sep-2024), date-times Asia/Jakarta (dd-MMM-yyyy HH:mm), booleans Yes / No.
 */
export type Cell = string | number | boolean | null | undefined;
export type Json = Record<string, unknown>;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD` (or a full ISO string) -> `25-Sep-2024`; null / empty / unreadable -> null. */
export function dmy(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${m[3]}-${MONTHS[Number(m[2]) - 1]}-${m[1]}`;
}

/** An ISO instant (UTC) -> `25-Sep-2024 14:30` in Asia/Jakarta (UTC+7, no daylight saving). */
export function dmyHm(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const j = new Date(at.getTime() + 7 * 3_600_000);
  return `${pad(j.getUTCDate())}-${MONTHS[j.getUTCMonth()]}-${j.getUTCFullYear()} ${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;
}

/** `d-M` of a `YYYY-MM-DD` (the TBM recap session columns, `25-Sep`). */
export function dayMonth(value: unknown): string {
  const m = typeof value === 'string' ? /^\d{4}-(\d{2})-(\d{2})/.exec(value) : null;
  return m ? `${m[2]}-${MONTHS[Number(m[1]) - 1]}` : '';
}

export const yesNo = (value: unknown): string => (value ? 'Yes' : 'No');

/** `PHP ucfirst` */
export const ucfirst = (value: string): string => (value === '' ? value : value[0].toUpperCase() + value.slice(1));

/** PHP `is_numeric` (PHP 8: leading and trailing whitespace allowed, no hex, no empty string). */
const PHP_NUMERIC = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/;

/**
 * Spreadsheet formula injection (Laravel `ExportColumns::safe`): a text cell that starts with = + - @ (or tab / CR) gets a
 * leading quote, except a lone "-" (the "not required" mark of the matrices) and real numbers ("-5", "+1.5").
 * Only strings are touched; numbers, booleans and null stay as they are. Applied to every spreadsheet cell AND heading.
 */
export function safeCell<T extends Cell>(value: T): T | string {
  if (typeof value !== 'string' || value === '' || value === '-') return value;
  if ('=+-@\t\r'.includes(value[0]) && !PHP_NUMERIC.test(value)) return `'${value}`;
  return value;
}

/** PHP `number_format($n, $decimals)` with the default `.` / `,` separators. */
export function numberFormat(value: number, decimals = 0): string {
  const fixed = Math.abs(value).toFixed(decimals);
  const [whole, fraction] = fixed.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value < 0 && Number(fixed) !== 0 ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/** Truncates like Laravel `Str::limit($text, $n)`: first n characters + "..." when longer. */
export function limitText(text: string, n: number): string {
  const chars = [...text];
  return chars.length <= n ? text : `${chars.slice(0, n).join('').trimEnd()}...`;
}

/** A value as text: null / undefined are blank, scalars are stringified, anything else (an object) is blank, never "[object Object]". */
export function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return '';
}
