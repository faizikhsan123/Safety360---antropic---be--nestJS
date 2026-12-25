/**
 * Training status rules (K56, BR-08): port of Laravel `TrainingStatusService`, plain functions on plain values (`YYYY-MM-DD`
 * strings), so they are easy to unit-test. "Today" is always passed in (Asia/Jakarta, from ClockService), never read here.
 *
 *  - Validity colour of the latest done + pass record: expired (expiry < today), expiring (expiry within 30 days, day 30
 *    included; the expiry day itself still counts as valid), competent otherwise or without expiry.
 *  - Compliance code per worker x training: 2 required + latest done/pass not expired, 1 required otherwise, 0 not required
 *    but a done/pass record exists, null not required and none.
 *  - Percent = fulfilled / required x 100, 1 decimal (half up); null when nothing is required. Totals = sum fulfilled / sum required.
 */
export const EXPIRING_DAYS = 30;
export const EXPIRED = 'expired';
export const EXPIRING = 'expiring';
export const COMPETENT = 'competent';
export type Validity = typeof EXPIRED | typeof EXPIRING | typeof COMPETENT;
export type Code = 0 | 1 | 2;

export interface PassRecord {
  id: number;
  status: string;
  result: string | null;
  date: string | null;
  expiry_date: string | null;
}
export interface Stats {
  required: number;
  fulfilled: number;
  percent: number | null;
}

/** `YYYY-MM-DD` + n days. */
export function addDays(day: string, n: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

export function validity(expiryDate: string | null | undefined, today: string): Validity {
  if (expiryDate === null || expiryDate === undefined || expiryDate === '') return COMPETENT;
  if (expiryDate < today) return EXPIRED;
  return expiryDate <= addDays(today, EXPIRING_DAYS) ? EXPIRING : COMPETENT;
}

/** Latest done + pass record (by date, then id) of the records of ONE worker x training. */
export function latestPass<T extends PassRecord>(records: Iterable<T>): T | null {
  let latest: T | null = null;
  for (const record of records) {
    if (record.status !== 'done' || record.result !== 'pass' || !record.date) continue;
    if (latest === null || record.date > (latest.date as string) || (record.date === latest.date && record.id > latest.id)) latest = record;
  }
  return latest;
}

export function code(required: boolean, latest: { expiry_date: string | null } | null, today: string): Code | null {
  if (required) return latest !== null && validity(latest.expiry_date, today) !== EXPIRED ? 2 : 1;
  return latest !== null ? 0 : null;
}

/** PHP `round($fulfilled / $required * 100, 1)` in integer math (half up), so 147 / 230 is 63.9 whatever the float says. */
export function percent(fulfilled: number, required: number): number | null {
  if (required <= 0) return null;
  return Math.floor((fulfilled * 2000 + required) / (2 * required)) / 10;
}

/** Required / fulfilled / percent of one worker from the codes of its trainings. */
export function workerStats(codes: Record<string, Code | null> | Map<unknown, Code | null>): Stats {
  const values = codes instanceof Map ? [...codes.values()] : Object.values(codes);
  const required = values.filter((c) => c === 1 || c === 2).length;
  const fulfilled = values.filter((c) => c === 2).length;
  return { required, fulfilled, percent: percent(fulfilled, required) };
}

/** Sum fulfilled / sum required (Q13), not the average of the workers' percentages. */
export function totals(rows: Iterable<{ required: number; fulfilled: number }>): Stats {
  let required = 0;
  let fulfilled = 0;
  for (const row of rows) {
    required += row.required;
    fulfilled += row.fulfilled;
  }
  return { required, fulfilled, percent: percent(fulfilled, required) };
}
