import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { PermissionsService } from '../auth/permissions.service';
import { CacheService } from '../common/cache/cache.service';
import { ClockService } from '../common/clock/clock.service';
import { PrismaService } from '../prisma/prisma.service';
import { STATUS_CANCELLED, round1, workHours } from './tech-activity.constants';
import { summarize as summarizeRows, type StatsRow, type Summary } from './tech-activity-stats';

export interface AnalyticsOptions {
  /** `YYYY-MM` */
  period: string;
  area_id: number | null;
}

export interface HistoryRow extends StatsRow {
  date: string;
  equipment?: { id: number; tag: string }[];
}

export interface TopTag {
  id: number;
  tag: string;
  count: number;
}

export interface MonthPoint {
  period: string;
  pm: number;
  cm: number;
  hours: number;
  work_hours: number;
  total: number;
}

export interface AnalyticsReport {
  period: string;
  summary: Summary & { by_plant_area: (Summary['by_plant_area'][number] & { pm: number; cm: number })[] };
  trend: MonthPoint[];
  top_tags: TopTag[];
}

export const ANALYTICS_REVISION = 'technical-analytics:revision';
const CACHE_SECONDS = 300;

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
const monthKey = (year: number, month: number): string => `${pad(year, 4)}-${pad(month)}`;
/** `YYYY-MM` shifted by whole months (Carbon `subMonths` on the first of a month, so no day overflow). */
function shiftMonth(period: string, delta: number): string {
  const [y, m] = period.split('-').map(Number);
  const index = y * 12 + (m - 1) + delta;
  return monthKey(Math.floor(index / 12), (index % 12) + 1);
}
const lastDayOf = (period: string): string => {
  const [y, m] = period.split('-').map(Number);
  return `${period}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
};
const strcasecmp = (a: string, b: string): number => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * Pure part of `TechAnalyticsService::summarize()`: the period summary, the 16 month trend and the top 10 tags over one
 * bounded, eagerly loaded history. Cancelled rows never enter totals. (Unit tested, no database.)
 */
export function summarizeHistory(history: readonly HistoryRow[], period: string): AnalyticsReport {
  const rows = history.filter((r) => r.date.slice(0, 7) === period);
  let ytd = 0;
  for (const r of history) {
    if (r.status !== STATUS_CANCELLED && r.date.slice(0, 4) === period.slice(0, 4) && r.date.slice(0, 7) <= period) {
      ytd += workHours(r.duration_hours, r.manpower);
    }
  }
  const summary = summarizeRows(rows, ytd);

  const plants = new Map<string, { pm: number; cm: number }>();
  const tags = new Map<number, TopTag>();
  const months = new Map<string, MonthPoint>();
  for (let i = 15; i >= 0; i--) {
    const p = shiftMonth(period, -i);
    months.set(p, { period: p, pm: 0, cm: 0, hours: 0, work_hours: 0, total: 0 });
  }
  for (const r of history) {
    if (r.status === STATUS_CANCELLED) continue;
    const p = r.date.slice(0, 7);
    const klass = r.maintenance_class.toLowerCase();
    const work = workHours(r.duration_hours, r.manpower);
    const month = months.get(p);
    if (month) {
      if (klass === 'pm' || klass === 'cm') month[klass]++;
      month.total++;
      month.hours += Number(r.duration_hours);
      month.work_hours += work;
    }
    if (p !== period) continue;
    const plantKey = r.plant_area_id === null || r.plant_area_id === undefined ? 'none' : String(r.plant_area_id);
    const plant = plants.get(plantKey) ?? plants.set(plantKey, { pm: 0, cm: 0 }).get(plantKey)!;
    if (klass === 'pm' || klass === 'cm') plant[klass]++;
    for (const tag of r.equipment ?? []) {
      const entry = tags.get(tag.id) ?? tags.set(tag.id, { id: tag.id, tag: tag.tag, count: 0 }).get(tag.id)!;
      entry.count++;
    }
  }
  const byPlant = summary.by_plant_area.map((g) => ({
    ...g,
    ...(plants.get(g.plant_area === null ? 'none' : String(g.plant_area.id)) ?? { pm: 0, cm: 0 }),
  }));
  const trend = [...months.values()].map((m) => ({ ...m, hours: round1(m.hours), work_hours: round1(m.work_hours) }));
  const top = [...tags.values()].sort((a, b) => b.count - a.count || strcasecmp(a.tag, b.tag) || a.id - b.id).slice(0, 10);
  return { period, summary: { ...summary, by_plant_area: byPlant }, trend, top_tags: top };
}

interface RangeRow extends StatsRow {
  date: Date;
}

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const parseDay = (s: string): Date => new Date(`${s}T00:00:00Z`);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);
/** Monday of the ISO week (Carbon `startOfWeek()` default). */
const mondayOf = (d: Date): Date => addDays(d, -((d.getUTCDay() + 6) % 7));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (d: Date): string => `${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}`;

export type Bucket = 'day' | 'week' | 'month';
/** Dashboard charts: at most this many days get one bucket per day, up to WEEK_BUCKET_DAYS one per ISO week, longer ranges one per month. */
export const DAY_BUCKET_DAYS = 31;
export const WEEK_BUCKET_DAYS = 120;
export const bucketFor = (days: number): Bucket => (days <= DAY_BUCKET_DAYS ? 'day' : days <= WEEK_BUCKET_DAYS ? 'week' : 'month');

/**
 * Technical analytics (TechAnalyticsService): the 16-month report with the revision-key cache, plus the range helpers the
 * dashboard (M9) uses.
 *
 * CACHE KEY: sha256 of [revision, user id, owner flag, the user's area ids (sorted), permissions (sorted), options, today
 * (Asia/Jakarta)], so two users, two area assignments, two roles, two filters or two days never share an entry. Writes of
 * technical activities call `invalidate()` after the transaction commits: a new revision uuid makes every old key unreachable
 * (old entries expire after 5 minutes). A write to another table (renaming a tag, a worker...) is not seen until then, like Laravel.
 */
@Injectable()
export class TechAnalyticsService {
  private readonly logger = new Logger(TechAnalyticsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly cache: CacheService,
    private readonly clock: ClockService,
    private readonly permissions: PermissionsService,
  ) {}

  /** `TechAnalyticsService::invalidate()`: call only AFTER the writing transaction committed. Never throws (the data is already saved). */
  async invalidate(): Promise<void> {
    try {
      await this.cache.forever(ANALYTICS_REVISION, randomUUID());
    } catch (error) {
      this.logger.error(`Could not bump the technical analytics revision: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async revision(): Promise<string> {
    return (await this.cache.get<string>(ANALYTICS_REVISION)) ?? 'initial';
  }

  /** The cache key of one report (exposed for tests: it must differ per user / area set / role / filter). */
  async cacheKey(user: AreaUser, options: AnalyticsOptions): Promise<string> {
    const areaIds = (await this.areas.areaIds(user)).map(String).sort((a, b) => Number(a) - Number(b));
    const permissions = await this.permissions.forRole(user.role);
    const material = JSON.stringify([
      await this.revision(),
      user.id,
      user.role === ROLE_OWNER,
      areaIds,
      permissions,
      options,
      this.clock.today(),
    ]);
    return `technical-analytics:${createHash('sha256').update(material).digest('hex')}`;
  }

  async report(user: AreaUser, options: AnalyticsOptions): Promise<AnalyticsReport> {
    return this.cache.remember(await this.cacheKey(user, options), CACHE_SECONDS, () => this.build(user, options));
  }

  private async build(user: AreaUser, options: AnalyticsOptions): Promise<AnalyticsReport> {
    const start = `${shiftMonth(options.period, -15)}-01`;
    const end = lastDayOf(options.period);
    const where = await this.areas.scopedWhere(user, {
      date: { gte: parseDay(start), lte: parseDay(end) },
      ...(options.area_id !== null ? { area_id: BigInt(options.area_id) } : {}),
    });
    const activities = await this.prisma.db.tech_activities.findMany({
      where,
      include: {
        activity_categories: { select: { name: true } },
        plant_areas: { select: { name: true, sort_order: true } },
        tech_activity_equipment: {
          orderBy: [{ position: 'asc' }, { equipment_id: 'asc' }],
          select: { equipment: { select: { id: true, tag: true } } },
        },
      },
    });
    const history: HistoryRow[] = activities.map((a) => ({
      date: ymd(a.date),
      status: a.status,
      maintenance_class: a.maintenance_class,
      priority: a.priority,
      duration_hours: a.duration_hours.toFixed(1),
      manpower: a.manpower,
      plant_area_id: a.plant_area_id,
      plant_area_name: a.plant_areas?.name ?? null,
      plant_area_sort: a.plant_areas?.sort_order ?? null,
      activity_category_id: a.activity_category_id,
      category_name: a.activity_categories?.name ?? null,
      equipment: a.tech_activity_equipment.map((p) => ({ id: Number(p.equipment.id), tag: p.equipment.tag })),
    }));
    return summarizeHistory(history, options.period);
  }

  /** Rows of the export table: month, PM, CM, total, duration hours, work hours (xlsx / pdf are built in M10). */
  async exportTable(user: AreaUser, options: AnalyticsOptions): Promise<{ header: string[]; rows: (string | number)[][] }> {
    const report = await this.report(user, options);
    return {
      header: ['Month', 'PM tasks', 'CM tasks', 'Total tasks', 'Duration (hours)', 'Work hours'],
      rows: report.trend.map((m) => [m.period, m.pm, m.cm, m.total, m.hours, m.work_hours]),
    };
  }

  // ---------- dashboard helpers (Phase 18; used by M9) ----------

  private async rangeRows(user: AreaUser, areaId: number | null, start: string, end: string): Promise<RangeRow[]> {
    const rows = await this.prisma.db.tech_activities.findMany({
      where: await this.areas.scopedWhere(user, {
        date: { gte: parseDay(start), lte: parseDay(end) },
        ...(areaId !== null ? { area_id: BigInt(areaId) } : {}),
      }),
      select: { date: true, status: true, maintenance_class: true, priority: true, duration_hours: true, manpower: true },
    });
    return rows.map((r) => ({ ...r, duration_hours: r.duration_hours.toFixed(1) }));
  }

  /** The same summarize() numbers for each inclusive Y-m-d range, exactly per day (one query over the outer span). key => [start, end]. */
  async rangeSummaries(user: AreaUser, areaId: number | null, ranges: Record<string, [string, string]>): Promise<Record<string, Summary>> {
    const entries = Object.entries(ranges);
    const rows = await this.rangeRows(
      user,
      areaId,
      entries.map(([, r]) => r[0]).sort()[0],
      entries
        .map(([, r]) => r[1])
        .sort()
        .at(-1)!,
    );
    return Object.fromEntries(
      entries.map(([key, [start, end]]) => [key, summarizeRows(rows.filter((r) => ymd(r.date) >= start && ymd(r.date) <= end))]),
    );
  }

  /** PM / CM task counts per bucket over the inclusive range plus the PM / CM split of the whole range (dashboard charts C1 + C2). */
  async rangeTrend(
    user: AreaUser,
    areaId: number | null,
    start: string,
    end: string,
  ): Promise<{
    bucket: Bucket;
    trend: { period: string; label: string; start: string; end: string; pm: number; cm: number; total: number }[];
    split: Summary;
  }> {
    const first = parseDay(start);
    const last = parseDay(end);
    const bucket = bucketFor(Math.round((last.getTime() - first.getTime()) / 86_400_000) + 1);
    const rows = await this.rangeRows(user, areaId, start, end);
    const keyOf = (day: Date): string => (bucket === 'day' ? ymd(day) : bucket === 'week' ? ymd(mondayOf(day)) : ymd(day).slice(0, 7));
    const buckets = new Map<string, { period: string; label: string; start: string; end: string; pm: number; cm: number; total: number }>();
    for (let day = first; day <= last; day = addDays(day, 1)) {
      const key = keyOf(day);
      if (!buckets.has(key)) {
        const label =
          bucket === 'day'
            ? dayLabel(day)
            : bucket === 'week'
              ? dayLabel(mondayOf(day))
              : `${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
        buckets.set(key, { period: key, label, start: ymd(day), end: ymd(day), pm: 0, cm: 0, total: 0 });
      }
      buckets.get(key)!.end = ymd(day);
    }
    for (const r of rows) {
      const klass = r.maintenance_class.toLowerCase();
      if (r.status === STATUS_CANCELLED || (klass !== 'pm' && klass !== 'cm')) continue;
      const slot = buckets.get(keyOf(r.date));
      if (!slot) continue;
      slot[klass]++;
      slot.total++;
    }
    return { bucket, trend: [...buckets.values()], split: summarizeRows(rows) };
  }
}
