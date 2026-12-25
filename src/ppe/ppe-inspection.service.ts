import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { parseYmd } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, ymd } from '../master/master.casts';
import { conflict } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import type { AttachableTx } from '../attachments/attachable.registry';
import { escapeLike } from './ppe-stock.logic';
import type { CellInput, InspectionFilters, StartInput } from './ppe-inspection.request';
import { INSPECTION_COMPLETED, INSPECTION_DRAFT, MATRIX_MAX_CELLS, PPE_INSPECTION_RESULT_MORPH } from './ppe.constants';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;
const n = (value: unknown): number => Number(value);

export interface PageMeta {
  current_page: number;
  last_page: number;
  per_page: number;
  total: number;
  from: number | null;
  to: number | null;
}
/** The compact `meta` of the PPE inspection lists (no `links`, unlike the standard paginator). */
export function pageMeta(page: number, perPage: number, total: number, count: number): PageMeta {
  const from = count > 0 ? (page - 1) * perPage + 1 : null;
  return {
    current_page: page,
    last_page: Math.max(Math.ceil(total / perPage), 1),
    per_page: perPage,
    total,
    from,
    to: from === null ? null : from + count - 1,
  };
}

const READ_ONLY = 'Completed inspection is read-only. Reopen it first.';
type InspectionRow = Prisma.ppe_inspectionsGetPayload<{ include: { areas: { select: { id: true; name: true } } } }>;

/** First / last day of a `YYYY-MM` period (UTC midnight, like a `date` column). */
function monthBounds(period: string): { start: Date; end: Date } {
  const [y, m] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 0)) };
}
const previousPeriod = (period: string): string => {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/**
 * PPE suitability inspections (Laravel `PpeInspectionService`): one monthly matrix per area (workers x criteria), a draft that
 * is filled cell by cell with an optimistic `version`, then completed (read-only) or reopened with a reason. Every path is
 * area scoped (a foreign inspection is a 404); every mutation takes the inspection row lock, so Complete / Reopen / a cell save
 * / an attachment write on a cell cannot interleave.
 */
@Injectable()
export class PpeInspectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
  ) {}

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [App\\Models\\PpeInspection] ${String(id)}`);
  }

  // ---------- list ----------

  private async listWhere(user: AreaUser, filters: InspectionFilters): Promise<Prisma.ppe_inspectionsWhereInput> {
    const and: Prisma.ppe_inspectionsWhereInput[] = [await this.areas.visibleTo(user)];
    const id = (value: unknown) => (value === undefined || value === null ? undefined : toBigIntId(value));
    const area = id(filters.area_id);
    if (area === null) and.push({ id: { in: [] } });
    else if (area !== undefined) and.push({ area_id: area });
    if (filters.period) and.push({ period: filters.period });
    if (filters.status) and.push({ status: filters.status });
    const inspection = id(filters.inspection_id);
    if (inspection === null) and.push({ id: { in: [] } });
    else if (inspection !== undefined) and.push({ id: inspection });
    if (filters.month_from) and.push({ period: { gte: filters.month_from } });
    if (filters.month_to) and.push({ period: { lte: filters.month_to } });
    return { AND: and };
  }

  /** `summary()` of a page of inspections: counts come from two grouped queries, never one per row. */
  private async summaries(rows: InspectionRow[]): Promise<Json[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [cells, workers, users] = await Promise.all([
      this.prisma.db.ppe_inspection_results.groupBy({
        by: ['ppe_inspection_id', 'result'],
        where: { ppe_inspection_id: { in: ids } },
        _count: { _all: true },
      }),
      this.prisma.db.ppe_inspection_workers.groupBy({
        by: ['ppe_inspection_id'],
        where: { ppe_inspection_id: { in: ids } },
        _count: { _all: true },
      }),
      this.inspectorNames(rows),
    ]);
    const counts = new Map<string, { cells: number; empty: number; unfit: number; followUp: number }>();
    for (const g of cells) {
      const key = String(g.ppe_inspection_id);
      const c = counts.get(key) ?? { cells: 0, empty: 0, unfit: 0, followUp: 0 };
      c.cells += g._count._all;
      if (g.result === null) c.empty += g._count._all;
      if (g.result === 'X') c.unfit += g._count._all;
      if (g.result === 'TL') c.followUp += g._count._all;
      counts.set(key, c);
    }
    const workerCounts = new Map(workers.map((w) => [String(w.ppe_inspection_id), w._count._all]));
    return rows.map((r) => {
      const c = counts.get(String(r.id)) ?? { cells: 0, empty: 0, unfit: 0, followUp: 0 };
      const inspectorName = r.inspector_id === null ? undefined : users.get(Number(r.inspector_id));
      return {
        id: n(r.id),
        area_id: n(r.area_id),
        area: { id: n(r.area_id), name: r.areas.name },
        period: r.period,
        date: ymd(r.date),
        inspector: r.inspector_id === null || inspectorName === undefined ? null : { id: n(r.inspector_id), name: inspectorName },
        status: r.status,
        workers_count: workerCounts.get(String(r.id)) ?? 0,
        cells_count: c.cells,
        empty_count: c.empty,
        unfit_count: c.unfit,
        follow_up_count: c.followUp,
        updated_at: iso(r.updated_at),
        completed_at: iso(r.completed_at),
        reopen_reason: r.reopen_reason,
      };
    });
  }

  /** Blameable inspector (withTrashed): read through the raw client so a deactivated user keeps their name. */
  private async inspectorNames(rows: InspectionRow[]): Promise<Map<number, string>> {
    const ids = [...new Set(rows.map((r) => (r.inspector_id === null ? null : Number(r.inspector_id))))].filter(
      (v): v is number => v !== null && v <= 2_147_483_647,
    );
    const users =
      ids.length === 0 ? [] : await this.prisma.auth_user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  async list(user: AreaUser, filters: InspectionFilters, page: number, perPage: number): Promise<{ data: Json[]; meta: PageMeta }> {
    const where = await this.listWhere(user, filters);
    // @area-scope-exempt: `where` comes from listWhere(), which ANDs the area scope
    const total = await this.prisma.db.ppe_inspections.count({ where });
    const rows = await this.prisma.db.ppe_inspections.findMany({
      where,
      include: { areas: { select: { id: true, name: true } } },
      orderBy: [{ period: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
    });
    return { data: await this.summaries(rows), meta: pageMeta(page, perPage, total, rows.length) };
  }

  /** Dashboard (M9): of the given areas (already scoped by the caller), those without a Completed inspection for the month. */
  async areasNotCompleted(areaIds: bigint[], period: string): Promise<bigint[]> {
    // @area-scope-exempt: the caller passes area ids it already scoped to the user
    const done =
      areaIds.length === 0
        ? []
        : await this.prisma.db.ppe_inspections.findMany({
            where: { area_id: { in: areaIds }, period, status: INSPECTION_COMPLETED },
            select: { area_id: true },
          });
    const doneIds = new Set(done.map((d) => String(d.area_id)));
    return areaIds.filter((id) => !doneIds.has(String(id)));
  }

  // ---------- start ----------

  /**
   * `start`: one inspection per area and month, also under simultaneous create requests (the area row lock). The roster
   * (workers employed in the month) and criteria are SNAPSHOT into the matrix, so later master-data edits do not change a
   * month already started. Calling it again for the same area / month returns the existing matrix.
   */
  async start(user: AreaUser, input: StartInput): Promise<bigint> {
    return this.prisma.db.$transaction(
      async (tx) => {
        const areaId = toBigIntId(input.area_id);
        if (areaId === null) throw new NotFoundException();
        const locked = await tx.$queryRaw<
          { id: bigint }[]
        >`SELECT id FROM areas WHERE id = ${areaId} AND is_active = TRUE AND deleted_at IS NULL FOR UPDATE`;
        if (locked.length === 0) throw new NotFoundException(`No query results for model [App\\Models\\Area] ${String(input.area_id)}`);
        await this.areas.authorize(user, areaId);
        // @area-scope-exempt: the area was authorized for this user just above
        const existing = await tx.ppe_inspections.findFirst({ where: { area_id: areaId, period: input.period }, select: { id: true } });
        if (existing) return existing.id;

        const { start, end } = monthBounds(input.period);
        const workers = await tx.workers.findMany({
          // @area-scope-exempt: the area was authorized for this user just above
          where: { area_id: areaId, join_date: { lte: end }, OR: [{ end_date: { gte: start } }, { end_date: null, status: 'Active' }] },
          orderBy: { name: 'asc' },
          select: { id: true, name: true, uid: true },
        });
        const criteria = await tx.ppe_criteria.findMany({
          where: { ppe_check_types: { deleted_at: null } },
          orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
          include: { ppe_check_types: { select: { name: true } } },
        });
        if (workers.length === 0 || criteria.length === 0) {
          throw validationException({ area_id: ['No eligible workers or PPE criteria. Check master data for this month.'] });
        }
        if (workers.length * criteria.length > MATRIX_MAX_CELLS) {
          throw validationException({ area_id: ['This matrix exceeds 30,000 cells. Reduce the roster or criteria.'] });
        }

        const inspection = await tx.ppe_inspections.store({
          area_id: areaId,
          period: input.period,
          date: parseYmd(input.date),
          status: INSPECTION_DRAFT,
          inspector_id: BigInt(user.id),
        });
        const inspectionId = inspection.id as bigint;
        const now = this.clock.nowSeconds();
        await tx.ppe_inspection_workers.createMany({
          data: workers.map((w) => ({
            ppe_inspection_id: inspectionId,
            worker_id: w.id,
            name: w.name,
            uid: w.uid,
            created_at: now,
            updated_at: now,
          })),
        });

        // criteria-major, workers-minor (the order of the Laravel insert); raw, set-based, no per-cell audit rows
        const rows = criteria.flatMap((c) => workers.map((w) => ({ w: w.id, c })));
        const userId = BigInt(user.id);
        for (let i = 0; i < rows.length; i += 2000) {
          const chunk = rows.slice(i, i + 2000);
          await tx.$executeRaw`INSERT INTO ppe_inspection_results (ppe_inspection_id, worker_id, ppe_check_type_id, ppe_criterion_id, type_name, criterion_text, sort_order, created_at, updated_at, created_by, updated_by)
            SELECT ${inspectionId}, u.worker_id, u.type_id, u.criterion_id, u.type_name, u.criterion_text, u.sort_order, ${now}::timestamp, ${now}::timestamp, ${userId}, ${userId}
            FROM unnest(${chunk.map((r) => r.w)}::bigint[], ${chunk.map((r) => r.c.ppe_check_type_id)}::bigint[], ${chunk.map((r) => r.c.id)}::bigint[],
              ${chunk.map((r) => r.c.ppe_check_types.name)}::text[], ${chunk.map((r) => r.c.text)}::text[], ${chunk.map((r) => r.c.sort_order)}::int[])
              AS u(worker_id, type_id, criterion_id, type_name, criterion_text, sort_order)`;
        }
        return inspectionId;
      },
      { timeout: 60_000, maxWait: 15_000 },
    );
  }

  // ---------- matrix ----------

  private async findVisible(user: AreaUser, id: number | bigint): Promise<InspectionRow> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await this.prisma.db.ppe_inspections.findFirst({
            where: await this.areas.scopedWhere(user, { id: key }),
            include: { areas: { select: { id: true, name: true } } },
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  /** `cell()`: a result row as the API shows it. `photos` = non-deleted attachments of any kind. */
  private cell(
    r: {
      id: bigint;
      worker_id: bigint;
      ppe_check_type_id: bigint;
      ppe_criterion_id: bigint;
      type_name: string;
      criterion_text: string;
      sort_order: number;
      result: string | null;
      note: string | null;
      version: number;
    },
    photos: number,
  ): Json {
    return {
      id: n(r.id),
      worker_id: n(r.worker_id),
      ppe_check_type_id: n(r.ppe_check_type_id),
      ppe_criterion_id: n(r.ppe_criterion_id),
      type_name: r.type_name,
      criterion_text: r.criterion_text,
      sort_order: r.sort_order,
      result: r.result,
      note: r.note,
      version: r.version,
      photos_count: photos,
    };
  }

  private async photoCounts(inspectionId: bigint, resultId?: bigint): Promise<Map<string, number>> {
    // @area-scope-exempt: counts of attachments of cells of an inspection the caller already resolved through the area scope
    const rows = await this.prisma.$queryRaw<{ id: bigint; n: bigint }[]>(
      Prisma.sql`SELECT a.attachable_id AS id, COUNT(*) AS n FROM attachments a JOIN ppe_inspection_results r ON r.id = a.attachable_id
        WHERE a.attachable_type = ${PPE_INSPECTION_RESULT_MORPH} AND a.deleted_at IS NULL AND r.deleted_at IS NULL AND r.ppe_inspection_id = ${inspectionId}
        ${resultId === undefined ? Prisma.empty : Prisma.sql`AND r.id = ${resultId}`} GROUP BY a.attachable_id`,
    );
    return new Map(rows.map((r) => [String(r.id), n(r.n)]));
  }

  /** `matrix()`: the summary, the roster snapshot, the check types and every cell (with `previous_result` when comparing). */
  async matrix(user: AreaUser, id: number | bigint, compare = false): Promise<Json> {
    const inspection = await this.findVisible(user, id);
    const [summary] = await this.summaries([inspection]);
    const previous = compare ? await this.previous(user, inspection) : null;
    const old = new Map<string, string | null>();
    if (previous) {
      const rows = await this.prisma.db.ppe_inspection_results.findMany({
        where: { ppe_inspection_id: previous.id },
        select: { ppe_criterion_id: true, worker_id: true, result: true },
      });
      rows.forEach((r) => old.set(`${r.ppe_criterion_id}:${r.worker_id}`, r.result));
    }
    const [cells, workers, photos] = await Promise.all([
      this.prisma.db.ppe_inspection_results.findMany({
        where: { ppe_inspection_id: inspection.id },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.db.ppe_inspection_workers.findMany({
        where: { ppe_inspection_id: inspection.id },
        orderBy: [{ name: 'asc' }, { worker_id: 'asc' }],
      }),
      this.photoCounts(inspection.id),
    ]);
    const types = new Map<string, { id: number; name: string }>();
    for (const c of cells)
      if (!types.has(String(c.ppe_check_type_id)))
        types.set(String(c.ppe_check_type_id), { id: n(c.ppe_check_type_id), name: c.type_name });
    return {
      ...summary,
      workers: workers.map((w) => ({ id: n(w.worker_id), name: w.name, uid: w.uid })),
      types: [...types.values()],
      cells: cells.map((c) => ({
        ...this.cell(c, photos.get(String(c.id)) ?? 0),
        previous_result: old.get(`${c.ppe_criterion_id}:${c.worker_id}`) ?? null,
      })),
      previous: previous ? { id: n(previous.id), period: previous.period } : null,
    };
  }

  private async previous(user: AreaUser, inspection: InspectionRow): Promise<{ id: bigint; period: string } | null> {
    return this.prisma.db.ppe_inspections.findFirst({
      where: await this.areas.scopedWhere(user, { area_id: inspection.area_id, period: previousPeriod(inspection.period) }),
      select: { id: true, period: true },
    });
  }

  // ---------- editing ----------

  /**
   * Lock the (visible) inspection row and require a Draft, inside the caller's transaction. Exported for the cell-photo
   * attachment writes (`AttachmentsService` hook), which share this lock with Complete / Reopen (Laravel `mutate`).
   */
  async lockDraft(tx: AttachableTx, user: AreaUser, id: number | bigint): Promise<InspectionRow> {
    const key = toBigIntId(id);
    if (key === null) throw this.notFound(id);
    // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
    await tx.$queryRaw`SELECT id FROM ppe_inspections WHERE id = ${key} FOR UPDATE`;
    const row = await tx.ppe_inspections.findFirst({
      where: await this.areas.scopedWhere(user, { id: key }),
      include: { areas: { select: { id: true, name: true } } },
    });
    if (!row) throw this.notFound(id);
    if (row.status !== INSPECTION_DRAFT) throw conflict(READ_ONLY);
    return row;
  }

  /** `edit()`: transaction + inspection row lock + Draft check, then the callback. */
  private edit<T>(user: AreaUser, id: number, work: (tx: AttachableTx, inspection: InspectionRow) => Promise<T>): Promise<T> {
    return this.prisma.db.$transaction(async (tx) => work(tx, await this.lockDraft(tx, user, id)), { timeout: 60_000, maxWait: 15_000 });
  }

  /** `$i->touch()`: updated_at / updated_by of the inspection (no audit row: only timestamps change). */
  private async touch(tx: AttachableTx, inspectionId: bigint, userId: number): Promise<void> {
    const now = this.clock.nowSeconds();
    // @area-scope-exempt: the inspection was locked through the area scope in edit()
    await tx.$executeRaw`UPDATE ppe_inspections SET updated_at = ${now}::timestamp, updated_by = ${BigInt(userId)} WHERE id = ${inspectionId}`;
  }

  async updateCell(user: AreaUser, id: number, cellId: number, data: CellInput): Promise<Json> {
    return this.edit(user, id, async (tx, inspection) => {
      const key = toBigIntId(cellId);
      const cell =
        key === null ? null : await tx.ppe_inspection_results.findFirst({ where: { id: key, ppe_inspection_id: inspection.id } });
      if (!cell) throw new NotFoundException(`No query results for model [${PPE_INSPECTION_RESULT_MORPH}] ${String(cellId)}`);
      if (cell.version !== data.version) throw conflict('This cell changed. Reload the matrix before saving again.');
      const saved =
        (await tx.ppe_inspection_results.modify(cell.id, { result: data.result, note: data.note, version: cell.version + 1 })) ?? cell;
      await this.touch(tx, inspection.id, user.id);
      const photos = await this.photoCounts(inspection.id, cell.id);
      return this.cell(saved as typeof cell, photos.get(String(cell.id)) ?? 0);
    });
  }

  /** "All good" for one worker and PPE type: fills the blank cells only; an explicit Unfit / follow-up / N/A / Good survives. */
  async allGood(user: AreaUser, id: number, workerId: bigint, typeId: bigint): Promise<void> {
    await this.edit(user, id, async (tx, inspection) => {
      const cells = await tx.ppe_inspection_results.findMany({
        where: { ppe_inspection_id: inspection.id, worker_id: workerId, ppe_check_type_id: typeId },
        orderBy: { id: 'asc' },
      });
      if (cells.length === 0) throw new NotFoundException();
      for (const c of cells) {
        if (c.result === null) await tx.ppe_inspection_results.modify(c.id, { result: 'OK', version: c.version + 1 });
      }
      await this.touch(tx, inspection.id, user.id);
    });
  }

  /**
   * Complete (K104): every cell needs a result, and an Unfit / Needs follow-up cell needs a condition & action note. A refusal
   * names the cells (`errors.cells` = readable lines, `pending_cells` = what to fix).
   */
  async complete(user: AreaUser, id: number): Promise<void> {
    await this.edit(user, id, async (tx, inspection) => {
      // @area-scope-exempt: cells of an inspection locked through the area scope in edit()
      const pending = await tx.$queryRaw<
        { id: bigint; worker_id: bigint; type_name: string; criterion_text: string; result: string | null }[]
      >`
        SELECT id, worker_id, type_name, criterion_text, result FROM ppe_inspection_results
        WHERE ppe_inspection_id = ${inspection.id} AND deleted_at IS NULL
          AND (result IS NULL OR (result IN ('X', 'TL') AND NULLIF(BTRIM(COALESCE(note, '')), '') IS NULL))
        ORDER BY sort_order, id`;
      if (pending.length > 0) await this.rejectComplete(tx, inspection, pending);
      if ((await tx.ppe_inspection_results.count({ where: { ppe_inspection_id: inspection.id } })) === 0) {
        throw new HttpException({ message: 'The matrix has no cells.' }, 422);
      }
      await tx.ppe_inspections.modify(inspection.id, { status: INSPECTION_COMPLETED, completed_at: this.clock.nowSeconds() });
    });
  }

  private async rejectComplete(
    tx: AttachableTx,
    inspection: InspectionRow,
    pending: { id: bigint; worker_id: bigint; type_name: string; criterion_text: string; result: string | null }[],
  ): Promise<never> {
    const workers = await tx.ppe_inspection_workers.findMany({
      where: { ppe_inspection_id: inspection.id },
      select: { worker_id: true, name: true },
    });
    const names = new Map(workers.map((w) => [String(w.worker_id), w.name]));
    type P = (typeof pending)[number];
    const label = (r: P) => `${names.get(String(r.worker_id)) ?? `Worker #${r.worker_id}`} / ${r.type_name} / ${r.criterion_text}`;
    const list = (rows: P[]) => rows.slice(0, 10).map(label).join('; ') + (rows.length > 10 ? `; and ${rows.length - 10} more` : '');
    const noResult = pending.filter((r) => r.result === null);
    const noNote = pending.filter((r) => r.result !== null);
    const lines: string[] = [];
    if (noResult.length > 0)
      lines.push(`${noResult.length} ${noResult.length === 1 ? 'cell has' : 'cells have'} no result: ${list(noResult)}.`);
    if (noNote.length > 0) {
      lines.push(
        `${noNote.length} Unfit / Needs follow-up ${noNote.length === 1 ? 'cell needs' : 'cells need'} a condition & action note: ${list(noNote)}.`,
      );
    }
    throw new HttpException(
      {
        message: `The inspection cannot be completed yet. ${lines.join(' ')}`,
        errors: { cells: lines },
        pending_cells: pending.slice(0, 2000).map((r) => ({
          id: n(r.id),
          worker_id: n(r.worker_id),
          worker: names.get(String(r.worker_id)) ?? null,
          type: r.type_name,
          criterion: r.criterion_text,
          missing: r.result === null ? 'result' : 'note',
        })),
      },
      422,
    );
  }

  async reopen(user: AreaUser, id: number, reason: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      // @area-scope-exempt: row lock only; the row is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM ppe_inspections WHERE id = ${key} FOR UPDATE`;
      const row = await tx.ppe_inspections.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
      if (!row) throw this.notFound(id);
      if (row.status !== INSPECTION_COMPLETED) throw conflict('Only a completed inspection can be reopened.');
      await tx.ppe_inspections.modify(key, { status: INSPECTION_DRAFT, completed_at: null, reopen_reason: reason });
    });
  }

  // ---------- results search / options ----------

  /** `GET ppe-inspections/results`: one row per inspection / worker / PPE type with its worst result, aggregated before filtering. */
  async search(user: AreaUser, f: InspectionFilters, page: number, perPage: number): Promise<{ data: Json[]; meta: PageMeta }> {
    const scope = await this.areas.visibleTo(user);
    const where: Prisma.Sql[] = [Prisma.sql`i.deleted_at IS NULL`, Prisma.sql`r.deleted_at IS NULL`];
    if ('area_id' in scope)
      where.push(scope.area_id.in.length > 0 ? Prisma.sql`i.area_id IN (${Prisma.join(scope.area_id.in)})` : Prisma.sql`FALSE`);
    const set = (v: unknown) => v !== undefined && v !== null;
    const idClause = (column: string, value: unknown): Prisma.Sql => {
      const key = toBigIntId(value);
      return key === null ? Prisma.sql`FALSE` : Prisma.sql`${Prisma.raw(column)} = ${key}`;
    };
    if (set(f.area_id)) where.push(idClause('i.area_id', f.area_id));
    if (set(f.period)) where.push(Prisma.sql`i.period = ${f.period}`);
    if (set(f.status)) where.push(Prisma.sql`i.status = ${f.status}`);
    if (set(f.inspection_id)) where.push(idClause('i.id', f.inspection_id));
    if (set(f.worker_id)) where.push(idClause('r.worker_id', f.worker_id));
    if (set(f.ppe_check_type_id)) where.push(idClause('r.ppe_check_type_id', f.ppe_check_type_id));
    if (f.month_from) where.push(Prisma.sql`i.period >= ${f.month_from}`);
    if (f.month_to) where.push(Prisma.sql`i.period <= ${f.month_to}`);
    if (f.search) where.push(Prisma.sql`w.name ILIKE ${`%${escapeLike(f.search)}%`}`);
    const outer =
      f.result === 'bad' ? Prisma.sql`WHERE worst IN ('X', 'TL')` : set(f.result) ? Prisma.sql`WHERE worst = ${f.result}` : Prisma.empty;

    const groups = Prisma.sql`SELECT i.id AS inspection_id, i.area_id, i.period, i.status, w.worker_id, w.name AS worker, w.uid, r.ppe_check_type_id, r.type_name,
        COUNT(*)::integer AS total, COUNT(r.result)::integer AS filled, COUNT(*) FILTER (WHERE r.result = 'OK')::integer AS good,
        COUNT(*) FILTER (WHERE r.result = 'X')::integer AS unfit, COUNT(*) FILTER (WHERE r.result = 'TL')::integer AS follow_up,
        CASE MAX(CASE r.result WHEN 'X' THEN 3 WHEN 'TL' THEN 2 WHEN 'OK' THEN 1 WHEN 'NA' THEN 0 ELSE -1 END)
          WHEN 3 THEN 'X' WHEN 2 THEN 'TL' WHEN 1 THEN 'OK' WHEN 0 THEN 'NA' ELSE 'empty' END AS worst,
        STRING_AGG(r.criterion_text || ': ' || r.note, E'\n' ORDER BY r.sort_order, r.id) FILTER (WHERE NULLIF(r.note, '') IS NOT NULL) AS notes,
        COALESCE(STRING_AGG(r.id::text, ',' ORDER BY r.id) FILTER (WHERE EXISTS (SELECT 1 FROM attachments a WHERE a.attachable_type = ${PPE_INSPECTION_RESULT_MORPH} AND a.attachable_id = r.id AND a.deleted_at IS NULL)), '') AS photo_result_ids
      FROM ppe_inspection_results r JOIN ppe_inspections i ON i.id = r.ppe_inspection_id
      JOIN ppe_inspection_workers w ON w.ppe_inspection_id = i.id AND w.worker_id = r.worker_id
      WHERE ${Prisma.join(where, ' AND ')} GROUP BY i.id, w.worker_id, w.name, w.uid, r.ppe_check_type_id, r.type_name`;
    // @area-scope-exempt: the SQL above is scoped by areas.visibleTo() (the `scope` clause)
    const [count] = await this.prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS n FROM (${groups}) AS g ${outer}`);
    const total = n(count.n);
    // @area-scope-exempt: the SQL above is scoped by areas.visibleTo() (the `scope` clause)
    const rows = await this.prisma.$queryRaw<Row[]>(
      Prisma.sql`SELECT * FROM (${groups}) AS g ${outer} ORDER BY period DESC, worker, type_name, inspection_id, worker_id, ppe_check_type_id
        LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`,
    );
    const data = rows.map((r) => ({
      inspection_id: n(r.inspection_id),
      area_id: n(r.area_id),
      period: r.period,
      status: r.status,
      worker_id: n(r.worker_id),
      worker: r.worker,
      uid: r.uid,
      ppe_check_type_id: n(r.ppe_check_type_id),
      type_name: r.type_name,
      total: r.total,
      filled: r.filled,
      good: r.good,
      unfit: r.unfit,
      follow_up: r.follow_up,
      worst: r.worst,
      notes: r.notes ?? null,
      photo_result_ids: r.photo_result_ids,
    }));
    return { data, meta: pageMeta(page, perPage, total, data.length) };
  }

  /** Filter options for the results page: every worker / PPE type seen in a visible inspection (newest snapshot name wins). */
  async options(user: AreaUser, f: InspectionFilters): Promise<Json> {
    const area = f.area_id === undefined || f.area_id === null ? undefined : toBigIntId(f.area_id);
    const base = await this.areas.scopedWhere(user, area === undefined ? {} : area === null ? { id: { in: [] } } : { area_id: area });
    const ids = (await this.prisma.db.ppe_inspections.findMany({ where: base, select: { id: true } })).map((r) => r.id);
    if (ids.length === 0) return { workers: [], types: [] };
    const workers = await this.prisma.$queryRaw<
      { id: bigint; name: string; uid: string }[]
    >`SELECT DISTINCT ON (worker_id) worker_id AS id, name, uid
      FROM ppe_inspection_workers WHERE ppe_inspection_id = ANY(${ids}::bigint[]) ORDER BY worker_id, ppe_inspection_id DESC`;
    const types = await this.prisma.$queryRaw<
      { id: bigint; name: string }[]
    >`SELECT DISTINCT ON (ppe_check_type_id) ppe_check_type_id AS id, type_name AS name
      FROM ppe_inspection_results WHERE ppe_inspection_id = ANY(${ids}::bigint[]) AND deleted_at IS NULL ORDER BY ppe_check_type_id, ppe_inspection_id DESC`;
    return {
      workers: workers.map((w) => ({ id: n(w.id), name: w.name, uid: w.uid })),
      types: types.map((t) => ({ id: n(t.id), name: t.name })),
    };
  }
}
