import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ROLE_OWNER } from '../auth/permissions';
import { RequestContext } from '../common/context/request-context';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { inList, parseYmd, regex, validate, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, num as nullableNum, ymd } from '../master/master.casts';
import { conflict } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED, trashedWhere } from '../prisma/extensions/model-extension';
import { normalizeQuery } from '../training/normalize-query';
import { rates, type ObservationRates } from './ppe-observation-rates';
import { PpeObservationRequests, type ObservationInput } from './ppe-observation.request';
import { escapeLike } from './ppe-stock.logic';
import { HARD_DELETE_NOT_ALLOWED, PPE_OBSERVATION_MORPH, STILL_REFERENCED } from './ppe.constants';
import { dateYm, keyedArray } from './ppe.rules';

type Row = Record<string, unknown>;
const num = (value: unknown): number => Number(value);
export type Json = Record<string, unknown>;

const INCLUDE = {
  areas: { select: { id: true, name: true } },
  workers: { select: { id: true, name: true, uid: true } },
  ppe_observation_items: { orderBy: { id: 'asc' } },
} satisfies Prisma.ppe_observationsInclude;
type ObservationRow = Prisma.ppe_observationsGetPayload<{ include: typeof INCLUDE }>;

const MODES = ['only', 'with'] as const;
const RESULTS = ['compliant', 'non_compliant', 'unsafe'] as const;

/** `PpeObservationRequest::filters` */
export interface ObservationFilters {
  area_id?: string | null;
  worker_id?: string | null;
  period?: string | null;
  result?: string | null;
  search?: string | null;
  trashed?: string | null;
}

const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown; meta?: unknown };
  return (
    e.code === 'P2003' ||
    (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message)) ||
    JSON.stringify(e.meta ?? {}).includes('23503')
  );
};

/** `PpeObservationService::itemLabels` */
export const itemLabels = (items: [string, boolean][]): string[] =>
  items.map(([name, worn]) => (worn ? name : `${name} (not worn correctly)`));

/** First and last day of a `YYYY-MM` period as Date (UTC midnight). */
function monthBounds(period: string): { start: Date; end: Date } {
  const [y, m] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 0)) };
}

/**
 * PPE compliance observations (Laravel `PpeObservationController` + `PpeObservationService`). Area scoped on every list, stat,
 * detail and write path; a record outside the user's areas is a 404, a write for an area the user has not is a 403. Only the
 * owner can look at deleted observations (`filter[trashed]`, detail); a viewer's detail of a deleted one is a 404.
 */
@Injectable()
export class PpeObservationsService {
  private readonly logger = new Logger('PpeObservations');

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly requests: PpeObservationRequests,
    private readonly attachments: AttachmentsService,
    private readonly clock: ClockService,
  ) {}

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [${PPE_OBSERVATION_MORPH}] ${String(id)}`);
  }

  // ---------- filters ----------

  /** `PpeObservationRequest::filters`: 422 on a bad filter; unknown keys are dropped. */
  async filters(raw: Record<string, unknown>): Promise<{ filters: ObservationFilters; page: number; perPage: number; query: Row }> {
    const query = normalizeQuery(raw) as Row;
    const spec: Spec = {
      filter: ['sometimes', keyedArray],
      'filter.area_id': ['nullable', 'integer', 'min:1'],
      'filter.worker_id': ['nullable', 'integer', 'min:1'],
      'filter.period': ['nullable', dateYm(), regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/)],
      'filter.result': ['nullable', inList(RESULTS)],
      'filter.search': ['nullable', 'string', 'max:255'],
      'filter.trashed': ['nullable', inList(MODES)],
      page: ['sometimes', 'integer', 'min:1'],
      per_page: ['sometimes', 'integer', 'between:1,100'],
    };
    await validate(query, spec);
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    const pick = (key: keyof ObservationFilters): string | null | undefined => filter[key] as string | null | undefined;
    return {
      filters: {
        area_id: pick('area_id'),
        worker_id: pick('worker_id'),
        period: pick('period'),
        result: pick('result'),
        search: pick('search'),
        trashed: pick('trashed'),
      },
      page: query.page === undefined ? 1 : Number(query.page),
      perPage: query.per_page === undefined ? 20 : Number(query.per_page),
      query,
    };
  }

  /**
   * `PpeObservationService::query`: the area scope AND the filters (a filter can never widen the scope). `trashed` only counts
   * for the owner (`TrashedView`); a viewer's request for deleted records is ignored.
   */
  async where(user: AreaUser, filters: ObservationFilters, trashed?: string | null): Promise<Prisma.ppe_observationsWhereInput> {
    const mode = user.role === ROLE_OWNER ? (trashed === undefined ? filters.trashed : trashed) : null;
    const and: Prisma.ppe_observationsWhereInput[] = [await this.areas.visibleTo(user)];
    const area = filters.area_id == null ? undefined : toBigIntId(filters.area_id);
    if (area === null) and.push({ id: { in: [] } });
    else if (area !== undefined) and.push({ area_id: area });
    const worker = filters.worker_id == null ? undefined : toBigIntId(filters.worker_id);
    if (worker === null) and.push({ id: { in: [] } });
    else if (worker !== undefined) and.push({ worker_id: worker });
    if (filters.period) {
      const { start, end } = monthBounds(filters.period);
      and.push({ date: { gte: start, lte: end } });
    }
    if (filters.result === 'compliant') and.push({ is_compliant: true });
    else if (filters.result === 'non_compliant') and.push({ is_compliant: false });
    else if (filters.result === 'unsafe') and.push({ is_unsafe_action: true });
    if (filters.search) {
      const like = { contains: escapeLike(filters.search), mode: 'insensitive' as const };
      and.push({ OR: [{ job: like }, { location: like }, { workers: { OR: [{ name: like }, { uid: like }] } }] });
    }
    return { ...trashedWhere(mode), AND: and };
  }

  // ---------- reading ----------

  async findRecord(user: AreaUser, id: number | bigint, withTrashed: boolean): Promise<ObservationRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.ppe_observations.findFirst({
            where: { ...(withTrashed ? WITH_TRASHED : {}), AND: [{ id: key }, await this.areas.visibleTo(user)] },
            include: INCLUDE,
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  /** `PpeObservationResource` for a page of rows (observer names and attachment counts in one query each). */
  async present(rows: ObservationRow[]): Promise<Json[]> {
    const counts = new Map<string, number>();
    const names = new Map<number, string>();
    if (rows.length > 0) {
      const counted = await this.prisma.db.attachments.groupBy({
        by: ['attachable_id'],
        where: { attachable_type: PPE_OBSERVATION_MORPH, attachable_id: { in: rows.map((r) => r.id) } },
        _count: { _all: true },
      });
      counted.forEach((c) => counts.set(String(c.attachable_id), c._count._all));
      const observers = [...new Set(rows.map((r) => (r.observer_id === null ? null : Number(r.observer_id))))].filter(
        (v): v is number => v !== null && v <= 2_147_483_647,
      );
      // Blameable observer()->withTrashed(): the raw client, so a deactivated user keeps their name
      const users =
        observers.length === 0
          ? []
          : await this.prisma.auth_user.findMany({ where: { id: { in: observers } }, select: { id: true, name: true } });
      users.forEach((u) => names.set(u.id, u.name));
    }
    return rows.map((r) => ({
      id: num(r.id),
      date: ymd(r.date),
      area_id: num(r.area_id),
      area: r.areas.name,
      worker_id: num(r.worker_id),
      worker: { id: num(r.worker_id), name: r.workers.name, uid: r.workers.uid },
      job: r.job,
      location: r.location,
      plant_area_id: nullableNum(r.plant_area_id),
      note: r.note,
      is_compliant: r.is_compliant,
      is_unsafe_action: r.is_unsafe_action,
      unsafe_description: r.unsafe_description,
      observer: r.observer_id === null ? null : (names.get(Number(r.observer_id)) ?? null),
      items: r.ppe_observation_items.map((i) => ({ ppe_name: i.ppe_name, worn: i.worn })),
      attachments_count: counts.get(String(r.id)) ?? 0,
      deleted_at: iso(r.deleted_at),
      deletion_reason: r.deletion_reason,
    }));
  }

  async list(user: AreaUser, rawQuery: Row, path: string): Promise<Paginated<Json>> {
    const { filters, page, perPage, query } = await this.filters(rawQuery);
    const where = await this.where(user, filters);
    // @area-scope-exempt: `where` comes from this.where(), which ANDs the area scope into every list
    const total = await this.prisma.db.ppe_observations.count({ where });
    const rows = await this.prisma.db.ppe_observations.findMany({
      where,
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
      include: INCLUDE,
    });
    return paginate({ items: await this.present(rows), total, page, perPage, path, query });
  }

  /** The owner can open a deleted observation (trashed view); a viewer gets 404. */
  async show(user: AreaUser, id: number): Promise<Json> {
    return (await this.present([await this.findRecord(user, id, user.role === ROLE_OWNER)]))[0];
  }

  // ---------- statistics ----------

  /** The area scope (+ optional single area) of an aggregate over observations as SQL (`o` = ppe_observations). */
  private async scopeSql(user: AreaUser, areaId?: bigint | null): Promise<Prisma.Sql> {
    const scope = await this.areas.visibleTo(user);
    const clauses: Prisma.Sql[] = [Prisma.sql`o.deleted_at IS NULL`];
    if ('area_id' in scope)
      clauses.push(scope.area_id.in.length > 0 ? Prisma.sql`o.area_id IN (${Prisma.join(scope.area_id.in)})` : Prisma.sql`FALSE`);
    if (areaId === null) clauses.push(Prisma.sql`FALSE`);
    else if (areaId !== undefined) clauses.push(Prisma.sql`o.area_id = ${areaId}`);
    return Prisma.join(clauses, ' AND ');
  }

  /**
   * `PpeObservationService::stats`: the chart uses the full month / area, so only `area_id` and `period` count (a table drill-down
   * must not change its denominator). Per worker and in total: observations, compliant, unsafe and the rates (BR-07).
   */
  async stats(user: AreaUser, rawQuery: Row): Promise<Json> {
    const { filters } = await this.filters(rawQuery);
    const area = filters.area_id == null ? undefined : toBigIntId(filters.area_id);
    const scope = await this.scopeSql(user, area);
    const period = filters.period ? monthBounds(filters.period) : null;
    const when = period ? Prisma.sql`AND o.date >= ${period.start} AND o.date <= ${period.end}` : Prisma.empty;

    // @area-scope-exempt: the SQL is scoped by scopeSql() (AreaAccessService.visibleTo)
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`SELECT w.id, w.name, w.uid, COUNT(*) AS total,
      COUNT(*) FILTER (WHERE o.is_compliant) AS compliant, COUNT(*) FILTER (WHERE o.is_unsafe_action) AS unsafe
      FROM ppe_observations o JOIN workers w ON w.id = o.worker_id WHERE ${scope} ${when}
      GROUP BY w.id ORDER BY w.name, w.id`);
    const workers = rows.map((r) => ({
      id: num(r.id),
      name: r.name as string,
      uid: r.uid as string,
      ...rates(num(r.total), num(r.compliant), num(r.unsafe)),
    }));
    const sum = (key: 'total' | 'compliant' | 'unsafe') => workers.reduce((total, w) => total + w[key], 0);
    return { ...rates(sum('total'), sum('compliant'), sum('unsafe')), workers };
  }

  /**
   * Dashboard (M9): totals and rates per month for an inclusive range of `YYYY-MM` periods, one grouped query; months without
   * observations are absent. Same rows and same `rates()` as `stats()`, so a dashboard month equals the Compliance page.
   */
  async monthlyTrend(
    user: AreaUser,
    areaId: number | null,
    fromPeriod: string,
    toPeriod: string,
  ): Promise<Record<string, ObservationRates>> {
    const scope = await this.scopeSql(user, areaId === null ? undefined : toBigIntId(areaId));
    const from = monthBounds(fromPeriod).start;
    const to = monthBounds(toPeriod).end;

    // @area-scope-exempt: the SQL is scoped by scopeSql() (AreaAccessService.visibleTo)
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`SELECT to_char(o.date, 'YYYY-MM') AS period, COUNT(*) AS total,
      COUNT(*) FILTER (WHERE o.is_compliant) AS compliant, COUNT(*) FILTER (WHERE o.is_unsafe_action) AS unsafe
      FROM ppe_observations o WHERE ${scope} AND o.date >= ${from} AND o.date <= ${to} GROUP BY period ORDER BY period`);
    return Object.fromEntries(rows.map((r) => [r.period as string, rates(num(r.total), num(r.compliant), num(r.unsafe))]));
  }

  /** Dashboard (M9): totals and rates for each inclusive `Y-m-d` range, exactly per day, from one grouped query over the outer span. */
  async rangeRates(
    user: AreaUser,
    areaId: number | null,
    ranges: Record<string, [string, string]>,
  ): Promise<Record<string, ObservationRates>> {
    const entries = Object.entries(ranges);
    if (entries.length === 0) return {};
    const scope = await this.scopeSql(user, areaId === null ? undefined : toBigIntId(areaId));
    const low = entries.map(([, r]) => r[0]).sort()[0];
    const high = entries
      .map(([, r]) => r[1])
      .sort()
      .at(-1) as string;

    // @area-scope-exempt: the SQL is scoped by scopeSql() (AreaAccessService.visibleTo)
    const days = await this.prisma.$queryRaw<Row[]>(Prisma.sql`SELECT o.date::text AS day, COUNT(*) AS total,
      COUNT(*) FILTER (WHERE o.is_compliant) AS compliant, COUNT(*) FILTER (WHERE o.is_unsafe_action) AS unsafe
      FROM ppe_observations o WHERE ${scope} AND o.date >= ${low}::date AND o.date <= ${high}::date GROUP BY day`);
    return Object.fromEntries(
      entries.map(([key, [start, end]]) => {
        const inside = days.filter((d) => (d.day as string) >= start && (d.day as string) <= end);
        const sum = (field: string) => inside.reduce((total, d) => total + num(d[field]), 0);
        return [key, rates(sum('total'), sum('compliant'), sum('unsafe'))];
      }),
    );
  }

  // ---------- writing ----------

  async create(user: AreaUser, body: unknown): Promise<Json> {
    const input = await this.requests.validated(body);
    const id = await this.save(user, input, null);
    return (await this.present([await this.findRecord(user, id, false)]))[0];
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = await this.requests.validated(body); // the FormRequest answers first (422), then the scoped lookup (404)
    const savedId = await this.save(user, input, id);
    return (await this.present([await this.findRecord(user, savedId, false)]))[0];
  }

  /**
   * `PpeObservationService::save`: ONE transaction. The record (update) and the worker row are locked, the worker must be an
   * active member of the area on the observation date (a historical worker may stay on an unchanged record), `is_compliant` is
   * derived from `not_worn`, the item rows are replaced when they changed and that change is written to the change history.
   */
  private async save(user: AreaUser, input: ObservationInput, existingId: number | null): Promise<bigint> {
    return this.prisma.db.$transaction(
      async (tx) => {
        let record: Row | null = null;
        if (existingId !== null) {
          const key = toBigIntId(existingId);
          if (key === null) throw this.notFound(existingId);
          // @area-scope-exempt: row lock only; the row is re-read through the area scope right after
          await tx.$queryRaw`SELECT id FROM ppe_observations WHERE id = ${key} FOR UPDATE`;
          record = await tx.ppe_observations.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
          if (!record) throw this.notFound(existingId);
        }
        const areaId = toBigIntId(input.area_id);
        await this.areas.authorize(user, areaId); // 403 for an area the user does not have
        if (areaId === null) throw new Error('unreachable'); // authorize() refused a null / malformed area id
        if (record && record.area_id !== areaId) throw validationException({ area_id: ['The original observation area is fixed.'] });
        if (!record && (await tx.areas.count({ where: { id: areaId, is_active: true } })) === 0) {
          throw validationException({ area_id: ['Choose an active area.'] });
        }

        const workerId = toBigIntId(input.worker_id);
        const date = input.date;
        const worker = await this.lockedWorker(tx, workerId);
        const joined = worker ? ymd(worker.join_date) : null;
        const ended = worker ? ymd(worker.end_date) : null;
        const eligible =
          worker !== null &&
          worker.area_id === areaId &&
          worker.deleted_at === null &&
          worker.status === 'Active' &&
          joined !== null &&
          joined <= date &&
          (ended === null || ended >= date);
        const retained = record !== null && workerId !== null && record.worker_id === workerId;
        const unchangedHistory = retained && record !== null && ymd(record.date) === date;
        const withinEmployment =
          retained &&
          worker !== null &&
          worker.area_id === areaId &&
          joined !== null &&
          joined <= date &&
          (ended !== null ? ended >= date : worker.deleted_at === null && worker.status === 'Active');
        if (!eligible && !unchangedHistory && !withinEmployment) {
          throw validationException({ worker_id: ['Choose an eligible worker in the area on the observation date.'] });
        }
        if (workerId === null) throw new Error('unreachable'); // an eligible / retained worker always has a valid id

        const oldItems: [string, boolean][] = record
          ? (await tx.ppe_observation_items.findMany({ where: { observation_id: record.id as bigint }, orderBy: { id: 'asc' } })).map(
              (i) => [i.ppe_name, i.worn],
            )
          : [];
        const items: [string, boolean][] = input.required_ppe.map((name) => [name, !input.not_worn.includes(name)]);
        const data: Row = {
          date: parseYmd(date),
          area_id: areaId,
          worker_id: workerId,
          job: input.job,
          location: input.location,
          plant_area_id: input.plant_area_id === null ? null : BigInt(input.plant_area_id),
          is_compliant: input.not_worn.length === 0,
          is_unsafe_action: input.is_unsafe_action,
          unsafe_description: input.is_unsafe_action ? input.unsafe_description : null,
          note: input.note,
        };
        let id: bigint;
        if (record) {
          id = record.id as bigint;
          await tx.ppe_observations.modify(id, data);
        } else {
          id = (await tx.ppe_observations.store({ ...data, observer_id: BigInt(user.id) })).id as bigint;
        }

        if (JSON.stringify(oldItems) !== JSON.stringify(items)) {
          await tx.ppe_observation_items.deleteMany({ where: { observation_id: id } });
          const now = this.clock.nowSeconds();
          if (items.length > 0) {
            await tx.ppe_observation_items.createMany({
              data: items.map(([ppe_name, worn]) => ({ observation_id: id, ppe_name, worn, created_at: now, updated_at: now })),
            });
          }
          if (oldItems.length > 0) await this.logItemChange(tx, id, oldItems, items);
        }
        return id;
      },
      { timeout: 30_000 },
    );
  }

  /** `Worker::withTrashed()->lockForUpdate()->find()`: the row lock keeps a parallel resignation from slipping in. */
  private async lockedWorker(tx: Pick<PrismaService['db'], '$queryRaw' | 'workers'>, id: bigint | null) {
    if (id === null) return null;
    // @area-scope-exempt: row lock of a worker the caller compares with the (access-checked) observation area
    await tx.$queryRaw`SELECT id FROM workers WHERE id = ${id} FOR UPDATE`;
    // @area-scope-exempt: the worker is compared with the (access-checked) observation area by the caller
    return tx.workers.findFirst({ where: { id, ...WITH_TRASHED } });
  }

  /** `activity()->performedOn($record)->causedBy($user)->event('updated')->withChanges(...)`: the item list changed. */
  private async logItemChange(
    tx: Pick<PrismaService['db'], 'activity_log'>,
    id: bigint,
    oldItems: [string, boolean][],
    items: [string, boolean][],
  ): Promise<void> {
    const userId = RequestContext.userId();
    const now = this.clock.nowSeconds();
    await tx.activity_log.create({
      data: {
        log_name: 'default',
        description: 'updated',
        subject_type: PPE_OBSERVATION_MORPH,
        subject_id: id,
        event: 'updated',
        causer_type: userId === null ? null : 'App\\Models\\User',
        causer_id: userId === null ? null : BigInt(userId),
        attribute_changes: {
          old: { required_ppe: itemLabels(oldItems) },
          attributes: { required_ppe: itemLabels(items) },
        } as Prisma.InputJsonValue,
        properties: [],
        created_at: now,
        updated_at: now,
      },
    });
  }

  private async reason(body: unknown): Promise<string> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Row) : {};
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    return input.reason as string;
  }

  /** Soft delete with a reason (ForceDeleteRequest). A deleted observation cannot be deleted again (404). */
  async destroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope right after
      await tx.$queryRaw`SELECT id FROM ppe_observations WHERE id = ${key} FOR UPDATE`;
      const row = await tx.ppe_observations.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!row) throw this.notFound(id);
      await tx.ppe_observations.modify(key, { deletion_reason: reason });
      await tx.ppe_observations.trash(key);
    });
  }

  /** F-02: bring a soft-deleted observation back (the compliance rates count it again). */
  async restore(user: AreaUser, id: number): Promise<Json> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope right after
      await tx.$queryRaw`SELECT id FROM ppe_observations WHERE id = ${key} FOR UPDATE`;
      const row = await tx.ppe_observations.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
      if (!row) throw this.notFound(id);
      if (row.deleted_at !== null) {
        await tx.ppe_observations.modify(key, { deletion_reason: null }, { trashed: true });
        await tx.ppe_observations.restore(key);
      }
    });
    return this.show(user, id);
  }

  /** F-02: permanent delete of an already soft-deleted observation (reason required; photos removed after the row). 409 when not deleted yet. */
  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);
    try {
      // @area-scope-exempt: `row` was resolved through findRecord(), i.e. the user's areas
      await this.prisma.db.$transaction((tx) => tx.ppe_observations.forceDelete(row.id, reason));
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
      throw error;
    }
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'ppe_observations', id, reason }));
    await this.attachments.purgeFor(PPE_OBSERVATION_MORPH, row.id);
  }
}
