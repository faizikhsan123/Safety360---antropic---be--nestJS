import { Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { afterOrEqual, dateYmd, parseYmd, regex, validate, type RuleFn, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { ymd } from '../master/master.casts';
import { PrismaService } from '../prisma/prisma.service';
import { STATUS_CANCELLED } from './tech-activity.constants';
import type { AnalyticsOptions, AnalyticsReport } from './tech-analytics.service';
import { TechAnalyticsService } from './tech-analytics.service';

type Row = Record<string, unknown>;

const isMap: RuleFn = (value, ctx) =>
  value !== null && typeof value === 'object' ? null : ctx.message('array', 'The filter field must be an array.');

const asRecord = (value: unknown): Row => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {});

/** TechAnalyticsController / TechnicalAnalyticsRequest, PmiCoverageController + Service, TagHistoryController. */
@Injectable()
export class TechReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly analytics: TechAnalyticsService,
  ) {}

  /**
   * `TechnicalAnalyticsRequest::options`: `filter[period]` (or the alias `period`) and `filter[area_id]` (or the alias `area` =
   * area code). period 2000-01 .. 2100-12. The area must exist (an unknown id would only spray cache keys).
   */
  async options(query: Row): Promise<AnalyticsOptions> {
    const filter = await this.filterOf(query);
    const spec: Spec = {
      filter: ['required', isMap],
      'filter.period': ['required', regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/)],
      'filter.area_id': ['nullable', 'integer', 'min:1', this.areaExists()],
    };
    await validate({ filter }, spec);
    const data = asRecord(filter);
    return { period: String(data.period), area_id: data.area_id === null || data.area_id === undefined ? null : Number(data.area_id) };
  }

  /** The `filter` input with the `period` / `area` aliases applied (a non-array filter is left as it is: the rules reject it). */
  private async filterOf(query: Row): Promise<unknown> {
    const filter = query.filter ?? {};
    if (filter === null || typeof filter !== 'object' || Array.isArray(filter)) return filter;
    const out: Row = { ...(filter as Row) };
    if (out.period === undefined || out.period === null) out.period = query.period ?? null;
    const missingArea = out.area_id === undefined || out.area_id === null;
    if (missingArea && query.area !== undefined && query.area !== null && query.area !== '') {
      if (typeof query.area !== 'string') throw validationException({ area: ['Choose an area code.'] });
      // @area-scope-exempt: not a scoped table here: `areas` is the master of areas, looked up by code (no area_id column)
      const area = await this.prisma.db.areas.findFirst({ where: { code: query.area, deleted_at: undefined }, select: { id: true } });
      if (!area) throw validationException({ area: ['Unknown area code.'] });
      out.area_id = Number(area.id);
    }
    return out;
  }

  /** `Rule::exists('areas', 'id')` (deleted areas count, like Laravel's rule without withoutTrashed). */
  private areaExists(): RuleFn {
    return async (value, ctx) => {
      if (!/^[+-]?\d{1,18}$/.test(String(value))) return null; // `integer` reports it
      const key = toBigIntId(String(value));
      const found = key === null ? 0 : await this.prisma.db.areas.count({ where: { id: key, deleted_at: undefined } });
      return found > 0 ? null : ctx.message('exists', `The selected ${ctx.path.replace(/_/g, ' ')} is invalid.`);
    };
  }

  async technical(user: AreaUser, query: Row): Promise<AnalyticsReport> {
    return this.analytics.report(user, await this.options(query));
  }

  /** K88: coverage counts every non-Cancelled activity per tag and month; zero has no compliance meaning. */
  async pmiCoverage(
    user: AreaUser,
    query: Row,
  ): Promise<{ year: number; equipment: { id: number; tag: string; area_id: number; counts: number[] }[] }> {
    await validate(
      query,
      {
        'filter.year': ['required', 'integer', 'between:2000,2100'],
        'filter.area_id': ['nullable', 'integer'],
        'filter.instrument_type_id': ['nullable', 'integer'],
      },
      {},
    );
    const filter = asRecord(query.filter);
    const year = Number(filter.year);
    const where: Row = {};
    for (const key of ['area_id', 'instrument_type_id']) {
      if (filter[key] !== undefined && filter[key] !== null && filter[key] !== '') {
        const id = toBigIntId(Number(filter[key]));
        where[key] = id ?? -1n; // out of range / non-positive: no such row
      }
    }
    const equipment = await this.prisma.db.equipment.findMany({
      where: await this.areas.scopedWhere(user, where),
      orderBy: [{ tag: 'asc' }, { id: 'asc' }],
      select: { id: true, tag: true, area_id: true },
    });
    const counts = new Map<string, number[]>();
    if (equipment.length > 0) {
      const pivots = await this.prisma.db.tech_activities.findMany({
        where: await this.areas.scopedWhere(user, {
          status: { not: STATUS_CANCELLED },
          date: { gte: parseYmd(`${year}-01-01`) ?? undefined, lte: parseYmd(`${year}-12-31`) ?? undefined },
          tech_activity_equipment: { some: { equipment_id: { in: equipment.map((e) => e.id) } } },
        }),
        select: {
          date: true,
          tech_activity_equipment: { where: { equipment_id: { in: equipment.map((e) => e.id) } }, select: { equipment_id: true } },
        },
      });
      for (const activity of pivots) {
        const month = activity.date.getUTCMonth();
        for (const link of activity.tech_activity_equipment) {
          const key = String(link.equipment_id);
          const months = counts.get(key) ?? counts.set(key, Array<number>(12).fill(0)).get(key)!;
          months[month]++;
        }
      }
    }
    return {
      year,
      equipment: equipment.map((e) => ({
        id: Number(e.id),
        tag: e.tag,
        area_id: Number(e.area_id),
        counts: counts.get(String(e.id)) ?? Array<number>(12).fill(0),
      })),
    };
  }

  /** `equipment/{id}/activity-summary`: how often and when a tag was used (non-deleted activities the user may see). */
  async tagHistory(user: AreaUser, id: number, query: Row) {
    const key = toBigIntId(id);
    const tag =
      key === null
        ? null
        : await this.prisma.db.equipment.findFirst({
            where: await this.areas.scopedWhere(user, { id: key }),
            select: { id: true, tag: true, component_name: true },
          });
    if (!tag) throw new NotFoundException(`No query results for model [App\\Models\\Equipment] ${id}`);

    const from = asRecord(query.filter).date_from;
    const spec: Spec = {
      filter: ['sometimes', isMap],
      'filter.date_from': ['nullable', dateYmd()],
      'filter.date_to': ['nullable', dateYmd(), ...(typeof from === 'string' && from !== '' ? [afterOrEqual('filter.date_from')] : [])],
    };
    await validate(query, spec);
    const filters = asRecord(query.filter);

    const range: Row = {};
    if (typeof filters.date_from === 'string' && filters.date_from !== '') range.gte = parseYmd(filters.date_from) ?? undefined;
    if (typeof filters.date_to === 'string' && filters.date_to !== '') range.lte = parseYmd(filters.date_to) ?? undefined;
    const summary = await this.prisma.db.tech_activities.aggregate({
      where: await this.areas.scopedWhere(user, {
        tech_activity_equipment: { some: { equipment_id: tag.id } },
        ...(Object.keys(range).length > 0 ? { date: range } : {}),
      }),
      _count: { _all: true },
      _min: { date: true },
      _max: { date: true },
    });
    return {
      id: Number(tag.id),
      tag: tag.tag,
      component_name: tag.component_name,
      activity_count: summary._count._all,
      first_date: ymd(summary._min.date),
      last_date: ymd(summary._max.date),
    };
  }
}

export type { AnalyticsReport };
