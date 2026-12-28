import { ROLE_OWNER } from '../auth/permissions';
import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AttachmentsService } from '../attachments/attachments.service';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { parseListQuery, type ParsedListQuery } from '../common/query/list-query';
import { NumberService } from '../common/numbering/number.service';
import {
  afterOrEqual,
  dateYmd,
  inList,
  parseYmd,
  present as presentRule,
  regex,
  validate,
  type RuleFn,
  type Spec,
} from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { MAINTENANCE_CLASS } from '../master/master-options';
import { iso, num, ymd } from '../master/master.casts';
import { conflict } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { ONLY_TRASHED, WITH_TRASHED } from '../prisma/extensions/model-extension';
import { RequestContext } from '../common/context/request-context';
import { NOT_CANCELLED, NOT_DONE, STATUS_CANCELLED, STATUS_DONE, TECH_ACTIVITY_MORPH, workHours } from './tech-activity.constants';
import { TechActivityRequests, type ActivityInput } from './tech-activity.request';
import { summarize, type StatsRow, type Summary } from './tech-activity-stats';
import { TechAnalyticsService } from './tech-analytics.service';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;

const HARD_DELETE_NOT_ALLOWED = 'Delete the record first; hard delete is only allowed from Deleted data.';
const LINK_MESSAGE = 'Choose a submitted inspection in the same area within seven days.';
const ID_LIST = /^\d{1,18}(,\d{1,18})*$/;
/** The notif text search looks ids up first (a BigInt column has no LIKE in Prisma); more than this many matches are cut off. */
const NOTIF_SEARCH_CAP = 20_000;

const FILTERS = [
  'area_id',
  'date_from',
  'date_to',
  'period',
  'equipment_id',
  'worker_id',
  'plant_area_id',
  'plant_missing',
  'category_missing',
  'activity_category_id',
  'maintenance_class',
  'priority',
  'status',
  'search',
  'trashed',
] as const;
const SORTS = ['date', 'number', 'updated_at', 'created_at', 'notif'] as const;

const INCLUDE = {
  areas: { select: { id: true, code: true, name: true } },
  plant_areas: { select: { id: true, name: true } },
  activity_categories: { select: { id: true, name: true } },
  tech_activity_equipment: {
    orderBy: [{ position: 'asc' }, { equipment_id: 'asc' }],
    select: { equipment: { select: { id: true, tag: true, component_name: true, plant_area_id: true } } },
  },
  tech_activity_crew: {
    orderBy: [{ position: 'asc' }, { worker_id: 'asc' }],
    select: { workers: { select: { id: true, uid: true, name: true } } },
  },
} satisfies Prisma.tech_activitiesInclude;
type ActivityRow = Prisma.tech_activitiesGetPayload<{ include: typeof INCLUDE }>;
/** A transaction client of the extended Prisma client, as far as the pivot / history helpers need it. */
type Tx = Pick<PrismaService['db'], 'tech_activity_equipment' | 'tech_activity_crew' | 'activity_log'>;

/** ConvertEmptyStringsToNull + TrimStrings for a query string (the body is handled by the global interceptor). */
function normalizeQuery(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (Array.isArray(value)) return value.map(normalizeQuery);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeQuery(v)]));
  return value;
}

/** Laravel `array` also accepts an associative array: `filter[x]=y` arrives as an object. */
const keyedArray: RuleFn = (value, ctx) =>
  value !== null && typeof value === 'object' ? null : ctx.message('array', `The ${ctx.path} field must be an array.`);

const idList = (): Spec[string] => ['sometimes', 'nullable', 'string', regex(ID_LIST)];
const FILTER_SPEC: Spec = {
  filter: ['sometimes', keyedArray],
  'filter.date_from': ['sometimes', 'nullable', dateYmd()],
  'filter.date_to': ['sometimes', 'nullable', dateYmd(), afterOrEqual('filter.date_from')],
  'filter.period': ['sometimes', 'nullable', regex(/^\d{4}-(0[1-9]|1[0-2])$/)],
  'filter.maintenance_class': ['sometimes', 'nullable', inList(MAINTENANCE_CLASS)],
  'filter.status': ['sometimes', 'nullable', 'string'],
  'filter.area_id': idList(),
  'filter.equipment_id': idList(),
  'filter.worker_id': idList(),
  'filter.plant_area_id': idList(),
  'filter.plant_missing': ['sometimes', inList(['true', 'false', '1', '0'])],
  'filter.category_missing': ['sometimes', inList(['true', 'false', '1', '0'])],
  'filter.activity_category_id': idList(),
};
const FILTER_MESSAGES = {
  'filter.date_to.after_or_equal': 'The end date must be on or after the start date.',
  'filter.period.regex': 'The period must look like 2026-08.',
  ...Object.fromEntries(
    ['area_id', 'equipment_id', 'worker_id', 'plant_area_id', 'activity_category_id'].map((f) => [
      `filter.${f}.regex`,
      'Use a number (or numbers separated by commas).',
    ]),
  ),
};

const bigIds = (values: string[] | undefined): bigint[] =>
  (values ?? [])
    .filter((v) => /^\d{1,18}$/.test(v))
    .map(BigInt)
    .filter((v) => v > 0n); // PHP: array_filter(array_map('intval', ...))

/** spatie turns the strings "true" / "false" of a filter into booleans before a callback sees them; PHP then truthiness-tests the rest. */
const truthy = (values: string[] | undefined): boolean => {
  if (!values || values.length === 0) return false;
  if (values.length > 1) return true; // an array is truthy
  const v = values[0];
  return v === 'true' || (v !== 'false' && v !== '0' && v !== '');
};

/** PHP `(string) $value` of a spatie filter value (true -> "1", false -> ""). */
const searchTerm = (values: string[] | undefined): string => {
  const joined = (values ?? []).join(',').trim();
  return joined === 'true' ? '1' : joined === 'false' ? '' : joined;
};

const addDays = (day: string, n: number): Date => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000);

export interface ListContext {
  parsed: ParsedListQuery;
  where: Prisma.tech_activitiesWhereInput;
}

/**
 * Technical activity log (TechActivityController + TechActivityService + TechActivityStatsService glue). Every read goes
 * through `areas.scopedWhere` / `visibleTo` (a record of another area is a 404); writes validate first (422), look the record
 * up through the scope (404), then write inside one transaction: number (NumberService under a row lock), blame, audit log
 * (via the model helpers), tag / crew pivots with their history rows. After a COMMIT the analytics cache revision is bumped.
 */
@Injectable()
export class TechActivitiesService {
  private readonly logger = new Logger('TechActivities');

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly requests: TechActivityRequests,
    private readonly analytics: TechAnalyticsService,
    private readonly attachments: AttachmentsService,
    private readonly clock: ClockService,
    private readonly numbers: NumberService,
  ) {}

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [${TECH_ACTIVITY_MORPH}] ${String(id)}`);
  }

  // ---------- reading ----------

  /** `query()->findOrFail`: through the area scope, optionally with deleted rows; 404 otherwise. */
  async findRecord(user: AreaUser, id: number, withTrashed = false): Promise<ActivityRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.tech_activities.findFirst({
            // the soft-delete marker stays at the top level of the where (the extension looks there)
            where: { id: key, ...(withTrashed ? WITH_TRASHED : {}), ...(await this.areas.scopedWhere(user, {})) },
            include: INCLUDE,
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  /** `TechActivityResource` for a page of rows (photos_count counted in one query). */
  async present(rows: ActivityRow[]): Promise<Json[]> {
    const photos = new Map<string, number>();
    if (rows.length > 0) {
      const counted = await this.prisma.db.attachments.groupBy({
        by: ['attachable_id'],
        where: { attachable_type: TECH_ACTIVITY_MORPH, kind: 'photo', attachable_id: { in: rows.map((r) => r.id) } },
        _count: { _all: true },
      });
      counted.forEach((c) => photos.set(String(c.attachable_id), c._count._all));
    }
    return rows.map((r) => ({
      id: num(r.id),
      number: r.number,
      date: ymd(r.date),
      area: r.areas ? { id: num(r.areas.id), code: r.areas.code, name: r.areas.name } : null,
      plant_area: r.plant_areas ? { id: num(r.plant_areas.id), name: r.plant_areas.name } : null,
      plant_note: r.plant_note,
      issue: r.issue,
      notif: r.notif === null ? null : Number(r.notif),
      action: r.action,
      result: r.result,
      activity_category: r.activity_categories ? { id: num(r.activity_categories.id), name: r.activity_categories.name } : null,
      maintenance_class: r.maintenance_class,
      priority: r.priority,
      duration_hours: Number(r.duration_hours),
      manpower: Number(r.manpower),
      work_hours: workHours(r.duration_hours, r.manpower),
      status: r.status,
      notes: r.notes,
      equipment: r.tech_activity_equipment.map((p) => ({
        id: num(p.equipment.id),
        tag: p.equipment.tag,
        component_name: p.equipment.component_name,
        plant_area_id: num(p.equipment.plant_area_id),
      })),
      crew: r.tech_activity_crew.map((p) => ({ id: num(p.workers.id), uid: p.workers.uid, name: p.workers.name })),
      photos_count: photos.get(String(r.id)) ?? 0,
      created_at: iso(r.created_at),
      updated_at: iso(r.updated_at),
      deleted_at: iso(r.deleted_at),
    }));
  }

  /**
   * Filters shared by the list and the stats: validated first (422 on a bad value), then spatie's allow-list (400 on an unknown
   * name), then one Prisma `where` (area scope AND filters: a filter can never widen the scope).
   */
  async filtered(user: AreaUser, rawQuery: Record<string, unknown>, options: { sorts: boolean }): Promise<ListContext> {
    const query = normalizeQuery(rawQuery) as Record<string, unknown>;
    await validate(query, FILTER_SPEC, FILTER_MESSAGES);
    const parsed = parseListQuery(options.sorts ? query : { ...query, sort: undefined }, {
      allowedFilters: FILTERS,
      allowedSorts: SORTS,
    });
    const f = parsed.filters;
    const first = (name: string): string | undefined => f[name]?.[0];
    const and: Prisma.tech_activitiesWhereInput[] = [await this.areas.visibleTo(user)];

    const some = (name: string): string[] | undefined => (f[name] && f[name].length > 0 ? f[name] : undefined);
    if (some('area_id')) and.push({ area_id: { in: bigIds(f.area_id) } });
    if (first('date_from')) and.push({ date: { gte: parseYmd(first('date_from')) ?? undefined } });
    if (first('date_to')) and.push({ date: { lte: parseYmd(first('date_to')) ?? undefined } });
    if (first('period')) {
      const [y, m] = first('period')!.split('-').map(Number);
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      and.push({ date: { gte: parseYmd(`${first('period')}-01`) ?? undefined, lte: parseYmd(last) ?? undefined } });
    }
    if (some('equipment_id')) and.push({ tech_activity_equipment: { some: { equipment_id: { in: bigIds(f.equipment_id) } } } });
    if (some('worker_id')) and.push({ tech_activity_crew: { some: { worker_id: { in: bigIds(f.worker_id) } } } });
    if (some('plant_area_id')) and.push({ plant_area_id: { in: bigIds(f.plant_area_id) } });
    // plant_area_id / activity_category_id are NOT NULL columns: "missing" can only ever match nothing (Laravel whereNull gives 0 rows too)
    if (truthy(f.plant_missing) || truthy(f.category_missing)) and.push({ id: { in: [] } });
    if (some('activity_category_id')) and.push({ activity_category_id: { in: bigIds(f.activity_category_id) } });
    if (some('maintenance_class')) and.push({ maintenance_class: { in: f.maintenance_class } });
    if (some('priority')) and.push({ priority: { in: f.priority } });
    if (some('status')) {
      const single = f.status.length === 1 ? f.status[0] : null;
      and.push(
        single === NOT_CANCELLED
          ? { status: { not: STATUS_CANCELLED } }
          : single === NOT_DONE
            ? { status: { notIn: [STATUS_DONE, STATUS_CANCELLED] } }
            : { status: { in: f.status } },
      );
    }
    const term = searchTerm(f.search);
    if (term !== '') and.push(await this.searchWhere(term));

    const mode = user.role === ROLE_OWNER ? first('trashed') : undefined; // deleted records: Super Admin only
    const trashed = mode === 'with' ? WITH_TRASHED : mode === 'only' ? ONLY_TRASHED : {};
    return { parsed, where: { ...trashed, AND: and } };
  }

  /** ILIKE on number, issue, action, result and tag; the notif column is matched as text (digits only can match). */
  private async searchWhere(term: string): Promise<Prisma.tech_activitiesWhereInput> {
    const literal = term.replace(/[\\%_]/g, (c) => `\\${c}`);
    const or: Prisma.tech_activitiesWhereInput[] = [
      { number: { contains: literal, mode: 'insensitive' } },
      { issue: { contains: literal, mode: 'insensitive' } },
      { action: { contains: literal, mode: 'insensitive' } },
      { result: { contains: literal, mode: 'insensitive' } },
      { tech_activity_equipment: { some: { equipment: { tag: { contains: literal, mode: 'insensitive' } } } } },
    ];
    if (/^\d+$/.test(term)) {
      // @area-scope-exempt: only ids are read; the caller ANDs the result with the area scope
      const ids = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM tech_activities
        WHERE notif IS NOT NULL AND CAST(notif AS TEXT) LIKE ${`%${term}%`} ORDER BY id DESC LIMIT ${NOTIF_SEARCH_CAP}`;
      if (ids.length > 0) or.push({ id: { in: ids.map((r) => r.id) } });
    }
    return { OR: or };
  }

  /** Default `-date,-number`; `notif` sorts put an empty notif last in both directions (PostgreSQL NULLS LAST). */
  private orderBy(parsed: ParsedListQuery): Prisma.tech_activitiesOrderByWithRelationInput[] {
    const sorts =
      parsed.sorts.length > 0
        ? parsed.sorts
        : [
            { field: 'date', direction: 'desc' as const },
            { field: 'number', direction: 'desc' as const },
          ];
    return [
      ...sorts.map((s) => (s.field === 'notif' ? { notif: { sort: s.direction, nulls: 'last' as const } } : { [s.field]: s.direction })),
      { id: 'asc' },
    ];
  }

  async list(user: AreaUser, query: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const { parsed, where } = await this.filtered(user, query, { sorts: true });
    // @area-scope-exempt: `where` comes from filtered(), which ANDs the area scope into every list
    const total = await this.prisma.db.tech_activities.count({ where });
    const rows = await this.prisma.db.tech_activities.findMany({
      where,
      orderBy: this.orderBy(parsed),
      skip: (parsed.page - 1) * parsed.perPage,
      take: parsed.perPage,
      include: INCLUDE,
    });
    return paginate({
      items: await this.present(rows),
      total,
      page: parsed.page,
      perPage: parsed.perPage,
      path,
      query: normalizeQuery(query) as Row,
    });
  }

  async show(user: AreaUser, id: number): Promise<Json> {
    return (await this.present([await this.findRecord(user, id, true)]))[0];
  }

  // ---------- stats ----------

  /** Last day the stats cover: date_to, else the end of filter[period], else today (Asia/Jakarta). */
  private periodEnd(filters: Record<string, unknown>): string {
    if (typeof filters.date_to === 'string' && filters.date_to !== '') return filters.date_to;
    if (typeof filters.period === 'string' && filters.period !== '') {
      const [y, m] = filters.period.split('-').map(Number);
      return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    }
    return this.clock.today();
  }

  /** Summary numbers of the filtered rows plus the year-to-date technical man-hours (same filters, 1-Jan .. end of period). */
  async stats(user: AreaUser, rawQuery: Record<string, unknown>): Promise<Summary> {
    const query = normalizeQuery(rawQuery) as Record<string, unknown>;
    const period = await this.filtered(user, query, { sorts: false });
    const filters = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Record<string, unknown>;
    const end = this.periodEnd(filters);
    const ytdFilters: Record<string, unknown> = Object.fromEntries(
      Object.entries(filters).filter(([k]) => !['period', 'date_from', 'date_to'].includes(k)),
    );
    ytdFilters.date_from = `${end.slice(0, 4)}-01-01`;
    ytdFilters.date_to = end;
    const ytd = await this.filtered(user, { filter: ytdFilters }, { sorts: false });

    // @area-scope-exempt: both wheres come from filtered(), which ANDs the area scope into them
    const activities = await this.prisma.db.tech_activities.findMany({
      where: period.where,
      select: {
        status: true,
        maintenance_class: true,
        priority: true,
        duration_hours: true,
        manpower: true,
        plant_area_id: true,
        activity_category_id: true,
        plant_areas: { select: { name: true, sort_order: true } },
        activity_categories: { select: { name: true } },
      },
    });
    const rows: StatsRow[] = activities.map((a) => ({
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
    }));
    // @area-scope-exempt: ytd.where comes from filtered(), which ANDs the area scope into it
    const grouped = await this.prisma.db.tech_activities.groupBy({
      by: ['duration_hours', 'manpower'],
      where: { AND: [ytd.where, { status: { not: STATUS_CANCELLED } }] },
      _count: { _all: true },
    });
    const ytdManHours = grouped.reduce((sum, g) => sum + g._count._all * Number(g.duration_hours) * Number(g.manpower), 0);
    return summarize(rows, ytdManHours);
  }

  // ---------- writing ----------

  async create(user: AreaUser, body: unknown): Promise<Json> {
    const input = await this.requests.validated(body, null, user);
    const id = await this.save(null, input);
    return (await this.present([await this.findRecord(user, Number(id))]))[0];
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<Json> {
    // Laravel: the FormRequest answers first (422, it finds the record without any scope), then the scoped query (404)
    const key = toBigIntId(id);
    // @area-scope-exempt: the FormRequest's own find (Laravel `TechActivity::find`); the scoped findRecord() below decides 404
    const existing = key === null ? null : await this.prisma.db.tech_activities.findFirst({ where: { id: key } });
    const input = await this.requests.validated(body, existing, user);
    await this.findRecord(user, id);
    await this.save(id, input);
    return (await this.present([await this.findRecord(user, id)]))[0];
  }

  /** Soft delete; a deleted record cannot be deleted again (404). */
  async destroy(user: AreaUser, id: number): Promise<void> {
    await this.findRecord(user, id);
    await this.prisma.db.$transaction((tx) => tx.tech_activities.trash(id));
    await this.analytics.invalidate();
  }

  async restore(user: AreaUser, id: number): Promise<Json> {
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at !== null) {
      await this.prisma.db.$transaction((tx) => tx.tech_activities.restore(id));
      await this.analytics.invalidate();
    }
    return (await this.present([await this.findRecord(user, id)]))[0];
  }

  /** Permanent delete of an already soft-deleted activity (its number is never reused). Body `{reason}`; 409 when not deleted yet. */
  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);
    try {
      await this.prisma.db.$transaction((tx) => tx.tech_activities.forceDelete(id, input.reason as string));
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflict('This record is still referenced. Keep it in Deleted data to preserve history.');
      throw error;
    }
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'tech_activities', id, reason: input.reason }));
    await this.analytics.invalidate();
    // attachments have no database FK: rows AND files go only after the parent delete succeeded
    await this.attachments.purgeFor(TECH_ACTIVITY_MORPH, id);
  }

  /**
   * `TechActivityService::save`: create (number from the year of `date`) or update, inside one transaction. Tags and crew keep
   * the order they were picked in and their changes are written to the change history as the fields `equipment` and `crew`.
   * Returns the id; the analytics revision is bumped after the commit.
   */
  private async save(existingId: number | null, input: ActivityInput): Promise<bigint> {
    const equipmentIds = [...new Set(input.equipment_ids.map(Number))];
    const workerIds = [...new Set(input.worker_ids.map(Number))];
    const data = this.columns(input);
    data.notif = input.notif === undefined || input.notif === null ? null : BigInt(input.notif); // omitted or null clears it

    const id = await this.prisma.db.$transaction(async (tx) => {
      if (!data.plant_area_id) data.plant_area_id = await this.defaultPlantArea(tx, equipmentIds);
      const before = existingId === null ? { equipment: [], crew: [] } : await this.labels(tx, BigInt(existingId));
      let activityId: bigint;

      if (existingId === null) {
        const year = Number(input.date.slice(0, 4));
        const number = await this.numbers.next('ACT', year, tx as unknown as Prisma.TransactionClient);
        activityId = (await tx.tech_activities.store({ ...data, number })).id as bigint;
      } else {
        activityId = BigInt(existingId);
        // @area-scope-exempt: row lock of an activity the caller already resolved through the area scope
        await tx.$queryRaw`SELECT id FROM tech_activities WHERE id = ${activityId} AND deleted_at IS NULL FOR UPDATE`;
        const current = await tx.tech_activities.findFirst({ where: { id: activityId } });
        if (!current) throw this.notFound(existingId);
        if (current.inspection_id !== null && (current.area_id !== data.area_id || ymd(current.date) !== input.date)) {
          // withTrashed: the link of a deleted inspection survives so a restore brings it back
          // @area-scope-exempt: existence check of this activity's own linked inspection (an id the activity already holds)
          const stillEligible = await tx.inspections.count({
            where: {
              id: current.inspection_id,
              ...WITH_TRASHED,
              area_id: data.area_id as bigint,
              date: { gte: addDays(input.date, -7), lte: addDays(input.date, 7) },
            },
          });
          if (stillEligible === 0) data.inspection_id = null;
        }
        if (!(await tx.tech_activities.modify(activityId, data))) throw this.notFound(existingId);
      }

      await this.syncPivot(tx, 'equipment', activityId, equipmentIds);
      await this.syncPivot(tx, 'crew', activityId, workerIds);
      await this.logPivotChanges(tx, activityId, before, existingId === null);
      return activityId;
    });
    await this.analytics.invalidate();
    return id;
  }

  /** Validated body -> column values (only the keys that were sent, like Eloquent `fillable` + `only()`). */
  private columns(input: ActivityInput): Row {
    const has = (k: keyof ActivityInput) => Object.prototype.hasOwnProperty.call(input, k);
    const data: Row = { date: parseYmd(input.date), area_id: BigInt(input.area_id) };
    if (has('plant_area_id'))
      data.plant_area_id = input.plant_area_id === null || input.plant_area_id === undefined ? null : BigInt(input.plant_area_id);
    for (const k of ['plant_note', 'issue', 'action', 'result', 'maintenance_class', 'priority', 'status', 'notes'] as const) {
      if (has(k)) data[k] = input[k];
    }
    data.activity_category_id = BigInt(input.activity_category_id);
    data.duration_hours = Number(input.duration_hours);
    data.manpower = Number(input.manpower);
    return data;
  }

  /** BR-19: the plant area of the first picked tag. */
  private async defaultPlantArea(tx: Pick<PrismaService['db'], 'equipment'>, equipmentIds: number[]): Promise<bigint | null> {
    const key = equipmentIds.length === 0 ? null : toBigIntId(equipmentIds[0]);
    if (key === null) return null;
    // @area-scope-exempt: plant area of a tag the request validation already tied to the (access-checked) area of the activity
    const row = await tx.equipment.findFirst({ where: { id: key, ...WITH_TRASHED }, select: { plant_area_id: true } });
    return row?.plant_area_id ?? null;
  }

  /** Pivot sync with positions (Eloquent `sync` with `position` as pivot data): detach, attach, update changed positions. */
  private async syncPivot(tx: Tx, kind: 'equipment' | 'crew', activityId: bigint, ids: number[]): Promise<void> {
    const wanted = new Map(ids.map((id, position) => [BigInt(id), position]));
    if (kind === 'equipment') {
      const current = await tx.tech_activity_equipment.findMany({ where: { tech_activity_id: activityId } });
      const have = new Map(current.map((c) => [c.equipment_id, c.position]));
      const remove = current.filter((c) => !wanted.has(c.equipment_id)).map((c) => c.equipment_id);
      if (remove.length > 0)
        await tx.tech_activity_equipment.deleteMany({ where: { tech_activity_id: activityId, equipment_id: { in: remove } } });
      const add = [...wanted].filter(([id]) => !have.has(id));
      if (add.length > 0)
        await tx.tech_activity_equipment.createMany({
          data: add.map(([id, position]) => ({ tech_activity_id: activityId, equipment_id: id, position })),
        });
      for (const [id, position] of wanted) {
        if (have.has(id) && have.get(id) !== position) {
          await tx.tech_activity_equipment.update({
            where: { tech_activity_id_equipment_id: { tech_activity_id: activityId, equipment_id: id } },
            data: { position },
          });
        }
      }
      return;
    }
    const current = await tx.tech_activity_crew.findMany({ where: { tech_activity_id: activityId } });
    const have = new Map(current.map((c) => [c.worker_id, c.position]));
    const remove = current.filter((c) => !wanted.has(c.worker_id)).map((c) => c.worker_id);
    if (remove.length > 0) await tx.tech_activity_crew.deleteMany({ where: { tech_activity_id: activityId, worker_id: { in: remove } } });
    const add = [...wanted].filter(([id]) => !have.has(id));
    if (add.length > 0)
      await tx.tech_activity_crew.createMany({
        data: add.map(([id, position]) => ({ tech_activity_id: activityId, worker_id: id, position })),
      });
    for (const [id, position] of wanted) {
      if (have.has(id) && have.get(id) !== position) {
        await tx.tech_activity_crew.update({
          where: { tech_activity_id_worker_id: { tech_activity_id: activityId, worker_id: id } },
          data: { position },
        });
      }
    }
  }

  /** Tag and crew names in pick order (the history stores names, not ids). */
  private async labels(tx: Tx, activityId: bigint): Promise<{ equipment: string[]; crew: string[] }> {
    const [equipment, crew] = await Promise.all([
      tx.tech_activity_equipment.findMany({
        where: { tech_activity_id: activityId },
        orderBy: [{ position: 'asc' }, { equipment_id: 'asc' }],
        select: { equipment: { select: { tag: true } } },
      }),
      tx.tech_activity_crew.findMany({
        where: { tech_activity_id: activityId },
        orderBy: [{ position: 'asc' }, { worker_id: 'asc' }],
        select: { workers: { select: { name: true } } },
      }),
    ]);
    return { equipment: equipment.map((e) => e.equipment.tag), crew: crew.map((c) => c.workers.name) };
  }

  /** Created: tags + crew join the "created" entry. Updated: one extra "updated" entry when they changed. */
  private async logPivotChanges(
    tx: Tx,
    activityId: bigint,
    before: { equipment: string[]; crew: string[] },
    created: boolean,
  ): Promise<void> {
    const after = await this.labels(tx, activityId);
    if (created) {
      const entry = await tx.activity_log.findFirst({
        where: { subject_type: TECH_ACTIVITY_MORPH, subject_id: activityId, event: 'created' },
        orderBy: { id: 'desc' },
      });
      if (entry) {
        const changes = (
          entry.attribute_changes !== null && typeof entry.attribute_changes === 'object' ? entry.attribute_changes : {}
        ) as Row;
        const attributes = (changes.attributes !== null && typeof changes.attributes === 'object' ? changes.attributes : {}) as Row;
        await tx.activity_log.update({
          where: { id: entry.id },
          data: { attribute_changes: { ...changes, attributes: { ...attributes, ...after } } as Prisma.InputJsonValue },
        });
      }
      return;
    }
    const now: Row = {};
    const old: Row = {};
    for (const field of ['equipment', 'crew'] as const) {
      if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) {
        now[field] = after[field];
        old[field] = before[field];
      }
    }
    if (Object.keys(now).length > 0) {
      const userId = RequestContext.userId();
      const stamp = this.clock.nowSeconds();
      await tx.activity_log.create({
        data: {
          log_name: 'default',
          description: 'updated',
          subject_type: TECH_ACTIVITY_MORPH,
          subject_id: activityId,
          event: 'updated',
          causer_type: userId === null ? null : 'App\\Models\\User',
          causer_id: userId === null ? null : BigInt(userId),
          attribute_changes: { attributes: now, old } as Prisma.InputJsonValue,
          properties: [],
          created_at: stamp,
          updated_at: stamp,
        },
      });
    }
  }

  // ---------- inspection link (WorkInspectionService::activityOptions / setActivityLink) ----------

  /** Submitted / acknowledged inspections of the activity's area within seven days of its date, visible to the user. */
  private async linkableWhere(user: AreaUser, activity: { area_id: bigint; date: Date }): Promise<Prisma.inspectionsWhereInput> {
    const day = ymd(activity.date)!;
    return await this.areas.scopedWhere(user, {
      area_id: activity.area_id,
      status: { in: ['Submitted', 'Acknowledged'] },
      date: { gte: addDays(day, -7), lte: addDays(day, 7) },
    });
  }

  private inspectionJson(row: { id: bigint; number: string | null; date: Date; location: string | null; status: string }): Json {
    return { id: num(row.id), number: row.number, date: ymd(row.date), location: row.location, status: row.status };
  }

  async activityOptions(user: AreaUser, id: number): Promise<Json> {
    const activity = await this.findRecord(user, id);
    const select = { id: true, number: true, date: true, location: true, status: true } as const;
    const linked =
      activity.inspection_id === null
        ? null
        : await this.prisma.db.inspections.findFirst({
            where: await this.areas.scopedWhere(user, { id: activity.inspection_id, area_id: activity.area_id }),
            select,
          });
    const choices = await this.prisma.db.inspections.findMany({
      where: await this.linkableWhere(user, activity),
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      take: 100,
      select,
    });
    return { linked: linked ? this.inspectionJson(linked) : null, choices: choices.map((c) => this.inspectionJson(c)) };
  }

  async setActivityLink(user: AreaUser, id: number, body: unknown): Promise<void> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    await validate(input, { inspection_id: [presentRule(), 'nullable', 'integer', 'min:1'] });
    const wanted = input.inspection_id === null ? null : toBigIntId(input.inspection_id);
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      // @area-scope-exempt: row lock of the activity; the scoped lookup right after decides visibility
      if (key !== null) await tx.$queryRaw`SELECT id FROM tech_activities WHERE id = ${key} AND deleted_at IS NULL FOR UPDATE`;
      const activity = key === null ? null : await tx.tech_activities.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!activity) throw this.notFound(id);
      if (input.inspection_id !== null) {
        const inspectionId = wanted;
        const found =
          inspectionId === null
            ? null
            : await tx.inspections.findFirst({
                where: { AND: [{ id: inspectionId }, await this.linkableWhere(user, activity)] },
                select: { id: true },
              });
        if (!found) throw validationFail('inspection_id', LINK_MESSAGE);
        // @area-scope-exempt: lock of the inspection found through the scoped query just above
        await tx.$queryRaw`SELECT id FROM inspections WHERE id = ${inspectionId} FOR UPDATE`;
      }
      await tx.tech_activities.modify(activity.id, { inspection_id: wanted });
    });
    await this.analytics.invalidate();
  }
}

const validationFail = (field: string, message: string): HttpException => validationException({ [field]: [message] });

const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown; meta?: unknown };
  return (
    e.code === 'P2003' ||
    (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message)) ||
    JSON.stringify(e.meta ?? {}).includes('23503')
  );
};
