/** `YYYY-MM-DD` date arithmetic for the dashboard (pure; "today" always comes from the ClockService). */
const parse = (value: string): Date => new Date(`${value}T00:00:00Z`);
const fmt = (date: Date): string => date.toISOString().slice(0, 10);

export const addDays = (value: string, days: number): string => fmt(new Date(parse(value).getTime() + days * 86_400_000));
export const daysBetween = (start: string, end: string): number => Math.round((parse(end).getTime() - parse(start).getTime()) / 86_400_000);
export const endOfMonth = (value: string): string => fmt(new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)), 0)));
export const daysInMonth = (value: string): number => Number(endOfMonth(value).slice(8, 10));
/** ISO weekday 1 (Monday) .. 7 (Sunday). */
export const isoWeekday = (value: string): number => ((parse(value).getUTCDay() + 6) % 7) + 1;
export const isWeekday = (value: string): boolean => isoWeekday(value) <= 5;

export interface DashboardRanges {
  start: string;
  end: string;
  prevStart: string;
  prevEnd: string;
  days: number;
}

/** `DashboardService::ranges`: the range and the equally long range right before it. */
export function ranges(start: string, end: string): DashboardRanges {
  const days = daysBetween(start, end) + 1;
  const prevEnd = addDays(start, -1);
  return { start, end, prevStart: addDays(prevEnd, -(days - 1)), prevEnd, days };
}

export const startOfMonthOf = (value: string): string => `${value.slice(0, 7)}-01`;
