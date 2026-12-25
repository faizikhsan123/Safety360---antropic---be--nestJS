import { Injectable } from '@nestjs/common';

const JAKARTA_OFFSET_HOURS = 7; // Asia/Jakarta (WIB) has no daylight saving time

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/**
 * The one place that knows "now" and the business time zone. The database stores UTC; "today", month boundaries and
 * periods are Asia/Jakarta (Laravel `now('Asia/Jakarta')`). Never call `new Date()` for a business date elsewhere.
 */
@Injectable()
export class ClockService {
  private frozen: Date | null = null;

  /** Tests only: pins "now". */
  freeze(date: Date | string): void {
    this.frozen = new Date(date);
  }

  unfreeze(): void {
    this.frozen = null;
  }

  now(): Date {
    return this.frozen ? new Date(this.frozen) : new Date();
  }

  /** `now()` without milliseconds: what a `timestamp(0)` column keeps (Laravel writes whole seconds). */
  nowSeconds(): Date {
    const date = this.now();
    date.setUTCMilliseconds(0);
    return date;
  }

  /** Wall-clock parts in Asia/Jakarta. */
  private parts(at: Date): { y: number; m: number; d: number } {
    const shifted = new Date(at.getTime() + JAKARTA_OFFSET_HOURS * 3_600_000);
    return { y: shifted.getUTCFullYear(), m: shifted.getUTCMonth() + 1, d: shifted.getUTCDate() };
  }

  /** `YYYY-MM-DD` of today in Asia/Jakarta. */
  today(at: Date = this.now()): string {
    const { y, m, d } = this.parts(at);
    return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
  }

  /** `YYYY-MM` of the current month in Asia/Jakarta. */
  period(at: Date = this.now()): string {
    return this.today(at).slice(0, 7);
  }

  year(at: Date = this.now()): number {
    return this.parts(at).y;
  }

  /** First and last calendar day (`YYYY-MM-DD`) of a `YYYY-MM` period, or of the current month. */
  monthBounds(period: string = this.period()): { first: string; last: string } {
    const match = /^(\d{4})-(\d{2})$/.exec(period);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) throw new Error(`Invalid period "${period}"`);
    const [y, m] = [Number(match[1]), Number(match[2])];
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { first: `${pad(y, 4)}-${pad(m)}-01`, last: `${pad(y, 4)}-${pad(m)}-${pad(lastDay)}` };
  }

  /** UTC instants that bound an Asia/Jakarta calendar day, for comparing against timestamp columns. */
  dayRangeUtc(day: string = this.today()): { start: Date; end: Date } {
    const start = new Date(`${day}T00:00:00Z`);
    start.setUTCHours(start.getUTCHours() - JAKARTA_OFFSET_HOURS);
    return { start, end: new Date(start.getTime() + 86_400_000) };
  }
}
