import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { NumberService } from '../common/numbering/number.service';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { afterOrEqual, boolInput, check, dateYmd, inList, regex, validate, type Input, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, ymd } from '../master/master.casts';
import { asInput, conflict, normaliseIntegers } from '../master/master.rules';
import { escapeLike } from '../ppe/ppe-stock.logic';
import { HARD_DELETE_NOT_ALLOWED, STILL_REFERENCED } from '../ppe/ppe.constants';
import { keyedArray, list, onOrAfter, onOrBefore, dateYm } from '../ppe/ppe.rules';
import { WITH_TRASHED, trashedWhere } from '../prisma/extensions/model-extension';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { normalizeQuery } from '../training/normalize-query';
import { TBM_LOCK_NAMESPACE, TBM_SESSION_MORPH } from './tbm.constants';

type Row = Record<string, unknown>;
type Tx = Parameters<Parameters<PrismaService['db']['$transaction']>[0]>[0];
export type Json = Record<string, unknown>;
const MODES = ['only', 'with'] as const;
const FILTER_NAMES = ['area_id', 'from', 'to', 'q', 'trashed'] as const;

const INCLUDE = {
  areas: { select: { name: true } },
  tbm_attendees: { where: { deleted_at: null }, include: { workers: { select: { id: true, uid: true, name: true } } } },
} satisfies Prisma.tbm_sessionsInclude;
type SessionRow = Prisma.tbm_sessionsGetPayload<{ include: typeof INCLUDE }>;

/** `TbmSessionRequest::filters` */
export interface TbmFilters {
  area_id?: string | null;
  from?: string | null;
  to?: string | null;
  q?: string | null;
  trashed?: string | null;
}

interface TbmInput {
  area_id: bigint;
  date: string;
  topic: string;
  facilitator: string;
  summary: string | null;
  attendee_ids: bigint[];
  confirm_repeat: boolean;
}

const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown };
  return e.code === 'P2003' || (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message));
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Carbon `d-M-Y` */
const dMY = (value: string): string => `${value.slice(8, 10)}-${MONTHS[Number(value.slice(5, 7)) - 1]}-${value.slice(0, 4)}`;
const round1 = (value: number): number => Math.round((value + Number.EPSILON) * 10) / 10;
const natural = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
const days = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Safety Sharing / TBM sessions (Laravel `TbmSessionController` + `TbmService`, Phase 15). The topic is typed text; attendees are
 * Active workers of the session's area; a topic used in the same area within `tbm_repeat_days` needs `confirm_repeat` (enforced
 * here under a per-area advisory lock, so two parallel saves cannot both pass the check).
 */
@Injectable()
export class TbmService {
  private readonly logger = new Logger('Tbm');

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
    private readonly numbers: NumberService,
    private readonly settings: SettingsService,
    private readonly attachments: AttachmentsService,
  ) {}

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [${TBM_SESSION_MORPH}] ${String(id)}`);
  }

  // ---------- filters ----------

  /** `TbmSessionRequest::filters`: the filter names also work at the top level (`filter[x]` wins). */
  async filters(raw: Row): Promise<{ filters: TbmFilters; page: number; perPage: number; query: Row }> {
    const query = normalizeQuery(raw) as Row;
    const top: Row = {};
    for (const name of FILTER_NAMES) if (name in query) top[name] = query[name];
    const own = query.filter !== null && typeof query.filter === 'object' && !Array.isArray(query.filter) ? (query.filter as Row) : {};
    const merged: Row = { ...query, filter: { ...top, ...own } };
    const spec: Spec = {
      filter: ['sometimes', keyedArray],
      'filter.area_id': ['nullable', 'integer', 'min:1'],
      'filter.from': ['nullable', dateYmd(), onOrAfter('2000-01-01')],
      'filter.to': ['nullable', dateYmd(), afterOrEqual('filter.from')],
      'filter.q': ['nullable', 'string', 'max:255'],
      'filter.trashed': ['nullable', inList(MODES)],
      per_page: ['sometimes', 'integer', 'between:1,100'],
      page: ['sometimes', 'integer', 'min:1'],
    };
    await validate(merged, spec);
    const filter = merged.filter as Row;
    const pick = (key: keyof TbmFilters): string | null | undefined => filter[key] as string | null | undefined;
    return {
      filters: { area_id: pick('area_id'), from: pick('from'), to: pick('to'), q: pick('q'), trashed: pick('trashed') },
      page: merged.page === undefined ? 1 : Number(merged.page),
      perPage: merged.per_page === undefined ? 20 : Number(merged.per_page),
      query: raw,
    };
  }

  /** `TbmService::base`: the area scope AND the filters; `trashed` only counts for the owner. */
  private async where(user: AreaUser, filters: TbmFilters, trashed?: string | null): Promise<Prisma.tbm_sessionsWhereInput> {
    const mode = user.role === ROLE_OWNER ? (trashed === undefined ? filters.trashed : trashed) : null;
    const and: Prisma.tbm_sessionsWhereInput[] = [await this.areas.visibleTo(user)];
    const area = filters.area_id == null ? undefined : toBigIntId(filters.area_id);
    if (area === null) and.push({ id: { in: [] } });
    else if (area !== undefined) and.push({ area_id: area });
    if (filters.from) and.push({ date: { gte: new Date(`${filters.from}T00:00:00Z`) } });
    if (filters.to) and.push({ date: { lte: new Date(`${filters.to}T00:00:00Z`) } });
    if (filters.q) {
      const like = { contains: escapeLike(filters.q), mode: 'insensitive' as const };
      and.push({ OR: [{ number: like }, { topic: like }, { summary: like }, { facilitator: like }] });
    }
    return { ...trashedWhere(mode), AND: and };
  }

  // ---------- presentation ----------

  private async present(rows: SessionRow[]): Promise<Json[]> {
    const attachments = new Map<string, { all: number; photos: number }>();
    if (rows.length > 0) {
      const groups = await this.prisma.db.attachments.groupBy({
        by: ['attachable_id', 'kind'],
        where: { attachable_type: TBM_SESSION_MORPH, attachable_id: { in: rows.map((r) => r.id) } },
        _count: { _all: true },
      });
      for (const g of groups) {
        const entry = attachments.get(String(g.attachable_id)) ?? { all: 0, photos: 0 };
        entry.all += g._count._all;
        if (g.kind === 'photo') entry.photos += g._count._all;
        attachments.set(String(g.attachable_id), entry);
      }
    }
    return rows.map((r) => {
      const a = attachments.get(String(r.id)) ?? { all: 0, photos: 0 };
      return {
        id: Number(r.id),
        number: r.number,
        date: ymd(r.date),
        area_id: Number(r.area_id),
        area: r.areas.name,
        topic: r.topic,
        summary: r.summary,
        facilitator: r.facilitator,
        attendee_count: r.tbm_attendees.length,
        attendees: r.tbm_attendees
          .map((t) => ({ id: Number(t.workers.id), uid: t.workers.uid, name: t.workers.name }))
          .sort((x, y) => natural(x.name, y.name)),
        attachments_count: a.all,
        photo_count: a.photos,
        deleted_at: iso(r.deleted_at),
        deletion_reason: r.deletion_reason,
      };
    });
  }

  // ---------- reading ----------

  async list(user: AreaUser, rawQuery: Row, path: string): Promise<Paginated<Json>> {
    const { filters, page, perPage, query } = await this.filters(rawQuery);
    const where = await this.where(user, filters);
    // @area-scope-exempt: `where` comes from this.where(), which ANDs the area scope into every list
    const total = await this.prisma.db.tbm_sessions.count({ where });
    const rows = await this.prisma.db.tbm_sessions.findMany({
      where,
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
      include: INCLUDE,
    });
    return paginate({ items: await this.present(rows), total, page, perPage, path, query });
  }

  private async findRecord(user: AreaUser, id: number | bigint, withTrashed: boolean): Promise<SessionRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.tbm_sessions.findFirst({
            where: { ...(withTrashed ? WITH_TRASHED : {}), AND: [{ id: key }, await this.areas.visibleTo(user)] },
            include: INCLUDE,
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  /** The owner can open a deleted session (trashed view); a viewer gets 404. */
  async show(user: AreaUser, id: number): Promise<Json> {
    return (await this.present([await this.findRecord(user, id, user.role === ROLE_OWNER)]))[0];
  }

  /** Sessions in the period, average attendees per session and unique topics (same filters as the list). */
  async summary(user: AreaUser, rawQuery: Row): Promise<Json> {
    const { filters } = await this.filters(rawQuery);
    const where = await this.where(user, filters);
    // @area-scope-exempt: `where` carries the area scope (this.where -> visibleTo)
    const sessions = await this.prisma.db.tbm_sessions.findMany({ where, select: { id: true, topic: true } });
    const attendances =
      sessions.length === 0
        ? 0
        : await this.prisma.db.tbm_attendees.count({ where: { tbm_session_id: { in: sessions.map((s) => s.id) } } });
    return {
      sessions: sessions.length,
      average_attendees: sessions.length === 0 ? 0 : round1(attendances / sessions.length),
      unique_topics: new Set(sessions.map((s) => s.topic.trim().toLowerCase())).size,
    };
  }

  /** Active workers of an area for the attendee picker. */
  async options(user: AreaUser, rawQuery: Row): Promise<Json[]> {
    const query = normalizeQuery(rawQuery) as Row;
    normaliseIntegers(query, ['area_id']);
    await validate(query, { area_id: ['required', 'integer', 'min:1'] });
    const areaId = toBigIntId(query.area_id);
    await this.areas.authorize(user, areaId); // 403
    // @area-scope-exempt: the area was authorised just above
    const workers = await this.prisma.db.workers.findMany({
      where: { area_id: areaId as bigint, status: 'Active' },
      select: { id: true, uid: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return workers.map((w) => ({ id: Number(w.id), uid: w.uid, name: w.name }));
  }

  /** The same topic (trimmed, case-insensitive) in the same area within `tbm_repeat_days` before (or on) the date. */
  private async repeated(
    tx: Pick<PrismaService['db'], 'tbm_sessions'>,
    areaId: bigint,
    topic: string,
    date: string,
    excludeId: bigint | null,
  ): Promise<{ repeated: boolean; last_date: string | null; days_ago: number | null; session_number: string | null }> {
    const limit = (await this.settings.all()).tbm_repeat_days;
    const since = new Date(Date.parse(`${date}T00:00:00Z`) - limit * 86_400_000);
    // @area-scope-exempt: the area was authorised by the caller
    const candidates = await tx.tbm_sessions.findMany({
      where: {
        area_id: areaId,
        date: { lte: new Date(`${date}T00:00:00Z`), gte: since },
        ...(excludeId === null ? {} : { id: { not: excludeId } }),
      },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      select: { number: true, date: true, topic: true },
    });
    const wanted = topic.trim().toLowerCase();
    const last = candidates.find((c) => c.topic.trim().toLowerCase() === wanted);
    return {
      repeated: last !== undefined,
      last_date: last ? ymd(last.date) : null,
      days_ago: last ? days(ymd(last.date) as string, date) : null,
      session_number: last?.number ?? null,
    };
  }

  /** `GET /tbm-sessions/repeat-check`: NOT wrapped in `data` (Laravel returns the bare array). */
  async repeatCheck(user: AreaUser, rawQuery: Row): Promise<Json> {
    const query = normalizeQuery(rawQuery) as Row;
    normaliseIntegers(query, ['area_id', 'exclude_id']);
    await validate(query, {
      area_id: ['required', 'integer', 'min:1'],
      topic: ['required', 'string', 'max:200'],
      date: ['required', dateYmd(), onOrAfter('2000-01-01')],
      exclude_id: ['nullable', 'integer', 'min:1'],
    });
    const areaId = toBigIntId(query.area_id);
    await this.areas.authorize(user, areaId); // 403
    const exclude = query.exclude_id == null ? null : toBigIntId(query.exclude_id);
    return this.repeated(this.prisma.db, areaId as bigint, query.topic as string, query.date as string, exclude);
  }

  /** Monthly recap of one area: the sessions of the month and the attendance matrix. NOT wrapped in `data`. */
  async recap(user: AreaUser, rawQuery: Row): Promise<Json> {
    const query = normalizeQuery(rawQuery) as Row;
    normaliseIntegers(query, ['area_id']);
    await validate(query, {
      area_id: ['required', 'integer', 'min:1'],
      month: ['required', dateYm(), regex(/^20[0-9]{2}-(0[1-9]|1[0-2])$/)],
    });
    const areaId = toBigIntId(query.area_id) as bigint;
    await this.areas.authorize(user, areaId); // 403
    const bounds = this.clock.monthBounds(query.month as string);
    const start = new Date(`${bounds.first}T00:00:00Z`);
    const end = new Date(`${bounds.last}T00:00:00Z`);

    const sessions = await this.prisma.db.tbm_sessions.findMany({
      where: await this.areas.scopedWhere(user, { area_id: areaId, date: { gte: start, lte: end } }),
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      select: { id: true, number: true, date: true, topic: true, facilitator: true },
    });
    const ids = sessions.map((s) => s.id);
    const attendees = ids.length === 0 ? [] : await this.prisma.db.tbm_attendees.findMany({ where: { tbm_session_id: { in: ids } } });
    const photoGroups =
      ids.length === 0
        ? []
        : await this.prisma.db.attachments.groupBy({
            by: ['attachable_id'],
            where: { attachable_type: TBM_SESSION_MORPH, attachable_id: { in: ids }, kind: 'photo' },
            _count: { _all: true },
          });
    const photos = new Map(photoGroups.map((g) => [String(g.attachable_id), g._count._all]));
    const marks = new Map<string, Set<string>>();
    for (const a of attendees) marks.set(String(a.worker_id), (marks.get(String(a.worker_id)) ?? new Set()).add(String(a.tbm_session_id)));

    // Roster: Active workers employed in the month, plus anybody who attended.
    // @area-scope-exempt: the area was authorised just above
    const workers = await this.prisma.db.workers.findMany({
      where: {
        area_id: areaId,
        OR: [
          { status: 'Active', join_date: { lte: end }, OR: [{ end_date: null }, { end_date: { gte: start } }] },
          { id: { in: [...marks.keys()].map((k) => BigInt(k)) } },
        ],
      },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const count = sessions.length;
    const matrix = workers.map((worker) => {
      const attended = marks.get(String(worker.id)) ?? new Set<string>();
      const flags = sessions.map((s) => attended.has(String(s.id)));
      const total = flags.filter(Boolean).length;
      return {
        id: Number(worker.id),
        name: worker.name,
        attended: total,
        percent: count === 0 ? 0 : Math.round((total / count) * 100),
        marks: flags,
      };
    });
    const attendanceCount = (id: bigint) => attendees.filter((a) => a.tbm_session_id === id).length;
    const attendances = sessions.reduce((total, s) => total + attendanceCount(s.id), 0);
    return {
      rows: sessions.map((s) => ({
        id: Number(s.id),
        number: s.number,
        date: ymd(s.date),
        topic: s.topic,
        facilitator: s.facilitator,
        attendee_count: attendanceCount(s.id),
        photo_count: photos.get(String(s.id)) ?? 0,
      })),
      matrix: { workers: matrix, sessions: sessions.map((s) => ({ id: Number(s.id), number: s.number, date: ymd(s.date) })) },
      totals: {
        sessions: count,
        attendances,
        average_attendees: count === 0 ? 0 : round1(attendances / count),
        unique_topics: new Set(sessions.map((s) => s.topic.trim().toLowerCase())).size,
        photos: sessions.reduce((total, s) => total + (photos.get(String(s.id)) ?? 0), 0),
      },
    };
  }

  // ---------- writing ----------

  /** `TbmSessionRequest` rules with their messages. */
  private async validated(body: unknown): Promise<TbmInput> {
    const input: Input = asInput(body);
    normaliseIntegers(input, ['area_id']);
    const errors = await check(
      input,
      {
        area_id: ['required', 'integer', 'min:1'],
        date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
        topic: ['required', 'string', 'max:200', regex(/\S/)],
        facilitator: ['required', 'string', 'max:150', regex(/\S/)],
        summary: ['nullable', 'string', 'max:5000'],
        attendee_ids: ['required', 'array', list(), 'min:1', 'max:200'],
        'attendee_ids.*': ['required', 'integer', 'distinct', 'min:1'],
        confirm_repeat: ['sometimes', 'nullable', 'boolean'],
      },
      {
        'date.before_or_equal': 'The date cannot be in the future.',
        'attendee_ids.required': 'Choose at least one attendee.',
        'attendee_ids.min': 'Choose at least one attendee.',
        'topic.regex': 'Enter the topic.',
        'facilitator.regex': 'Enter the facilitator.',
      },
    );
    if (Object.keys(errors).length > 0) throw validationException(errors);
    return {
      area_id: BigInt(input.area_id as number | string),
      date: input.date as string,
      topic: input.topic as string,
      facilitator: input.facilitator as string,
      summary: (input.summary as string | null | undefined) ?? null,
      attendee_ids: (input.attendee_ids as (string | number)[]).map((v) => BigInt(v)),
      confirm_repeat: boolInput(input.confirm_repeat, false),
    };
  }

  async create(user: AreaUser, body: unknown): Promise<Json> {
    const input = await this.validated(body);
    return this.show(user, Number(await this.save(user, input, null)));
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = await this.validated(body); // the FormRequest answers first (422), then the scoped lookup (404)
    await this.save(user, input, id);
    return this.show(user, id);
  }

  /**
   * `TbmService::save`: ONE transaction under a per-area advisory lock. New attendees must be Active workers of the area (people
   * already on the session stay valid), a repeated topic needs `confirm_repeat`, dropped attendees are soft deleted and a
   * re-added one is restored, so every change shows in the history.
   */
  private async save(user: AreaUser, input: TbmInput, existingId: number | null): Promise<bigint> {
    return this.prisma.db.$transaction(
      async (tx) => {
        await this.areas.authorize(user, input.area_id); // 403
        // Serialise saves of one area (transaction-level lock; fine with PgBouncer).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TBM_LOCK_NAMESPACE}::int, ${Number(input.area_id)}::int)`;
        let session: Row | null = null;
        if (existingId !== null) {
          const key = toBigIntId(existingId);
          if (key === null) throw this.notFound(existingId);
          // @area-scope-exempt: row lock only; the row is re-read through the area scope right after
          await tx.$queryRaw`SELECT id FROM tbm_sessions WHERE id = ${key} FOR UPDATE`;
          session = await tx.tbm_sessions.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
          if (!session) throw this.notFound(existingId);
        }
        if (session && session.area_id !== input.area_id) throw validationException({ area_id: ['The original session area is fixed.'] });
        if (!session && (await tx.areas.count({ where: { id: input.area_id, is_active: true } })) === 0) {
          throw validationException({ area_id: ['Choose an active area.'] });
        }

        const topic = input.topic.trim();
        const attendeeIds = [...new Map(input.attendee_ids.map((v) => [String(v), v])).values()];
        const currentRows = session ? await tx.tbm_attendees.findMany({ where: { tbm_session_id: session.id as bigint } }) : [];
        const current = new Set(currentRows.map((r) => String(r.worker_id)));

        // People already on the session stay valid even if they resigned since; only new picks must be Active workers of the area.
        const fresh = attendeeIds.filter((w) => !current.has(String(w)));
        if (fresh.length > 0) {
          // @area-scope-exempt: the area was authorised above
          const active = await tx.workers.count({ where: { area_id: input.area_id, status: 'Active', id: { in: fresh } } });
          if (active !== fresh.length)
            throw validationException({ attendee_ids: ['Choose attendees from the active workers of this area.'] });
        }
        // A saved session whose topic and date did not change is not asked again.
        const unchanged =
          session !== null && (session.topic as string).trim().toLowerCase() === topic.toLowerCase() && ymd(session.date) === input.date;
        if (!unchanged && !input.confirm_repeat) {
          const repeat = await this.repeated(tx, input.area_id, topic, input.date, session ? (session.id as bigint) : null);
          if (repeat.repeated) {
            throw validationException({
              confirm_repeat: [
                `This topic was already used in this area on ${dMY(repeat.last_date as string)} (${repeat.session_number}, ${repeat.days_ago} days ago). Confirm to repeat it.`,
              ],
            });
          }
        }

        const summary = input.summary !== null && input.summary.trim() !== '' ? input.summary.trim() : null;
        const data: Row = {
          area_id: input.area_id,
          date: new Date(`${input.date}T00:00:00Z`),
          topic,
          facilitator: input.facilitator.trim(),
          summary,
        };
        let id: bigint;
        if (session) {
          id = session.id as bigint;
          await tx.tbm_sessions.modify(id, data);
        } else {
          const number = await this.numbers.next('TBM', Number(input.date.slice(0, 4)), tx as unknown as Prisma.TransactionClient);
          id = (await tx.tbm_sessions.store({ ...data, number })).id as bigint;
        }
        await this.syncAttendees(tx, id, attendeeIds);
        return id;
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
  }

  /** Add the new attendees (restoring a removed row) and soft delete the dropped ones, so every change is in the history. */
  private async syncAttendees(tx: Tx, sessionId: bigint, workerIds: bigint[]): Promise<void> {
    const rows = await tx.tbm_attendees.findMany({ where: { ...WITH_TRASHED, tbm_session_id: sessionId }, orderBy: { id: 'asc' } });
    const byWorker = new Map(rows.map((r) => [String(r.worker_id), r]));
    const wanted = new Set(workerIds.map(String));
    for (const row of rows) if (!wanted.has(String(row.worker_id)) && row.deleted_at === null) await tx.tbm_attendees.trash(row.id);
    for (const workerId of workerIds) {
      const row = byWorker.get(String(workerId));
      if (!row) await tx.tbm_attendees.store({ tbm_session_id: sessionId, worker_id: workerId });
      else if (row.deleted_at !== null) await tx.tbm_attendees.restore(row.id);
    }
  }

  private async reason(body: unknown): Promise<string> {
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Row) : {};
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    return input.reason as string;
  }

  async destroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM tbm_sessions WHERE id = ${key} FOR UPDATE`;
      const row = await tx.tbm_sessions.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!row) throw this.notFound(id);
      await tx.tbm_sessions.modify(key, { deletion_reason: reason });
      await tx.tbm_sessions.trash(key);
    });
  }

  async restore(user: AreaUser, id: number): Promise<Json> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM tbm_sessions WHERE id = ${key} FOR UPDATE`;
      const row = await tx.tbm_sessions.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
      if (!row) throw this.notFound(id);
      if (row.deleted_at !== null) {
        await tx.tbm_sessions.modify(key, { deletion_reason: null }, { trashed: true });
        await tx.tbm_sessions.restore(key);
      }
    });
    return this.show(user, id);
  }

  /** Permanent delete of an already soft-deleted session (reason required; attendees go with it, files after the row). */
  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const reason = await this.reason(body);
    const row = await this.findRecord(user, id, true);
    if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);
    try {
      // @area-scope-exempt: `row` was resolved through findRecord(), i.e. the user's areas
      await this.prisma.db.$transaction((tx) => tx.tbm_sessions.forceDelete(row.id, reason));
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
      throw error;
    }
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'tbm_sessions', id, reason }));
    await this.attachments.purgeFor(TBM_SESSION_MORPH, row.id);
  }
}
