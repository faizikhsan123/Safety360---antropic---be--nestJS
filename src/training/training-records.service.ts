import { ROLE_OWNER } from '../auth/permissions';
import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { parseListQuery, type ParsedListQuery } from '../common/query/list-query';
import { afterOrEqual, dateYmd, inList, regex, validate, type Messages, type Spec } from '../common/validation/rules';
import { Prisma } from '../generated/prisma/client';
import { expiryFor } from '../master/master.defs';
import { iso, num, ymd } from '../master/master.casts';
import { parseYmd } from '../common/validation/rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED, trashedWhere } from '../prisma/extensions/model-extension';
import { bigIds, normalizeQuery, truthy } from './normalize-query';
import * as S from './training-status';
import { RecordInput, TrainingRecordRequests } from './training-record.request';
import { recordVisibility } from './training-scope';
import { HARD_DELETE_NOT_ALLOWED, STATUS_DONE, STATUS_SCHEDULED, STATUS_WAITING, TRAINING_RECORD_MORPH } from './training.constants';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;

const ID_LIST = /^\d{1,18}(,\d{1,18})*$/;
const FILTERS = ['worker_id', 'training_id', 'status', 'group', 'area_id', 'search', 'date_from', 'date_to', 'overdue', 'trashed'] as const;
const SORTS = ['id', 'created_at', 'updated_at', 'date', 'scheduled_date', 'expiry_date'] as const;
const NULLS_LAST = new Set<string>(['date', 'scheduled_date', 'expiry_date']);

const idList = (): Spec[string] => ['sometimes', 'nullable', 'string', regex(ID_LIST)];
const FILTER_SPEC: Spec = {
  'filter.date_from': ['sometimes', 'nullable', dateYmd()],
  'filter.date_to': ['sometimes', 'nullable', dateYmd(), afterOrEqual('filter.date_from')],
  'filter.status': ['sometimes', 'nullable', 'string'],
  // L4: id filters are plain numbers (one id or a comma list)
  'filter.worker_id': idList(),
  'filter.training_id': idList(),
  'filter.area_id': idList(),
  'filter.overdue': ['sometimes', 'nullable', inList(['0', '1', 'true', 'false'])],
};
const FILTER_MESSAGES: Messages = {
  'filter.date_to.after_or_equal': 'The end date must be on or after the start date.',
  ...Object.fromEntries(
    ['worker_id', 'training_id', 'area_id'].map((f) => [`filter.${f}.regex`, 'Use a number (or numbers separated by commas).']),
  ),
};

/** Everything a training record resource needs (`worker.area`, `worker.position`, `training` loaded). */
const INCLUDE = {
  workers: { include: { areas: { select: { id: true, code: true, name: true } }, positions: { select: { id: true, name: true } } } },
  trainings: true,
} satisfies Prisma.training_recordsInclude;
export type RecordRow = Prisma.training_recordsGetPayload<{ include: typeof INCLUDE }>;

/** `TrainingRecordResource::worker()`: `{id, uid, name, induction_date, area:{id,code,name}, position:{id,name}}`. */
export function workerSummary(worker: {
  id: bigint | number;
  uid: string;
  name: string;
  induction_date: Date | null;
  areas?: { id: bigint | number; code: string; name: string } | null;
  positions?: { id: bigint | number; name: string } | null;
}): Json {
  return {
    id: num(worker.id),
    uid: worker.uid,
    name: worker.name,
    induction_date: ymd(worker.induction_date),
    area: worker.areas ? { id: num(worker.areas.id), code: worker.areas.code, name: worker.areas.name } : null,
    position: worker.positions ? { id: num(worker.positions.id), name: worker.positions.name } : null,
  };
}

/**
 * Training records (Laravel `TrainingRecordController` + `TrainingRecordService`): CRUD with restore and permanent delete.
 * No area column of their own: every read goes through `recordVisibility` (the worker's area), a record of another area is a
 * 404. Writes validate first (422), look the record up through the scope (404), then run in ONE transaction that locks the
 * worker row (so two parallel saves cannot both survive the replace rule).
 */
@Injectable()
export class TrainingRecordsService {
  private readonly logger = new Logger('TrainingRecords');

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly requests: TrainingRecordRequests,
    private readonly attachments: AttachmentsService,
    private readonly clock: ClockService,
  ) {}

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [${TRAINING_RECORD_MORPH}] ${String(id)}`);
  }

  // ---------- reading ----------

  /** `query()->findOrFail`: through the worker's area, optionally with deleted rows; 404 otherwise. */
  async findRecord(user: AreaUser, id: number | bigint, withTrashed = false): Promise<RecordRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.training_records.findFirst({
            // the soft-delete marker stays at the top level of the where (the extension looks there)
            where: { id: key, ...(withTrashed ? WITH_TRASHED : {}), AND: [await recordVisibility(this.areas, user)] },
            include: INCLUDE,
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  /** `TrainingRecordResource` for a page of rows (certificates counted in one query). */
  async present(rows: RecordRow[]): Promise<Json[]> {
    const certificates = new Map<string, number>();
    if (rows.length > 0) {
      const counted = await this.prisma.db.attachments.groupBy({
        by: ['attachable_id'],
        where: { attachable_type: TRAINING_RECORD_MORPH, attachable_id: { in: rows.map((r) => r.id) } },
        _count: { _all: true },
      });
      counted.forEach((c) => certificates.set(String(c.attachable_id), c._count._all));
    }
    const today = this.clock.today();
    return rows.map((r) => {
      const expiry = ymd(r.expiry_date);
      const scheduled = ymd(r.scheduled_date);
      const passed = r.status === STATUS_DONE && r.result === 'pass';
      return {
        id: num(r.id),
        worker: workerSummary(r.workers),
        training: r.trainings
          ? {
              id: num(r.trainings.id),
              code: r.trainings.code,
              name: r.trainings.name,
              group: r.trainings.group,
              group_label: r.trainings.group,
              validity_months: r.trainings.validity_months,
            }
          : null,
        status: r.status,
        date: ymd(r.date),
        result: r.result,
        scheduled_date: scheduled,
        expiry_date: expiry,
        provider: r.provider,
        note: r.note,
        validity: passed ? S.validity(expiry, today) : null,
        overdue: r.status === STATUS_SCHEDULED && scheduled !== null && scheduled < today,
        certificates_count: certificates.get(String(r.id)) ?? 0,
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
        deleted_at: iso(r.deleted_at),
      };
    });
  }

  /** Rows of one worker's records for the worker summary (the worker itself was resolved through the area scope). */
  fetchRows(where: Prisma.training_recordsWhereInput, orderBy: Prisma.training_recordsOrderByWithRelationInput[]): Promise<RecordRow[]> {
    return this.prisma.db.training_records.findMany({ where, orderBy, include: INCLUDE });
  }

  async show(user: AreaUser, id: number): Promise<Json> {
    return (await this.present([await this.findRecord(user, id, true)]))[0];
  }

  /** ILIKE on worker name / UID, training name / code and provider. Wildcards typed by the user are literal. */
  private searchWhere(term: string): Prisma.training_recordsWhereInput {
    const literal = term.replace(/[\\%_]/g, (c) => `\\${c}`);
    const like = { contains: literal, mode: 'insensitive' as const };
    return {
      OR: [
        { provider: like },
        { workers: { OR: [{ name: like }, { uid: like }] } },
        { trainings: { OR: [{ name: like }, { code: like }] } },
      ],
    };
  }

  /** Validated, then spatie's allow-list (400), then ONE Prisma `where` (area scope AND filters: a filter never widens the scope). */
  private async filtered(
    user: AreaUser,
    rawQuery: Record<string, unknown>,
  ): Promise<{ parsed: ParsedListQuery; where: Prisma.training_recordsWhereInput }> {
    const query = normalizeQuery(rawQuery) as Record<string, unknown>;
    await validate(query, FILTER_SPEC, FILTER_MESSAGES);
    const parsed = parseListQuery(query, { allowedFilters: FILTERS, allowedSorts: SORTS });
    const f = parsed.filters;
    const some = (name: string): string[] | undefined => (f[name] && f[name].length > 0 ? f[name] : undefined);
    const first = (name: string): string | undefined => f[name]?.[0];
    const and: Prisma.training_recordsWhereInput[] = [await recordVisibility(this.areas, user)];

    if (some('worker_id')) and.push({ worker_id: { in: bigIds(f.worker_id) } });
    if (some('training_id')) and.push({ training_id: { in: bigIds(f.training_id) } });
    if (some('status')) and.push({ status: { in: f.status } });
    // K137: the TNA group title of the training
    if (some('group')) and.push({ trainings: { group: f.group.join(',') } });
    if (some('area_id')) and.push({ workers: { area_id: { in: bigIds(f.area_id) } } });
    const term = (f.search ?? []).join(',').trim();
    if (term !== '') and.push(this.searchWhere(term));
    if (first('date_from')) {
      const from = parseYmd(first('date_from')) ?? undefined;
      and.push({ OR: [{ date: { gte: from } }, { scheduled_date: { gte: from } }] });
    }
    if (first('date_to')) {
      const to = parseYmd(first('date_to')) ?? undefined;
      and.push({ OR: [{ date: { lte: to } }, { scheduled_date: { lte: to } }] });
    }
    if (truthy(f.overdue)) and.push({ status: STATUS_SCHEDULED, scheduled_date: { lt: parseYmd(this.clock.today()) ?? undefined } });

    return { parsed, where: { ...trashedWhere(user.role === ROLE_OWNER ? first('trashed') : null), AND: and } };
  }

  /** Default `-updated_at`; empty dates (scheduled / waiting records) are last in both directions; `id` breaks ties. */
  private orderBy(parsed: ParsedListQuery): Prisma.training_recordsOrderByWithRelationInput[] {
    const sorts = parsed.sorts.length > 0 ? parsed.sorts : [{ field: 'updated_at', direction: 'desc' as const }];
    return [
      ...sorts.map((s) =>
        NULLS_LAST.has(s.field) ? { [s.field]: { sort: s.direction, nulls: 'last' as const } } : { [s.field]: s.direction },
      ),
      { id: 'asc' },
    ];
  }

  async list(user: AreaUser, query: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const { parsed, where } = await this.filtered(user, query);
    // @area-scope-exempt: `where` comes from filtered(), which ANDs the worker's area scope into every list
    const total = await this.prisma.db.training_records.count({ where });
    const rows = await this.prisma.db.training_records.findMany({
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

  // ---------- writing ----------

  async create(user: AreaUser, body: unknown): Promise<Json> {
    const input = await this.requests.validated(body, null, user);
    const id = await this.save(null, input);
    return (await this.present([await this.findRecord(user, id)]))[0];
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<Json> {
    // Laravel: the FormRequest answers first (422, it finds the record without any scope), then the scoped query (404)
    const key = toBigIntId(id);
    // @area-scope-exempt: the FormRequest's own find (Laravel `TrainingRecord::query()->find`); the scoped findRecord() below decides 404
    const existing = key === null ? null : await this.prisma.db.training_records.findFirst({ where: { id: key } });
    const input = await this.requests.validated(body, existing, user);
    await this.findRecord(user, id);
    await this.save(id, input);
    return (await this.present([await this.findRecord(user, id)]))[0];
  }

  /**
   * `TrainingRecordService::save`: fields that do not belong to the status are cleared (done: date + result; scheduled:
   * scheduled_date; waiting: none); expiry_date = date + the training's validity (null without validity or when not done);
   * saving a done or scheduled record soft-deletes the other scheduled / waiting records of the same worker + training.
   */
  private async save(existingId: number | null, input: RecordInput): Promise<bigint> {
    const workerId = BigInt(input.worker_id);
    const trainingId = BigInt(input.training_id);
    return this.prisma.db.$transaction(async (tx) => {
      // One writer per worker at a time, so two parallel saves cannot both survive the replace rule.
      // @area-scope-exempt: row lock of a worker the request validation already resolved through the user's areas
      await tx.$queryRaw`SELECT id FROM workers WHERE id = ${workerId} FOR UPDATE`;

      const done = input.status === STATUS_DONE;
      const date = done ? (input.date ?? null) : null;
      const training = await tx.trainings.findFirst({ where: { id: trainingId, ...WITH_TRASHED }, select: { validity_months: true } });
      const validity = training?.validity_months ?? null;
      const expiry = done ? expiryFor(date, validity === null ? null : Number(validity)) : null;
      const day = (value: string | null | undefined) => (value ? parseYmd(value) : null);
      const attributes: Row = {
        worker_id: workerId,
        training_id: trainingId,
        status: input.status,
        date: day(date),
        result: done ? (input.result ?? null) : null,
        scheduled_date: input.status === STATUS_SCHEDULED ? day(input.scheduled_date) : null,
        expiry_date: day(expiry),
        provider: input.provider ?? null,
        note: input.note ?? null,
      };

      let id: bigint;
      if (existingId === null) {
        id = (await tx.training_records.store(attributes)).id as bigint;
      } else {
        id = BigInt(existingId);
        if (!(await tx.training_records.modify(id, attributes))) throw this.notFound(existingId);
      }

      if (input.status === STATUS_DONE || input.status === STATUS_SCHEDULED) await this.replaceOpenRecords(tx, id, workerId, trainingId);
      return id;
    });
  }

  /** Replace rule: the other scheduled / waiting records of the same worker + training were the plan this record fulfils or replaces. */
  private async replaceOpenRecords(
    tx: Pick<PrismaService['db'], 'training_records' | '$executeRaw' | '$queryRaw'>,
    keepId: bigint,
    workerId: bigint,
    trainingId: bigint,
  ): Promise<void> {
    const open = await tx.$queryRaw<
      { id: bigint }[]
    >`SELECT id FROM training_records WHERE worker_id = ${workerId} AND training_id = ${trainingId}
      AND status IN (${STATUS_SCHEDULED}, ${STATUS_WAITING}) AND id <> ${keepId} AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
    for (const { id } of open) {
      // saveQuietly(): the reason is bookkeeping (no blame, no history row); trash() then stamps updated_at / deleted_at and
      // writes the "deleted" history row (which carries the reason)
      const reason = `Replaced by training record #${keepId}`;
      await tx.$executeRaw`UPDATE training_records SET deletion_reason = ${reason} WHERE id = ${id}`;
      await tx.training_records.trash(id);
    }
  }

  /** Soft delete; a deleted record cannot be deleted again (404). */
  async destroy(user: AreaUser, id: number): Promise<void> {
    await this.findRecord(user, id);
    await this.prisma.db.$transaction((tx) => tx.training_records.trash(id));
  }

  /** Restore a soft-deleted record (the replace rule is not applied again). */
  async restore(user: AreaUser, id: number): Promise<Json> {
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at !== null) await this.prisma.db.$transaction((tx) => tx.training_records.restore(id));
    return (await this.present([await this.findRecord(user, id)]))[0];
  }

  /** Permanent delete of an already soft-deleted record. Body `{reason}`; 409 when it is not soft-deleted yet. */
  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Row) : {};
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);
    await this.prisma.db.$transaction((tx) => tx.training_records.forceDelete(id, input.reason as string));
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'training_records', id, reason: input.reason }));
    // attachments have no database FK: rows AND files go only after the parent delete succeeded
    await this.attachments.purgeFor(TRAINING_RECORD_MORPH, id);
  }
}
