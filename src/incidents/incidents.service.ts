import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { logUpdated } from '../activity-log/log-change';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { NumberService } from '../common/numbering/number.service';
import { paginate, type Paginated } from '../common/pagination/paginator';
import {
  afterOrEqual as afterOrEqualField,
  check,
  dateYmd,
  inList,
  present,
  regex,
  validate,
  type Input,
  type Spec,
} from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, num as nullableNum, ymd } from '../master/master.casts';
import { INCIDENT_SEVERITY } from '../master/master-options';
import { MasterRules, asInput, conflict, normaliseIntegers } from '../master/master.rules';
import { dateYm, keyedArray, list, onOrAfter, onOrBefore, requiredWithout } from '../ppe/ppe.rules';
import { escapeLike } from '../ppe/ppe-stock.logic';
import { HARD_DELETE_NOT_ALLOWED, STILL_REFERENCED } from '../ppe/ppe.constants';
import { WITH_TRASHED, trashedWhere } from '../prisma/extensions/model-extension';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeQuery } from '../training/normalize-query';
import { INCIDENT_MORPH, INCIDENT_STATUSES } from './incidents.constants';
import { requiredWith, timeHi } from './incidents.rules';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;
/** The signed-in user. */
type User = AreaUser;
const MODES = ['only', 'with'] as const;

const INCLUDE = {
  areas: { select: { name: true } },
  incident_types: { select: { id: true, name: true, counts_as_accident: true } },
} satisfies Prisma.incidentsInclude;
type IncidentRow = Prisma.incidentsGetPayload<{ include: typeof INCLUDE }>;

/** `IncidentRequest::filters` */
export interface IncidentFilters {
  area_id?: string | null;
  period?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  incident_type_id?: string | null;
  status?: string | null;
  search?: string | null;
  trashed?: string | null;
}

interface IncidentInput {
  date: string;
  time: string;
  area_id: bigint;
  incident_type_id: bigint;
  type_other: string | null;
  severity: string;
  location: string;
  plant_area_id: bigint | null;
  description: string;
  immediate_action: string;
  lost_workdays: number;
  worker_ids: bigint[];
}

const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown };
  return e.code === 'P2003' || (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message));
};

/** `IncidentType::isOther` */
const isOther = (name: string): boolean => name.trim().toLowerCase() === 'other';
const monthBounds = (period: string): { start: Date; end: Date } => {
  const [y, m] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 0)) };
};

/**
 * Incident reports (Laravel `IncidentController` + `IncidentService`). Area scoped on every path (a record of another area is a 404,
 * a write for an area the user has not is a 403). Only the owner can see, restore or permanently delete deleted reports.
 */
@Injectable()
export class IncidentsService {
  private readonly logger = new Logger('Incidents');
  private readonly rules: MasterRules;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
    private readonly numbers: NumberService,
    private readonly attachments: AttachmentsService,
  ) {
    this.rules = new MasterRules(prisma);
  }

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [${INCIDENT_MORPH}] ${String(id)}`);
  }

  // ---------- filters ----------

  /** The Y-m-d range rules shared with the statistics (`IncidentRequest::dateFilterRules`). */
  dateRules(): Spec {
    const date = [
      'nullable',
      dateYmd(),
      onOrAfter('2000-01-01'),
      onOrBefore(this.clock.monthBounds().last), // end of the current month
    ];
    return {
      'filter.start_date': [requiredWith('filter.end_date'), ...date],
      'filter.end_date': [...date, afterOrEqualField('filter.start_date')],
    };
  }

  async filters(raw: Row): Promise<{ filters: IncidentFilters; page: number; perPage: number; query: Row }> {
    const query = normalizeQuery(raw) as Row;
    await validate(query, {
      filter: ['sometimes', keyedArray],
      'filter.area_id': ['nullable', 'integer', 'min:1'],
      'filter.period': ['nullable', dateYm(), regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/)],
      ...this.dateRules(),
      'filter.incident_type_id': ['nullable', 'integer', 'min:1'],
      'filter.status': ['nullable', inList(INCIDENT_STATUSES)],
      'filter.search': ['nullable', 'string', 'max:255'],
      'filter.trashed': ['nullable', inList(MODES)],
      per_page: ['sometimes', 'integer', 'between:1,100'],
      page: ['sometimes', 'integer', 'min:1'],
    });
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    const pick = (key: keyof IncidentFilters): string | null | undefined => filter[key] as string | null | undefined;
    return {
      filters: {
        area_id: pick('area_id'),
        period: pick('period'),
        start_date: pick('start_date'),
        end_date: pick('end_date'),
        incident_type_id: pick('incident_type_id'),
        status: pick('status'),
        search: pick('search'),
        trashed: pick('trashed'),
      },
      page: query.page === undefined ? 1 : Number(query.page),
      perPage: query.per_page === undefined ? 20 : Number(query.per_page),
      query,
    };
  }

  /** `IncidentService::list`: the area scope AND the filters; `trashed` only counts for the owner. */
  private async where(user: User, filters: IncidentFilters, trashed?: string | null): Promise<Prisma.incidentsWhereInput> {
    const mode = user.role === ROLE_OWNER ? (trashed === undefined ? filters.trashed : trashed) : null;
    const and: Prisma.incidentsWhereInput[] = [await this.areas.visibleTo(user)];
    for (const [key, column] of [
      ['area_id', 'area_id'],
      ['incident_type_id', 'incident_type_id'],
    ] as const) {
      const value = filters[key] == null ? undefined : toBigIntId(filters[key]);
      if (value === null) and.push({ id: { in: [] } });
      else if (value !== undefined) and.push({ [column]: value });
    }
    if (filters.status) and.push({ status: filters.status });
    if (filters.start_date) {
      and.push({
        date: { gte: new Date(`${filters.start_date}T00:00:00Z`), lte: new Date(`${filters.end_date ?? filters.start_date}T00:00:00Z`) },
      });
    } else if (filters.period) {
      const { start, end } = monthBounds(filters.period);
      and.push({ date: { gte: start, lte: end } });
    }
    if (filters.search) {
      const like = { contains: escapeLike(filters.search), mode: 'insensitive' as const };
      and.push({ OR: [{ number: like }, { location: like }, { description: like }, { type_other: like }] });
    }
    return { ...trashedWhere(mode), AND: and };
  }

  // ---------- presentation ----------

  /** `IncidentResource` for a page of rows (workers and attachment counts in one query each). */
  private async present(rows: IncidentRow[]): Promise<Json[]> {
    const ids = rows.map((r) => r.id);
    const counts = new Map<string, number>();
    const crew = new Map<string, Json[]>();
    if (ids.length > 0) {
      const counted = await this.prisma.db.attachments.groupBy({
        by: ['attachable_id'],
        where: { attachable_type: INCIDENT_MORPH, attachable_id: { in: ids } },
        _count: { _all: true },
      });
      counted.forEach((c) => counts.set(String(c.attachable_id), c._count._all));
      const links = await this.prisma.db.incident_workers.findMany({ where: { incident_id: { in: ids } } });
      // @area-scope-exempt: the workers of incidents that were resolved through the user's areas (deleted workers keep their name)
      const workers = await this.prisma.db.workers.findMany({
        where: { ...WITH_TRASHED, id: { in: [...new Set(links.map((l) => l.worker_id))] } },
        select: { id: true, uid: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      for (const worker of workers) {
        for (const link of links.filter((l) => l.worker_id === worker.id)) {
          const key = String(link.incident_id);
          crew.set(key, [...(crew.get(key) ?? []), { id: Number(worker.id), uid: worker.uid, name: worker.name }]);
        }
      }
    }
    return rows.map((r) => ({
      id: Number(r.id),
      number: r.number,
      date: ymd(r.date),
      time: r.time.toISOString().slice(11, 16),
      area_id: Number(r.area_id),
      area: r.areas.name,
      location: r.location,
      plant_area_id: nullableNum(r.plant_area_id),
      incident_type_id: Number(r.incident_type_id),
      type: r.incident_types.name,
      type_other: r.type_other,
      counts_as_accident: r.incident_types.counts_as_accident && !isOther(r.incident_types.name),
      severity: r.severity,
      status: r.status,
      lost_workdays: r.lost_workdays,
      description: r.description,
      immediate_action: r.immediate_action,
      root_cause: r.root_cause,
      corrective_action: r.corrective_action,
      workers: crew.get(String(r.id)) ?? [],
      attachments_count: counts.get(String(r.id)) ?? 0,
      deleted_at: iso(r.deleted_at),
      deletion_reason: r.deletion_reason,
    }));
  }

  // ---------- reading ----------

  async list(user: User, rawQuery: Row, path: string): Promise<Paginated<Json>> {
    const { filters, page, perPage, query } = await this.filters(rawQuery);
    const where = await this.where(user, filters);
    // @area-scope-exempt: `where` comes from this.where(), which ANDs the area scope into every list
    const total = await this.prisma.db.incidents.count({ where });
    const rows = await this.prisma.db.incidents.findMany({
      where,
      orderBy: [{ date: 'desc' }, { time: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
      include: INCLUDE,
    });
    return paginate({ items: await this.present(rows), total, page, perPage, path, query });
  }

  private async findRecord(user: User, id: number | bigint, withTrashed: boolean): Promise<IncidentRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.incidents.findFirst({
            where: { ...(withTrashed ? WITH_TRASHED : {}), AND: [{ id: key }, await this.areas.visibleTo(user)] },
            include: INCLUDE,
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  /** The owner can open a deleted report (trashed view); a viewer gets 404. */
  async show(user: User, id: number): Promise<Json> {
    return (await this.present([await this.findRecord(user, id, user.role === ROLE_OWNER)]))[0];
  }

  /** `IncidentController::options`: every type, deleted ones included (an old report keeps its type). */
  async options(): Promise<Json[]> {
    const types = await this.prisma.db.incident_types.findMany({
      where: { ...WITH_TRASHED },
      orderBy: [{ sort_order: 'asc' }, { name: 'asc' }],
    });
    return types.map((t) => ({
      id: Number(t.id),
      name: t.name,
      requires_description: t.requires_description,
      deleted_at: iso(t.deleted_at),
    }));
  }

  /** The incident types that count as accidents: `counts_as_accident` and not "Other". */
  private async accidentTypeIds(): Promise<bigint[]> {
    const rows = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM incident_types
      WHERE counts_as_accident = true AND lower(trim(name)) <> 'other'`;
    return rows.map((r) => r.id);
  }

  /** `IncidentService::summary`: this month, this year, accidents of the year and everything still open. */
  async summary(user: User, rawQuery: Row): Promise<Json> {
    const { filters } = await this.filters(rawQuery);
    const period = filters.period ?? this.clock.period();
    const year = Number(period.slice(0, 4));
    const month = monthBounds(period);
    const area = filters.area_id == null ? undefined : toBigIntId(filters.area_id);
    const base: Prisma.incidentsWhereInput[] = [await this.areas.visibleTo(user)];
    if (area === null) base.push({ id: { in: [] } });
    else if (area !== undefined) base.push({ area_id: area });
    const yearRange = { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year, 11, 31)) };
    // @area-scope-exempt: `base` carries the area scope (visibleTo)
    const count = (extra: Prisma.incidentsWhereInput) => this.prisma.db.incidents.count({ where: { AND: [...base, extra] } });
    return {
      month: await count({ date: { gte: month.start, lte: month.end } }),
      year: await count({ date: yearRange }),
      accidents: await count({ date: yearRange, incident_type_id: { in: await this.accidentTypeIds() } }),
      open: await count({ status: { not: 'Closed' } }),
    };
  }

  // ---------- writing ----------

  /** `IncidentRequest` rules + `ResolvesPlantArea::validated`. */
  private async validated(body: unknown): Promise<IncidentInput> {
    const input: Input = asInput(body);
    normaliseIntegers(input, ['area_id', 'incident_type_id', 'lost_workdays', 'plant_area_id']);
    const errors = await check(input, {
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
      time: ['required', timeHi()],
      area_id: ['required', 'integer', 'min:1'],
      incident_type_id: ['required', 'integer', 'min:1'],
      type_other: ['nullable', 'string', 'max:255'],
      severity: ['required', inList(INCIDENT_SEVERITY)],
      plant_area_id: ['nullable', 'integer', this.rules.exists('plant_areas', { withoutTrashed: true })],
      location: [requiredWithout('plant_area_id'), 'nullable', 'string', 'max:255'],
      description: ['required', 'string', 'max:5000'],
      immediate_action: ['required', 'string', 'max:5000'],
      lost_workdays: ['required', 'integer', 'between:0,2147483647'],
      worker_ids: [present(), 'array', list(), 'max:100'],
      'worker_ids.*': ['required', 'integer', 'distinct', 'min:1'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    let location = (input.location as string | null | undefined) ?? null;
    const plantKey = toBigIntId(input.plant_area_id);
    let plantAreaId: bigint | null = null;
    if (plantKey !== null) {
      // @area-scope-exempt: plant areas are a global master
      const plant = await this.prisma.db.plant_areas.findFirst({ where: { id: plantKey }, select: { name: true } });
      plantAreaId = plantKey;
      if (plant) location = plant.name;
    }
    return {
      date: input.date as string,
      time: input.time as string,
      area_id: BigInt(input.area_id as number | string),
      incident_type_id: BigInt(input.incident_type_id as number | string),
      type_other: (input.type_other as string | null | undefined) ?? null,
      severity: input.severity as string,
      location: location as string,
      plant_area_id: plantAreaId,
      description: input.description as string,
      immediate_action: input.immediate_action as string,
      lost_workdays: Number(input.lost_workdays),
      worker_ids: (input.worker_ids as (string | number)[]).map((v) => BigInt(v)),
    };
  }

  async create(user: User, body: unknown): Promise<Json> {
    const input = await this.validated(body);
    const id = await this.save(user, input, null);
    return this.show(user, Number(id));
  }

  async update(user: User, id: number, body: unknown): Promise<Json> {
    const input = await this.validated(body); // the FormRequest answers first (422), then the scoped lookup (404)
    await this.save(user, input, id);
    return this.show(user, id);
  }

  /**
   * `IncidentService::save`: ONE transaction. The report (update) is locked, the area is authorised (403) and fixed after
   * creation, the type must be available (an old report keeps a deleted one), new workers must have been employed in the area on
   * the incident date, a number is drawn on creation and a worker list change is written to the history.
   */
  private async save(user: User, input: IncidentInput, existingId: number | null): Promise<bigint> {
    return this.prisma.db.$transaction(
      async (tx) => {
        let report: Row | null = null;
        if (existingId !== null) {
          const key = toBigIntId(existingId);
          if (key === null) throw this.notFound(existingId);
          // @area-scope-exempt: row lock only; the row is re-read through the area scope right after
          await tx.$queryRaw`SELECT id FROM incidents WHERE id = ${key} FOR UPDATE`;
          report = await tx.incidents.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
          if (!report) throw this.notFound(existingId);
        }
        await this.areas.authorize(user, input.area_id); // 403
        if (report && report.area_id !== input.area_id) throw validationException({ area_id: ['The original incident area is fixed.'] });
        if (!report && (await tx.areas.count({ where: { id: input.area_id, is_active: true } })) === 0) {
          throw validationException({ area_id: ['Choose an active area.'] });
        }

        const type = await tx.incident_types.findFirst({ where: { id: input.incident_type_id, ...WITH_TRASHED } });
        if (!type || (type.deleted_at !== null && report?.incident_type_id !== input.incident_type_id)) {
          throw validationException({ incident_type_id: ['Choose an available incident type.'] });
        }
        const required = type.requires_description || isOther(type.name);
        const typeOther = (input.type_other ?? '').trim();
        if (required && typeOther === '') throw validationException({ type_other: ['Describe this incident type.'] });

        const originalLinks = report ? await tx.incident_workers.findMany({ where: { incident_id: report.id as bigint } }) : [];
        const originalIds = new Set(originalLinks.map((l) => String(l.worker_id)));
        // @area-scope-exempt: only workers of the report's own (already authorised) area can be added
        const original = await tx.workers.findMany({
          where: { ...WITH_TRASHED, id: { in: originalLinks.map((l) => l.worker_id) } },
          select: { id: true, name: true },
        });
        const newIds = input.worker_ids.filter((w) => !originalIds.has(String(w)));
        const date = new Date(`${input.date}T00:00:00Z`);
        // @area-scope-exempt: only workers of the report's own (already authorised) area can be added
        const fresh = await tx.workers.findMany({
          where: {
            area_id: input.area_id,
            id: { in: newIds },
            join_date: { lte: date },
            OR: [{ end_date: { gte: date } }, { end_date: null, status: 'Active' }],
          },
          select: { id: true, name: true },
        });
        if (newIds.some((w) => !fresh.some((f) => f.id === w))) {
          throw validationException({ worker_ids: ['Choose workers from the area who were employed on the incident date.'] });
        }

        const data: Row = {
          date,
          time: new Date(`1970-01-01T${input.time}:00Z`),
          area_id: input.area_id,
          incident_type_id: input.incident_type_id,
          type_other: required ? typeOther : null,
          severity: input.severity,
          location: input.location,
          plant_area_id: input.plant_area_id,
          description: input.description,
          immediate_action: input.immediate_action,
          lost_workdays: input.lost_workdays,
        };
        let id: bigint;
        if (report) {
          id = report.id as bigint;
          await tx.incidents.modify(id, data);
        } else {
          const number = await this.numbers.next('INC', Number(input.date.slice(0, 4)), tx as unknown as Prisma.TransactionClient);
          id = (await tx.incidents.store({ ...data, number, status: 'Reported' })).id as bigint;
        }

        const wanted = new Set(input.worker_ids.map(String));
        const drop = originalLinks.filter((l) => !wanted.has(String(l.worker_id))).map((l) => l.worker_id);
        if (drop.length > 0) await tx.incident_workers.deleteMany({ where: { incident_id: id, worker_id: { in: drop } } });
        if (newIds.length > 0) await tx.incident_workers.createMany({ data: newIds.map((worker_id) => ({ incident_id: id, worker_id })) });

        const before = original.map((w) => w.name).sort();
        const after = [...original.filter((w) => wanted.has(String(w.id))), ...fresh].map((w) => w.name).sort();
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          await logUpdated(tx, this.clock, INCIDENT_MORPH, id, { workers: before }, { workers: after });
        }
        return id;
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
  }

  /** `IncidentService::investigate`: start / save / close, the transitions of the investigation. */
  async investigate(user: User, id: number, body: unknown): Promise<Json> {
    const input = asInput(body);
    await validate(input, {
      action: ['required', inList(['start', 'save', 'close'])],
      root_cause: ['nullable', 'string', 'max:5000'],
      corrective_action: ['nullable', 'string', 'max:5000'],
    });
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM incidents WHERE id = ${key} FOR UPDATE`;
      const report = await tx.incidents.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!report) throw this.notFound(id);
      const action = input.action as string;
      if (action === 'start') {
        if (report.status !== 'Reported' && report.status !== 'Investigating') throw conflict('Only an open incident can be investigated.');
        await tx.incidents.modify(key, { status: 'Investigating' });
        return;
      }
      const changes: Row = {};
      for (const field of ['root_cause', 'corrective_action'] as const) {
        if (field in input) changes[field] = input[field] ?? null;
      }
      if (action === 'close') {
        if (report.status === 'Closed' && Object.keys(changes).length === 0) return;
        if (report.status !== 'Investigating') throw conflict('Start an investigation before closing the incident.');
        changes.status = 'Closed';
      }
      const merged = { ...report, ...changes } as Row;
      if (merged.status === 'Closed' && ((merged.root_cause as string | null) ?? '').trim() === '') {
        throw validationException({ root_cause: ['Enter the root cause before closing the incident.'] });
      }
      await tx.incidents.modify(key, changes);
    });
    return this.show(user, id);
  }

  private async reason(body: unknown): Promise<string> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Row) : {};
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    return input.reason as string;
  }

  async destroy(user: User, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM incidents WHERE id = ${key} FOR UPDATE`;
      const row = await tx.incidents.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!row) throw this.notFound(id);
      await tx.incidents.modify(key, { deletion_reason: reason });
      await tx.incidents.trash(key);
    });
  }

  /** F-02: bring a soft-deleted report back (FR / SR count it again). Restoring a live one changes nothing. */
  async restore(user: User, id: number): Promise<Json> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM incidents WHERE id = ${key} FOR UPDATE`;
      const row = await tx.incidents.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
      if (!row) throw this.notFound(id);
      if (row.deleted_at !== null) {
        await tx.incidents.modify(key, { deletion_reason: null }, { trashed: true });
        await tx.incidents.restore(key);
      }
    });
    return this.show(user, id);
  }

  /** F-02: permanent delete of an already soft-deleted report (reason required; files removed after the row). */
  async forceDestroy(user: User, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);
    try {
      // @area-scope-exempt: `row` was resolved through findRecord(), i.e. the user's areas
      await this.prisma.db.$transaction((tx) => tx.incidents.forceDelete(row.id, reason));
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
      throw error;
    }
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'incidents', id, reason }));
    await this.attachments.purgeFor(INCIDENT_MORPH, row.id);
  }
}
