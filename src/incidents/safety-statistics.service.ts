import { Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { check, regex, validate, type Input } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso } from '../master/master.casts';
import { STAT_GROUP } from '../master/master-options';
import { asInput, normaliseIntegers } from '../master/master.rules';
import { dateYm, keyedArray, onOrBefore } from '../ppe/ppe.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { SettingsService } from '../settings/settings.service';
import { periodLabel } from '../tools/tools.support';
import { normalizeQuery } from '../training/normalize-query';
import { STATISTICS_MAX_MONTHS } from './incidents.constants';
import { IncidentsService } from './incidents.service';
import { decimalUpTo2 } from './incidents.rules';
import { rate, round } from './safety-rates';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;

/** The six incident types of the Monthly Statistics chart, in this fixed order: key => [label, incident type name] (Revision 02, R4). */
export const CHART_TYPES: Record<string, [string, string]> = {
  fatality: ['Fatality', 'Fatality'],
  near_miss: ['Near miss', 'Near miss'],
  medical_treatment: ['Medical treatment', 'Medical Treatment Case'],
  first_aid: ['First aid', 'First Aid'],
  property_damage: ['Property damage', 'Property Damage'],
  violation: ['Violation', 'Violation against Contractor Workers'],
};

/** Chart type counts: the whole range and every month (key => count, the six types in their fixed order). */
export interface TypeCounts {
  range: Record<string, number>;
  months: Record<string, Record<string, number>>;
}

export interface StatisticsFilters {
  area_id?: string | null;
  period?: string | null;
  start_date?: string | null;
  end_date?: string | null;
}

interface Worker {
  area_id: bigint;
  join: string;
  end: string | null;
  role: string;
}
interface Contract {
  start: string;
  end: string;
  plan: number;
}
interface IncidentGroup {
  period: string;
  area_id: bigint;
  incident_type_id: bigint;
  incidents: number;
  lost_days: number;
}
interface IncidentTypeRow {
  id: bigint;
  name: string;
  trashed: boolean;
  counts: boolean;
}
interface Entry {
  id: bigint;
  period: string;
  area_id: bigint;
  man_hours: number;
  note: string | null;
}

// ---------- dates as `YYYY-MM-DD` strings ----------
const parse = (value: string): Date => new Date(`${value}T00:00:00Z`);
const fmt = (date: Date): string => date.toISOString().slice(0, 10);
const startOfMonth = (value: string): string => `${value.slice(0, 7)}-01`;
const endOfMonth = (value: string): string => fmt(new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)), 0)));
const addMonth = (value: string): string => fmt(new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)), 1)));
const daysInMonth = (value: string): number => Number(endOfMonth(value).slice(8, 10));
const startOfYear = (value: string): string => `${value.slice(0, 4)}-01-01`;
const minDate = (a: string, b: string): string => (a < b ? a : b);
const maxDate = (a: string, b: string): string => (a > b ? a : b);

/** `SafetyStatisticsService::overlaps` */
const overlaps = (start: string, end: string | null, first: string, last: string): boolean =>
  start <= last && (end === null || end >= first);
const sum = (values: number[]): number => values.reduce((total, v) => total + v, 0);
const countOf = (value: unknown): number => Number(value);

/**
 * Monthly Statistics (Laravel `SafetyStatisticsService`): manpower, plan, Total work man-hours, incidents, accidents, lost
 * workdays, FR and SR per month, the year to date, the six chart types, plus the entry of the monthly hours. Every denominator uses
 * the worker's home area and employment dates (`countedAsManpower`); a month without hours entered gives no rate (null).
 */
@Injectable()
export class SafetyStatisticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
    private readonly settings: SettingsService,
    private readonly incidents: IncidentsService,
  ) {}

  // ---------- request ----------

  /** `SafetyStatRequest::filters`: 422 on a bad filter, and the 36-month ceiling of a range. */
  async filters(raw: Row): Promise<StatisticsFilters> {
    const query = normalizeQuery(raw) as Row;
    await validate(query, {
      filter: ['sometimes', keyedArray],
      'filter.area_id': ['nullable', 'integer', 'min:1'],
      'filter.period': ['nullable', dateYm(), regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/), onOrBefore(this.clock.period())],
      ...this.incidents.dateRules(),
    });
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    const filters: StatisticsFilters = {
      area_id: filter.area_id as string | null | undefined,
      period: filter.period as string | null | undefined,
      start_date: filter.start_date as string | null | undefined,
      end_date: filter.end_date as string | null | undefined,
    };
    if (filters.start_date) {
      const end = filters.end_date ?? filters.start_date;
      const months =
        (Number(end.slice(0, 4)) - Number(filters.start_date.slice(0, 4))) * 12 +
        Number(end.slice(5, 7)) -
        Number(filters.start_date.slice(5, 7)) +
        1;
      if (months > STATISTICS_MAX_MONTHS) {
        throw validationException({ 'filter.end_date': [`The date range cannot cover more than ${STATISTICS_MAX_MONTHS} months.`] });
      }
    }
    return filters;
  }

  // ---------- data ----------

  /** The areas of the report: every area (deleted ones too) for the owner, the user's areas otherwise, optionally one area. */
  private async areaIdsOf(user: AreaUser, areaFilter: string | null | undefined): Promise<bigint[]> {
    const one = areaFilter == null ? undefined : toBigIntId(areaFilter);
    if (one === null) return [];
    const scope = user.role === ROLE_OWNER ? {} : { id: { in: await this.areas.areaIds(user) } };
    const rows = await this.prisma.db.areas.findMany({
      where: { ...WITH_TRASHED, AND: [scope, one === undefined ? {} : { id: one }] },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** `SafetyStatisticsService::workers`: the people counted as manpower between the two days, by home area. */
  private async workers(areaIds: bigint[], first: string, last: string): Promise<Worker[]> {
    if (areaIds.length === 0) return [];
    // @area-scope-exempt: `areaIds` is the user's own area list (areaIdsOf)
    const rows = await this.prisma.db.workers.findMany({
      where: {
        area_id: { in: areaIds },
        join_date: { lte: parse(last) },
        status: { not: 'Inactive' },
        OR: [{ end_date: { gte: parse(first) } }, { end_date: null, status: 'Active' }],
      },
      select: { area_id: true, join_date: true, end_date: true, positions: { select: { stat_group: true } } },
    });
    return rows.map((r) => ({
      area_id: r.area_id,
      join: fmt(r.join_date),
      end: r.end_date ? fmt(r.end_date) : null,
      role: r.positions?.stat_group ?? 'Technician',
    }));
  }

  private async incidentGroups(areaIds: bigint[], first: string, last: string): Promise<IncidentGroup[]> {
    if (areaIds.length === 0) return [];
    // @area-scope-exempt: `areaIds` is the user's own area list (areaIdsOf)
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`SELECT to_char(date, 'YYYY-MM') AS period, area_id, incident_type_id,
      COUNT(*) AS incidents, COALESCE(SUM(lost_workdays), 0) AS lost_days FROM incidents
      WHERE deleted_at IS NULL AND area_id IN (${Prisma.join(areaIds)}) AND date >= ${first}::date AND date <= ${last}::date
      GROUP BY period, area_id, incident_type_id`);
    return rows.map((r) => ({
      period: r.period as string,
      area_id: r.area_id as bigint,
      incident_type_id: r.incident_type_id as bigint,
      incidents: countOf(r.incidents),
      lost_days: countOf(r.lost_days),
    }));
  }

  private async entriesOf(areaIds: bigint[], firstPeriod: string, lastPeriod: string): Promise<Entry[]> {
    if (areaIds.length === 0) return [];
    // @area-scope-exempt: `areaIds` is the user's own area list (areaIdsOf)
    const rows = await this.prisma.db.safety_stats.findMany({
      where: { area_id: { in: areaIds }, period: { gte: firstPeriod, lte: lastPeriod } },
      orderBy: { id: 'asc' },
    });
    return rows.map((r) => ({ id: r.id, area_id: r.area_id, man_hours: Number(r.man_hours), note: r.note, period: r.period }));
  }

  private async types(): Promise<Map<string, IncidentTypeRow>> {
    const rows = await this.prisma.db.incident_types.findMany({
      where: { ...WITH_TRASHED },
      orderBy: [{ sort_order: 'asc' }, { name: 'asc' }],
    });
    return new Map(
      rows.map((t) => [
        String(t.id),
        { id: t.id, name: t.name, trashed: t.deleted_at !== null, counts: t.counts_as_accident && t.name.trim().toLowerCase() !== 'other' },
      ]),
    );
  }

  // ---------- report ----------

  async report(user: AreaUser, filters: StatisticsFilters): Promise<Json> {
    return (await this.build(user, filters)).report;
  }

  /** The report plus the per-type chart counts of the whole range and of each month (the export's six type columns, M10b). */
  async reportWithTypeCounts(user: AreaUser, filters: StatisticsFilters): Promise<{ report: Json; typeCounts: TypeCounts }> {
    return this.build(user, filters);
  }

  private async build(user: AreaUser, filters: StatisticsFilters): Promise<{ report: Json; typeCounts: TypeCounts }> {
    const period = filters.period ?? this.clock.period();
    const selected = `${period}-01`;
    const startDate = filters.start_date ?? ''; // empty = no range
    const range = startDate !== '';
    const today = this.clock.today();
    const first = range ? startDate : startOfYear(selected);
    const last = range ? (filters.end_date ?? startDate) : minDate(endOfMonth(`${period.slice(0, 4)}-12-01`), endOfMonth(today));
    const areaFiltered = filters.area_id != null;
    const areaIds = await this.areaIdsOf(user, filters.area_id);
    const workers = await this.workers(areaIds, startOfMonth(first), endOfMonth(last));
    // @area-scope-exempt: `areaIds` is the user's own area list (areaIdsOf)
    const contractRows =
      areaIds.length === 0
        ? []
        : await this.prisma.db.contracts.findMany({
            where: { area_id: { in: areaIds }, start_date: { lte: parse(last) }, end_date: { gte: parse(first) } },
            select: { start_date: true, end_date: true, manpower_plan: true },
          });
    const contracts: Contract[] = contractRows.map((c) => ({ start: fmt(c.start_date), end: fmt(c.end_date), plan: c.manpower_plan }));
    const entryRows = await this.entriesOf(areaIds, first.slice(0, 7), last.slice(0, 7));
    const entriesBy = (key: string) => entryRows.filter((e) => e.period === key);
    const incidentRows = await this.incidentGroups(areaIds, first, last);
    const incidentsBy = (key: string) => incidentRows.filter((g) => g.period === key);
    const types = await this.types();
    const dailyLimit = (await this.settings.all()).max_hours_per_day;

    const rows: Json[] = [];
    let cumulative = 0;
    for (let month = startOfMonth(first); month <= last; month = addMonth(month)) {
      const key = month.slice(0, 7);
      const monthEnd = endOfMonth(month);
      const start = maxDate(month, first);
      const end = minDate(monthEnd, last);
      const fullMonth = start === month && end === monthEnd;
      const monthCrew = workers.filter((w) => overlaps(w.join, w.end, month, monthEnd));
      const crew = fullMonth ? monthCrew : monthCrew.filter((w) => overlaps(w.join, w.end, start, end));
      const plan = sum(contracts.filter((c) => overlaps(c.start, c.end, start, end)).map((c) => c.plan));
      const monthEntries = entriesBy(key);
      const monthIncidents = incidentsBy(key);
      const monthlyHours = monthEntries.length === 0 ? null : sum(monthEntries.map((e) => e.man_hours));
      const hours = fullMonth ? monthlyHours : null;
      cumulative = round(cumulative + (hours ?? 0), 2);
      const expected = areaFiltered ? areaIds : [...new Set([...crew.map((w) => w.area_id), ...monthIncidents.map((g) => g.area_id)])];
      const recorded = new Set(monthEntries.map((e) => String(e.area_id)));
      const missing = fullMonth ? new Set(expected.filter((a) => !recorded.has(String(a))).map(String)).size : 0;
      rows.push({
        ...this.metrics(crew, plan, monthIncidents, types, hours, missing, start, end),
        period: key,
        partial_month: !fullMonth,
        monthly_hours: monthlyHours,
        cumulative,
        monthly_manpower: monthCrew.length,
        max_daily_hours: dailyLimit,
        max_month_hours: monthCrew.length * daysInMonth(month) * dailyLimit,
        entry: areaFiltered && monthEntries.length > 0 ? { id: Number(monthEntries[0].id), note: monthEntries[0].note } : null,
      });
    }

    // F-01: year to date up to the selected month (range mode: the month of the end date), for the same areas
    const ytd = await this.yearToDate(areaIds, range ? startOfMonth(last) : selected, areaFiltered, types);
    const chartMonths = range ? rows : rows.filter((r) => r.period === period);
    const chartIncidents = chartMonths.flatMap((r) => incidentsBy(r.period as string));
    const counts = this.chartTypeCounts(chartIncidents, types);
    const typeCounts: TypeCounts = {
      range: counts,
      months: Object.fromEntries(
        chartMonths.map((r) => [r.period as string, this.chartTypeCounts(incidentsBy(r.period as string), types)]),
      ),
    };
    const charts = {
      incident_types: Object.keys(CHART_TYPES).map((key) => ({ key, label: CHART_TYPES[key][0], count: counts[key] })),
      monthly: chartMonths.map((r) => ({
        month: r.period,
        label: periodLabel(r.period as string),
        hours: r.monthly_hours,
        manpower: r.manpower,
        incidents: r.incidents,
        fr: r.fr,
        sr: r.sr,
      })),
    };

    if (!range) {
      return { report: { selected: { ...(rows.find((r) => r.period === period) as Json), ...ytd }, months: rows, charts }, typeCounts };
    }
    const partial = rows.some((r) => r.partial_month === true);
    const withHours = rows.filter((r) => r.man_hours !== null);
    const hours = partial || withHours.length === 0 ? null : round(sum(withHours.map((r) => r.man_hours as number)), 2);
    const crew = workers.filter((w) => overlaps(w.join, w.end, first, last));
    const summary = this.metrics(
      crew,
      sum(contracts.map((c) => c.plan)),
      incidentRows,
      types,
      hours,
      sum(rows.map((r) => r.missing_areas as number)),
      first,
      last,
    );
    return { report: { selected: { ...summary, partial_month: partial, ...ytd }, months: rows, charts }, typeCounts };
  }

  /** `chartTypeCounts`: the six chart types in the fixed order, matched by incident type name (case-insensitive). */
  private chartTypeCounts(groups: IncidentGroup[], types: Map<string, IncidentTypeRow>): Record<string, number> {
    const byName = new Map<string, number>();
    for (const g of groups) {
      const name = (types.get(String(g.incident_type_id))?.name ?? '').toLowerCase();
      byName.set(name, (byName.get(name) ?? 0) + g.incidents);
    }
    return Object.fromEntries(Object.entries(CHART_TYPES).map(([key, type]) => [key, byName.get(type[1].toLowerCase()) ?? 0]));
  }

  /** Year to date: January to the selected month, for the selected areas (the same K112 rules per month). */
  private async yearToDate(areaIds: bigint[], month: string, areaFiltered: boolean, types: Map<string, IncidentTypeRow>): Promise<Json> {
    const first = startOfYear(month);
    const last = endOfMonth(month);
    const workers = await this.workers(areaIds, first, last);
    const entries = await this.entriesOf(areaIds, first.slice(0, 7), month.slice(0, 7));
    const incidents = await this.incidentGroups(areaIds, first, last);

    let missing = 0;
    for (let cursor = first; cursor <= month; cursor = addMonth(cursor)) {
      const key = cursor.slice(0, 7);
      const recorded = new Set(entries.filter((e) => e.period === key).map((e) => String(e.area_id)));
      const expected = areaFiltered
        ? areaIds
        : [
            ...new Set([
              ...workers.filter((w) => overlaps(w.join, w.end, cursor, endOfMonth(cursor))).map((w) => w.area_id),
              ...incidents.filter((g) => g.period === key).map((g) => g.area_id),
            ]),
          ];
      missing += new Set(expected.filter((a) => !recorded.has(String(a))).map(String)).size;
    }

    const hours = entries.length === 0 ? null : round(sum(entries.map((e) => e.man_hours)), 2);
    const accidents = sum(incidents.filter((g) => types.get(String(g.incident_type_id))?.counts).map((g) => g.incidents));
    const lost = sum(incidents.map((g) => g.lost_days));
    const denominator = missing > 0 ? null : hours;
    return {
      ytd_hours: hours,
      ytd_incident_count: sum(incidents.map((g) => g.incidents)),
      ytd_accidents: accidents,
      ytd_lost_workdays: lost,
      ytd_fr: rate(accidents, denominator),
      ytd_sr: rate(lost, denominator),
      ytd_missing_entries: missing,
    };
  }

  private metrics(
    crew: Worker[],
    plan: number,
    incidents: IncidentGroup[],
    types: Map<string, IncidentTypeRow>,
    hours: number | null,
    missing: number,
    start: string,
    end: string,
  ): Json {
    const byType = new Map<string, number>();
    for (const g of incidents) byType.set(String(g.incident_type_id), (byType.get(String(g.incident_type_id)) ?? 0) + g.incidents);
    const accidents = sum([...byType.entries()].filter(([id]) => types.get(id)?.counts).map(([, count]) => count));
    const lost = sum(incidents.map((g) => g.lost_days));
    const denominator = missing > 0 ? null : hours;
    return {
      start_date: start,
      end_date: end,
      manpower: crew.length,
      plan: plan || null,
      utilization_pct: plan ? round((100 * crew.length) / plan, 1) : null,
      roles: Object.fromEntries(STAT_GROUP.map((role) => [role, crew.filter((w) => w.role === role).length])),
      man_hours: hours,
      missing_areas: missing,
      incidents: sum(incidents.map((g) => g.incidents)),
      accidents,
      lost_workdays: lost,
      fr: rate(accidents, denominator),
      sr: rate(lost, denominator),
      types: [...types.values()]
        .filter((t) => !t.trashed || byType.has(String(t.id)))
        .map((t) => ({ id: Number(t.id), name: t.name, count: byType.get(String(t.id)) ?? 0 })),
    };
  }

  // ---------- dashboard helpers (M9) ----------

  /**
   * `SafetyStatisticsService::rangeIncidentTypes` (dashboard chart C5): the six chart types counted exactly per incident date over the
   * inclusive range, zero counts included, area scoped. Deleted incidents never count.
   */
  async rangeIncidentTypes(
    user: AreaUser,
    areaId: number | null,
    start: string,
    end: string,
  ): Promise<{ key: string; label: string; count: number }[]> {
    const where = await this.areas.scopedWhere(user, {
      deleted_at: null,
      date: { gte: parse(start), lte: parse(end) },
      ...(areaId !== null ? { area_id: BigInt(areaId) } : {}),
    });
    const rows = await this.prisma.db.incidents.groupBy({ by: ['incident_type_id'], where, _count: { _all: true } });
    const types = await this.types();
    const counts = this.chartTypeCounts(
      rows.map((r) => ({ period: '', area_id: 0n, incident_type_id: r.incident_type_id, incidents: r._count._all, lost_days: 0 })),
      types,
    );
    return Object.keys(CHART_TYPES).map((key) => ({ key, label: CHART_TYPES[key][0], count: counts[key] }));
  }

  /** `SafetyStatisticsService::areasWithoutHours` (dashboard): of the given areas (already scoped by the caller), those with no hours entry for the month. */
  async areasWithoutHours(areaIds: bigint[], period: string): Promise<bigint[]> {
    if (areaIds.length === 0) return [];
    // @area-scope-exempt: the caller passes area ids it already scoped to the user
    const entered = await this.prisma.db.safety_stats.findMany({ where: { area_id: { in: areaIds }, period }, select: { area_id: true } });
    const done = new Set(entered.map((e) => String(e.area_id)));
    return areaIds.filter((id) => !done.has(String(id)));
  }

  // ---------- entering the monthly hours ----------

  /** `SafetyStatRequest` rules + `SafetyStatisticsService::save`: the hours of an area and month, capped by the manpower. */
  async save(user: AreaUser, body: unknown): Promise<Json> {
    const input: Input = asInput(body);
    normaliseIntegers(input, ['area_id']);
    const errors = await check(input, {
      area_id: ['required', 'integer', 'min:1'],
      period: ['required', dateYm(), regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/), onOrBefore(this.clock.period())],
      man_hours: ['required', 'numeric', decimalUpTo2(), 'min:0', 'max:999999999999'],
      note: ['nullable', 'string', 'max:2000'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const areaId = toBigIntId(input.area_id);
    await this.areas.authorize(user, areaId); // 403
    if (areaId === null) throw new Error('unreachable'); // authorize() refused a malformed area id
    const period = input.period as string;
    const manHours = Number(input.man_hours);

    const saved = await this.prisma.db.$transaction(
      async (tx) => {
        // @area-scope-exempt: row lock of the area the caller was just authorised for (a deleted area stays reportable)
        const locked = await tx.$queryRaw<{ id: bigint }[]>`SELECT id FROM areas WHERE id = ${areaId} FOR UPDATE`;
        if (locked.length === 0) {
          throw new NotFoundException(`No query results for model [App\\Models\\Area] ${String(areaId)}`);
        }
        const month = `${period}-01`;
        const maximum =
          (await this.workers([areaId], month, endOfMonth(month))).length *
          daysInMonth(month) *
          (await this.settings.all()).max_hours_per_day;
        if (manHours > maximum) {
          throw validationException({
            man_hours: [`Total work man-hours cannot exceed ${maximum.toLocaleString('en-US')} for the available manpower and month.`],
          });
        }
        // @area-scope-exempt: the area was authorised above
        const entry = await tx.safety_stats.findFirst({ where: { area_id: areaId, period } });
        const data = {
          man_hours: (input.man_hours as string | number).toString(),
          note: (input.note as string | null | undefined) ?? null,
        };
        if (entry) return (await tx.safety_stats.modify(entry.id, data)) as Row;
        return await tx.safety_stats.store({ area_id: areaId, period, ...data });
      },
      { timeout: 30_000 },
    );
    return {
      id: Number(saved.id),
      area_id: Number(saved.area_id),
      period: saved.period,
      man_hours: Number(saved.man_hours).toFixed(2),
      note: saved.note,
      created_by: saved.created_by === null ? null : Number(saved.created_by),
      updated_by: saved.updated_by === null ? null : Number(saved.updated_by),
      created_at: iso(saved.created_at),
      updated_at: iso(saved.updated_at),
    };
  }
}
