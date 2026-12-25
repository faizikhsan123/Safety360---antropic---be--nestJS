import { createHash, randomUUID } from 'node:crypto';
import { ForbiddenException, Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { PermissionsService } from '../auth/permissions.service';
import { CacheService } from '../common/cache/cache.service';
import { ClockService } from '../common/clock/clock.service';
import { IncidentsService } from '../incidents/incidents.service';
import { rate, round } from '../incidents/safety-rates';
import { SafetyStatisticsService } from '../incidents/safety-statistics.service';
import { WorkInspectionsService } from '../inspections/work-inspections.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { PpeInspectionService } from '../ppe/ppe-inspection.service';
import { PpeObservationsService } from '../ppe/ppe-observations.service';
import { PpeStockService } from '../ppe/ppe-stock.service';
import { PrismaService } from '../prisma/prisma.service';
import { SharedEquipmentSubmissionsService } from '../shared-equipment/shared-equipment-submissions.service';
import { TbmService } from '../tbm/tbm.service';
import { TechAnalyticsService } from '../tech-activities/tech-analytics.service';
import { ToolInspectionService } from '../tools/tool-inspection.service';
import { ToolStockService } from '../tools/tool-stock.service';
import { EXPIRING_DAYS } from '../training/training-status';
import { TrainingReportsService } from '../training/training-reports.service';
import { daysInMonth, endOfMonth, isWeekday, ranges, type DashboardRanges } from './dashboard.dates';

type Json = Record<string, unknown>;

export const DASHBOARD_REVISION = 'dashboard:revision';
export const CACHE_SECONDS = 90;
/** Example names per attention row. */
export const EXAMPLES = 3;
/** Monthly submission reminders show only in the last N days of the month. */
export const REMINDER_DAYS = 7;
/** The PPE suitability inspection reminder shows in the last N days of the month. */
export const PPE_INSPECTION_REMINDER_DAYS = 14;

/** Tile key => permission that unlocks it (also the fixed display order). */
export const TILE_PERMISSIONS: Record<string, string> = {
  manpower: 'incident.view',
  work_man_hours: 'incident.view',
  ppe_compliance: 'ppe.view',
  training: 'training.view',
  tasks: 'activity.view',
  inspections: 'inspection.view',
  incidents: 'incident.view',
  tbm: 'tbm.view',
};
const KEY_PERMISSIONS = [...Object.values(TILE_PERMISSIONS), 'tools.view', 'shared_equipment.view', 'ppe.view'];

interface AreaRow {
  id: bigint;
  code: string;
  name: string;
}
interface Ctx {
  user: AreaUser;
  can: Set<string>;
  areaId: number | null;
  areas: Map<string, AreaRow>;
  r: DashboardRanges;
  endMonth: string;
  today: string;
  training?: Json;
  incidentSummary?: Json;
}
interface Link {
  to: string;
  area_id: number | null;
  start?: string;
  end?: string;
  period?: string;
  approximate: boolean;
  query: Json;
}
interface MonthAgg {
  hours: number | null;
  missing: number;
  incidents: number;
  accidents: number;
  lost_workdays: number;
  fr: number | null;
  sr: number | null;
  last: Json | null;
}

const num = (v: unknown): number => Number(v);

/**
 * Dashboard summary (Laravel Phase 18, `DashboardService`): KPI tiles and "Needs attention" rows for a date range and an area.
 * Composes the module services, so a tile always equals its own page. A section the user may not view is left out (never a
 * whole-page 403). Cached 90 s per user, scope and filter with Postgres-backed revision keys.
 *
 * CACHE KEY: sha256 of [dashboard revision, technical analytics revision, user id, owner flag, the user's sorted area ids, the
 * permission flags that decide the sections, start / end / previous range / area filter, today (Asia/Jakarta)]. The area ids and
 * permissions are read fresh for every request, so a viewer whose areas change never reads another scope's entry.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly cache: CacheService,
    private readonly clock: ClockService,
    private readonly permissions: PermissionsService,
    private readonly statistics: SafetyStatisticsService,
    private readonly tech: TechAnalyticsService,
    private readonly observations: PpeObservationsService,
    private readonly training: TrainingReportsService,
    private readonly tbm: TbmService,
    private readonly incidents: IncidentsService,
    private readonly inspections: WorkInspectionsService,
    private readonly ppeStock: PpeStockService,
    private readonly toolStock: ToolStockService,
    private readonly ppeInspections: PpeInspectionService,
    private readonly toolInspections: ToolInspectionService,
    private readonly sharedEquipment: SharedEquipmentSubmissionsService,
  ) {}

  /** `DashboardService::invalidate()`: a new revision makes every cached dashboard key unreachable. */
  async invalidate(): Promise<void> {
    await this.cache.forever(DASHBOARD_REVISION, randomUUID());
  }

  async summary(user: AreaUser, start: string, end: string, areaId: number | null): Promise<Json> {
    if (areaId !== null && !(await this.areas.canAccess(user, areaId))) throw new ForbiddenException();
    const key = await this.cacheKey(user, start, end, areaId);
    return this.cache.remember(key, CACHE_SECONDS, () => this.build(user, start, end, areaId));
  }

  async cacheKey(user: AreaUser, start: string, end: string, areaId: number | null): Promise<string> {
    const r = ranges(start, end);
    const areaIds = (await this.areas.areaIds(user)).map(String).sort((a, b) => Number(a) - Number(b));
    const flags = await Promise.all(KEY_PERMISSIONS.map((p) => this.permissions.can(user.role, p)));
    const material = JSON.stringify([
      (await this.cache.get<string>(DASHBOARD_REVISION)) ?? 'initial',
      await this.tech.revision(),
      user.id,
      user.role === ROLE_OWNER,
      areaIds,
      flags,
      { start, end, previous_start: r.prevStart, previous_end: r.prevEnd, area_id: areaId },
      this.clock.today(),
    ]);
    return `dashboard:summary:${createHash('sha256').update(material).digest('hex')}`;
  }

  private async build(user: AreaUser, start: string, end: string, areaId: number | null): Promise<Json> {
    const now = this.clock.now();
    const today = this.clock.today(now);
    const r = ranges(start, end);
    const scope = await this.areas.visibleTo(user, 'id');
    const rows = await this.prisma.db.areas.findMany({
      where: { is_active: true, AND: [scope, areaId === null ? {} : { id: BigInt(areaId) }] },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true },
    });
    const can = new Set<string>();
    for (const p of KEY_PERMISSIONS) if (await this.permissions.can(user.role, p)) can.add(p);
    const ctx: Ctx = { user, can, areaId, areas: new Map(rows.map((a) => [String(a.id), a])), r, endMonth: end.slice(0, 7), today };

    const kpis = await this.kpis(ctx);
    const filtered =
      areaId === null
        ? null
        : await this.prisma.db.areas.findFirst({
            where: { id: BigInt(areaId), ...WITH_TRASHED },
            select: { id: true, code: true, name: true },
          });
    return {
      kpis,
      attention: await this.attention(ctx),
      meta: {
        start,
        end,
        previous_start: r.prevStart,
        previous_end: r.prevEnd,
        days: r.days,
        area: filtered === null ? null : { id: num(filtered.id), code: filtered.code, name: filtered.name },
        generated_at: this.jakartaIso(now),
        timezone: 'Asia/Jakarta',
        reminders_period: today.slice(0, 7),
      },
    };
  }

  /** ISO-8601 with the +07:00 offset, like Carbon `toIso8601String()` in Asia/Jakarta. */
  jakartaIso(at: Date): string {
    const shifted = new Date(at.getTime() + 7 * 3_600_000);
    return `${shifted.toISOString().slice(0, 19)}+07:00`;
  }

  // ---------------------------------------------------------------- KPI tiles

  private async kpis(c: Ctx): Promise<Record<string, Json>> {
    const { user, areaId: area, r } = c;
    const areaFilter = area === null ? {} : { area_id: String(area) };
    const range: [string, string] = [r.start, r.end];
    const prevRange: [string, string] = [r.prevStart, r.prevEnd];
    const tiles: Record<string, Json> = {};
    const daily = { type: 'daily' };
    // Months touched by the range and by the previous range (monthly statistics).
    const from = r.start.slice(0, 7);
    const to = c.endMonth;
    const prevFrom = r.prevStart.slice(0, 7);
    const prevTo = r.prevEnd.slice(0, 7);
    const monthly = { type: 'monthly', from, to, exact: r.start.slice(8) === '01' && r.end === endOfMonth(r.end) };

    if (c.can.has('activity.view')) {
      const sums = await this.tech.rangeSummaries(user, area, { cur: range, prev: prevRange });
      const s = sums.cur;
      const p = sums.prev.total > 0 ? sums.prev : null;
      tiles.tasks = this.tile(
        c,
        'tasks',
        'Technical tasks',
        'tasks',
        s.total,
        p?.total ?? null,
        this.link(c, '/activities/analytics', 'month'),
        daily,
        {
          pm: s.pm.count,
          cm: s.cm.count,
          pm_pct: s.pm_pct,
          cm_pct: s.cm_pct,
          done: s.done,
          achievement_pct: s.done_pct,
          previous_pm: p?.pm.count ?? null,
          previous_cm: p?.cm.count ?? null,
        },
      );
    }

    if (c.can.has('incident.view')) {
      const stat = await this.statistics.report(user, {
        start_date: `${prevFrom}-01`,
        end_date: endOfMonth(`${to}-01`),
        ...(area === null ? {} : { area_id: String(area) }),
      });
      const rows = new Map((stat.months as Json[]).map((m) => [m.period as string, m]));
      const cur = this.aggregateMonths(rows, from, to);
      const prev = this.aggregateMonths(rows, prevFrom, prevTo);
      const last = cur.last as Json;
      const prevLast = prev.last;
      const ytd = stat.selected as Json;
      // Manpower: the figure of the last month touched (a head count, not a sum).
      tiles.manpower = this.tile(
        c,
        'manpower',
        'Manpower',
        'people',
        last.manpower as number,
        prevLast && (prevLast.manpower as number) > 0 ? (prevLast.manpower as number) : null,
        this.link(c, '/incidents/statistics', 'range'),
        monthly,
        { actual: last.manpower, plan: last.plan, percent: last.utilization_pct },
      );
      // K86: this is the TOTAL work man-hours of the monthly statistic, never the technical man-hours of the activity log.
      tiles.work_man_hours = this.tile(
        c,
        'work_man_hours',
        'Total work man-hours',
        'hours',
        cur.hours,
        prev.hours,
        this.link(c, '/incidents/statistics', 'range'),
        monthly,
        {
          not_entered: cur.hours === null,
          missing_areas: cur.missing,
          ytd: ytd.ytd_hours,
          ytd_label: 'Total work man-hours (year to date)',
        },
      );
      const summary = (c.incidentSummary = await this.incidents.summary(user, { filter: { period: c.endMonth, ...areaFilter } }));
      tiles.incidents = this.tile(
        c,
        'incidents',
        'Incidents',
        'incidents',
        cur.incidents,
        prev.incidents,
        this.link(c, '/incidents/reports', 'range'),
        monthly,
        {
          year: summary.year,
          accidents_year: summary.accidents,
          open: summary.open,
          accidents: cur.accidents,
          lost_workdays: cur.lost_workdays,
          fr: cur.fr,
          sr: cur.sr,
          previous_fr: prev.fr,
          previous_sr: prev.sr,
        },
      );
    }

    if (c.can.has('ppe.view')) {
      const rates = await this.observations.rangeRates(user, area, { cur: range, prev: prevRange });
      const cur = rates.cur;
      const prev = rates.prev;
      tiles.ppe_compliance = this.tile(
        c,
        'ppe_compliance',
        'PPE compliance',
        'percent',
        cur.compliance_pct,
        prev.compliance_pct,
        this.link(c, '/ppe/compliance', 'month'),
        daily,
        {
          unsafe_pct: cur.unsafe_pct,
          previous_unsafe_pct: prev.unsafe_pct,
          observations: cur.total,
          compliant: cur.compliant,
          unsafe: cur.unsafe,
        },
      );
    }

    if (c.can.has('training.view')) {
      const o = (await this.trainingAttention(c)).overall as Json;
      // Training status is "as of today" (expiry dates), so there is no previous value and the range does not apply.
      tiles.training = this.tile(
        c,
        'training',
        'Training compliance',
        'percent',
        o.percent as number | null,
        null,
        this.link(c, '/training/compliance'),
        daily,
        {
          required: o.required,
          fulfilled: o.fulfilled,
          as_of: c.today,
        },
      );
    }

    if (c.can.has('inspection.view')) {
      const cur = await this.inspections.stats(user, {
        date_from: range[0],
        date_to: range[1],
        area_id: area === null ? null : String(area),
      });
      const prev = await this.inspections.stats(user, {
        date_from: prevRange[0],
        date_to: prevRange[1],
        area_id: area === null ? null : String(area),
      });
      tiles.inspections = this.tile(
        c,
        'inspections',
        'Work area inspections',
        'percent',
        cur.coverage_pct as number | null,
        prev.coverage_pct as number | null,
        this.link(c, '/inspections/list', 'month'),
        daily,
        { covered: cur.covered, workdays: cur.workdays, submitted: cur.submitted, drafts: cur.drafts, no_answers: cur.no_answers },
      );
    }

    if (c.can.has('tbm.view')) {
      const filterOf = ([f, t]: [string, string]) => ({ filter: { from: f, to: t, ...areaFilter } });
      const cur = await this.tbm.summary(user, filterOf(range));
      const prev = await this.tbm.summary(user, filterOf(prevRange));
      tiles.tbm = this.tile(
        c,
        'tbm',
        'Safety Sharing (TBM) sessions',
        'sessions',
        cur.sessions as number,
        (prev.sessions as number) > 0 ? (prev.sessions as number) : null,
        this.link(c, '/tbm/sessions', 'range'),
        daily,
        { average_attendees: cur.average_attendees, unique_topics: cur.unique_topics },
      );
    }

    // Fixed display order.
    return Object.fromEntries(
      Object.keys(TILE_PERMISSIONS)
        .filter((k) => k in tiles)
        .map((k) => [k, tiles[k]]),
    );
  }

  /**
   * Sums the monthly statistics rows of the months from..to (YYYY-MM): hours and incidents are summed (hours null when no month has an
   * entry), FR / SR use the summed numerators over the summed hours (null when any month misses an entry), `last` is the final month's row.
   */
  private aggregateMonths(rows: Map<string, Json>, from: string, to: string): MonthAgg {
    const inside = [...rows.values()].filter((m) => (m.period as string) >= from && (m.period as string) <= to);
    const entered = inside.filter((m) => m.man_hours !== null && m.man_hours !== undefined);
    const sum = (list: Json[], key: string) => list.reduce((total, m) => total + num(m[key] ?? 0), 0);
    const hours = entered.length === 0 ? null : round(sum(entered, 'man_hours'), 2);
    const missing = sum(inside, 'missing_areas');
    const accidents = sum(inside, 'accidents');
    const lost = sum(inside, 'lost_workdays');
    const denominator = missing > 0 ? null : hours;
    return {
      hours,
      missing,
      incidents: sum(inside, 'incidents'),
      accidents,
      lost_workdays: lost,
      fr: rate(accidents, denominator),
      sr: rate(lost, denominator),
      last: inside.at(-1) ?? null,
    };
  }

  /** One tile: headline `value`, `previous` (null = no data), `delta` (null unless both exist), a drill-down link, the data `basis` and tile specific fields. */
  private tile(
    _c: Ctx,
    key: string,
    label: string,
    unit: string,
    value: number | null,
    previous: number | null,
    link: Link,
    basis: Json,
    extra: Json,
  ): Json {
    return {
      key,
      label,
      unit,
      value,
      previous,
      delta: value !== null && previous !== null ? round(value - previous, 1) : null,
      link,
      basis,
      ...extra,
    };
  }

  /**
   * Drill-down link. `mode`: 'range' = the target page filters by date (`start`, `end`); 'month' = the target page only has a month filter,
   * so `period` is the END month and `approximate` is true unless the range is exactly that one month (day 1 to its last day or today);
   * 'none' = no date. An explicit `period` (monthly reminders) is the current month and is exact.
   */
  private link(c: Ctx, to: string, mode: 'range' | 'month' | 'none' = 'none', period: string | null = null, query: Json = {}): Link {
    const link: Link = { to, area_id: c.areaId, approximate: false, query };
    if (period !== null) {
      return { to, area_id: c.areaId, period, approximate: false, query };
    }
    if (mode === 'range') return { to, area_id: c.areaId, start: c.r.start, end: c.r.end, approximate: false, query };
    if (mode === 'month') {
      const monthEnd = endOfMonth(c.r.end);
      const oneMonth =
        c.r.start.slice(8) === '01' && c.r.start.slice(0, 7) === c.endMonth && c.r.end === (monthEnd < c.today ? monthEnd : c.today);
      return { to, area_id: c.areaId, period: c.endMonth, approximate: !oneMonth, query };
    }
    return link;
  }

  /** One training pass per request (the tile and the attention rows share it). */
  private async trainingAttention(c: Ctx): Promise<Json> {
    c.training ??= await this.training.attention(
      c.user,
      {
        area_id: c.areaId === null ? null : BigInt(c.areaId),
        group: null,
        include_inactive: false,
        required_only: false,
        status: null,
        training_id: null,
      },
      EXAMPLES,
    );
    return c.training;
  }

  // ---------------------------------------------------------------- Needs attention

  /** Red rows first, then amber. Describes TODAY and the current month, never the selected range. */
  private async attention(c: Ctx): Promise<Json[]> {
    const { user, areaId: area } = c;
    const areaFilter = area === null ? {} : { area_id: String(area) };
    const areaStr = area === null ? undefined : String(area);
    const current = c.today.slice(0, 7);
    const daysLeft = daysInMonth(c.today) - Number(c.today.slice(8));
    const inLast = (days: number) => daysLeft < days;
    const areaIds = [...c.areas.values()].map((a) => a.id);
    const areaNames = (ids: bigint[]) => ids.slice(0, EXAMPLES).map((id) => c.areas.get(String(id))!.name);
    const rows: Json[] = [];
    const add = (code: string, severity: 'red' | 'amber', label: string, count: number, examples: string[], link: Link) => {
      if (count > 0) rows.push({ code, severity, label, count, examples: [...examples], link });
    };

    if (c.can.has('ppe.view')) {
      const db = this.prisma.db;
      const s = await this.ppeStock.summary(db, user, areaFilter);
      const names = (status: string, count: number) =>
        count === 0 ? Promise.resolve([] as string[]) : this.ppeStock.exampleNames(db, user, areaStr, status, EXAMPLES);
      add(
        'ppe_out_of_stock',
        'red',
        'PPE out of stock',
        s.out_of_stock,
        await names('Out of stock', s.out_of_stock),
        this.link(c, '/ppe/stock', 'none', null, { status: 'Out of stock' }),
      );
      add(
        'ppe_below_minimum',
        'amber',
        'PPE below minimum stock',
        s.below_minimum,
        await names('Below minimum', s.below_minimum),
        this.link(c, '/ppe/stock', 'none', null, { status: 'Below minimum' }),
      );
    }

    const t = c.can.has('training.view') ? await this.trainingAttention(c) : null;
    const group = (key: string) => t![key] as { count: number; examples: string[] };
    if (t)
      add(
        'training_expired',
        'red',
        'Training expired',
        group('expired').count,
        group('expired').examples,
        this.link(c, '/training/status'),
      );

    if (c.can.has('incident.view')) {
      const open = num((c.incidentSummary ??= await this.incidents.summary(user, { filter: { period: c.endMonth, ...areaFilter } })).open);
      const examples = open === 0 ? [] : await this.openIncidentExamples(user, area);
      add('incidents_open', 'red', 'Open incidents', open, examples, this.link(c, '/incidents/reports'));
    }

    if (c.can.has('tools.view')) {
      const s = await this.toolStock.summary(this.prisma.db, user, areaFilter);
      const count = s.below_minimum + s.out_of_stock;
      const examples = count === 0 ? [] : await this.toolStock.exampleNames(this.prisma.db, user, areaStr, EXAMPLES);
      add('tools_below_minimum', 'amber', 'Tools below minimum stock', count, examples, this.link(c, '/tools/stock'));
    }

    if (t) {
      add(
        'training_expiring',
        'amber',
        `Training expiring within ${EXPIRING_DAYS} days`,
        group('expiring').count,
        group('expiring').examples,
        this.link(c, '/training/status'),
      );
      add(
        'training_not_trained',
        'amber',
        'Required training not done',
        group('not_trained').count,
        group('not_trained').examples,
        this.link(c, '/training/compliance'),
      );
    }

    if (c.can.has('ppe.view') && inLast(PPE_INSPECTION_REMINDER_DAYS)) {
      const ids = await this.ppeInspections.areasNotCompleted(areaIds, current);
      add(
        'ppe_inspection_pending',
        'amber',
        'PPE suitability inspection not completed',
        ids.length,
        areaNames(ids),
        this.link(c, '/ppe/suitability', 'none', current),
      );
    }

    if (c.can.has('inspection.view')) {
      const waiting = await this.inspections.awaitingAcknowledgement(user, area, EXAMPLES);
      add(
        'inspections_awaiting_ack',
        'amber',
        'Work inspections waiting for acknowledgement',
        waiting.count,
        waiting.examples.map((i) => `${i.number ?? 'Inspection'} ${this.dMonY(i.date)}`.trim()),
        this.link(c, '/inspections/list', 'none', null, { status: 'Submitted' }),
      );
      if (isWeekday(c.today)) {
        const ids = await this.inspections.areasWithoutInspectionOn(areaIds, c.today);
        add(
          'inspection_missing_today',
          'amber',
          "Today's daily work inspection missing",
          ids.length,
          areaNames(ids),
          this.link(c, '/inspections/list', 'none', current),
        );
      }
    }

    if (c.can.has('incident.view') && inLast(REMINDER_DAYS)) {
      const ids = await this.statistics.areasWithoutHours(areaIds, current);
      add(
        'hours_not_entered',
        'amber',
        'Total work man-hours not entered',
        ids.length,
        areaNames(ids),
        this.link(c, '/incidents/statistics', 'none', current),
      );
    }

    if (c.can.has('tools.view') && inLast(REMINDER_DAYS)) {
      const board = await this.toolInspections.board(user, { filter: { period: current, ...areaFilter } });
      const open = board.data.filter((row) => ((row.inspection as Json | null)?.status ?? null) !== 'submitted');
      add(
        'tool_inspection_not_submitted',
        'amber',
        'Tool inspection not submitted for the month',
        open.length,
        open.slice(0, EXAMPLES).map((row) => (row.worker as Json).name as string),
        this.link(c, '/tools/inspections', 'none', current),
      );
    }

    if (c.can.has('shared_equipment.view') && inLast(REMINDER_DAYS)) {
      const ids = await this.sharedEquipment.areasNotSubmitted(areaIds, current);
      add(
        'shared_equipment_not_submitted',
        'amber',
        'Body Harness / Shared Equipment check not submitted',
        ids.length,
        areaNames(ids),
        this.link(c, '/shared-equipment/check', 'none', current),
      );
    }

    return rows.sort((a, b) => (a.severity === 'red' ? 0 : 1) - (b.severity === 'red' ? 0 : 1)); // stable
  }

  /** "d-M-Y" (21-Oct-2026), Carbon `format('d-M-Y')`. */
  private dMonY(date: string): string {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${date.slice(8, 10)}-${months[Number(date.slice(5, 7)) - 1]}-${date.slice(0, 4)}`;
  }

  /** The oldest open incidents ("INC-2026-00001 Near miss"), area scoped. */
  private async openIncidentExamples(user: AreaUser, area: number | null): Promise<string[]> {
    const where = await this.areas.scopedWhere(user, {
      deleted_at: null,
      status: { not: 'Closed' },
      ...(area === null ? {} : { area_id: BigInt(area) }),
    });
    const rows = await this.prisma.db.incidents.findMany({
      where,
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: EXAMPLES,
      select: { number: true, incident_types: { select: { name: true, deleted_at: true } } },
    });
    return rows.map((i) =>
      `${i.number ?? ''} ${i.incident_types && i.incident_types.deleted_at === null ? i.incident_types.name : ''}`.trim(),
    );
  }
}
