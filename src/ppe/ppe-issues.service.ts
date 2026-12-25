import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { boolInput, check, dateYmd, inList, parseYmd, present, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { iso, ymd } from '../master/master.casts';
import { PPE_ISSUE_REASON } from '../master/master-options';
import { asInput } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { PpeStockService, type Tx } from './ppe-stock.service';
import { DUPLICATE_OUT_SECONDS, ISSUE_FINAL_MESSAGE, WORKER_ARCHIVED } from './ppe.constants';
import { onOrAfter, onOrBefore } from './ppe.rules';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;
const n = (value: unknown): number => Number(value);

interface WorkerLike {
  deleted_at: Date | null;
  status: string;
}
/** `PpeIssueService::assertActive`: a resigned / inactive / deleted worker's PPE card is archived (read-only). */
export function assertActive(worker: WorkerLike): void {
  if (worker.deleted_at !== null || worker.status !== 'Active') throw validationException({ worker_id: [WORKER_ARCHIVED] });
}
const sizesOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/**
 * PPE Out (distribution to a worker), Laravel `PpeIssueController` + `PpeIssueService`. An issue is FINAL: only its reason and
 * note can change, it can never be deleted or restored (422 with the FINAL message), so the ledger only ever grows.
 * The create runs inside the stock write lock (see PpeStockService) and an Out above the balance needs a written reason.
 */
@Injectable()
export class PpeIssuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly stock: PpeStockService,
    private readonly clock: ClockService,
  ) {}

  private notFound(model: string, id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [App\\Models\\${model}] ${String(id)}`);
  }

  /** The issue (deleted too) inside the user's areas, as the API resource. */
  async find(user: AreaUser, id: number | bigint): Promise<Json> {
    const key = toBigIntId(id);
    const issue =
      key === null
        ? null
        : await this.prisma.db.ppe_issues.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
    if (!issue) throw this.notFound('PpeIssue', id);
    return this.present(issue);
  }

  private async present(issue: Row & { id: bigint; worker_id: bigint; ppe_item_id: bigint }): Promise<Json> {
    // @area-scope-exempt: the worker / item of an issue the caller already resolved through the user's areas (withTrashed relations)
    const worker = await this.prisma.db.workers.findFirst({ where: { id: issue.worker_id, ...WITH_TRASHED } });
    const item = await this.prisma.db.ppe_items.findFirst({ where: { id: issue.ppe_item_id, ...WITH_TRASHED } });
    if (!worker || !item) throw new Error('PPE issue without worker or item'); // FK-protected: cannot happen
    return {
      id: n(issue.id),
      date: ymd(issue.date),
      area_id: n(issue.area_id),
      worker_id: n(issue.worker_id),
      ppe_item_id: n(issue.ppe_item_id),
      size: issue.size,
      qty: issue.qty,
      reason: issue.reason,
      note: issue.note,
      worker: { id: n(worker.id), uid: worker.uid, name: worker.name },
      item: { id: n(item.id), name: item.name },
      archived: worker.deleted_at !== null || worker.status !== 'Active',
      created_at: iso(issue.created_at),
      updated_at: iso(issue.updated_at),
    };
  }

  /** `PpeIssueService::balance` */
  balance(user: AreaUser, areaId: bigint, itemId: bigint, size: string, db: Pick<Tx, '$queryRaw'> = this.prisma.db): Promise<number> {
    return this.stock.balance(db, user, areaId, itemId, size);
  }

  // ---------- create ----------

  async create(user: AreaUser, body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    const input = asInput(body);
    if (input.size === undefined || input.size === null) input.size = ''; // prepareForValidation: size ?? ''
    const spec: Spec = {
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
      area_id: ['required', 'integer'],
      worker_id: ['required', 'integer'],
      ppe_item_id: ['required', 'integer'],
      size: [present(), 'nullable', 'string', 'max:30'],
      qty: ['required', 'integer', 'min:1', 'max:1000000'],
      reason: ['required', inList(PPE_ISSUE_REASON)],
      note: ['nullable', 'string', 'max:2000'],
      excess_reason: ['nullable', 'string', 'max:1000'],
      confirm_duplicate: ['sometimes', 'boolean'],
    };
    const errors = await check(input, spec);
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const issueId = await this.stock.write(async (tx) => this.createInside(tx, user, input));
    const issue = await this.prisma.db.ppe_issues.findFirst({
      where: { ...WITH_TRASHED, AND: [{ id: issueId }, await this.areas.visibleTo(user)] },
    });
    if (!issue) throw this.notFound('PpeIssue', issueId);
    return { data: await this.present(issue), meta: { balance: await this.balance(user, issue.area_id, issue.ppe_item_id, issue.size) } };
  }

  private async createInside(tx: Tx, user: AreaUser, input: Row): Promise<bigint> {
    const workerKey = toBigIntId(input.worker_id);
    if (workerKey === null) throw this.notFound('Worker', input.worker_id);
    // @area-scope-exempt: row lock only; the worker is re-read through the area scope on the next line
    await tx.$queryRaw`SELECT id FROM workers WHERE id = ${workerKey} FOR UPDATE`;
    const worker = await tx.workers.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: workerKey }, await this.areas.visibleTo(user)] } });
    if (!worker) throw this.notFound('Worker', input.worker_id);
    assertActive(worker);

    const areaKey = toBigIntId(input.area_id);
    if (areaKey === null || worker.area_id !== areaKey || (await tx.areas.count({ where: { id: areaKey, is_active: true } })) === 0) {
      throw validationException({ area_id: ["Choose the worker's active area."] });
    }
    const date = input.date as string;
    if (date < (ymd(worker.join_date) as string)) throw validationException({ date: ["Date cannot precede the worker's joining date."] });

    const itemKey = toBigIntId(input.ppe_item_id);
    if (itemKey !== null) await tx.$queryRaw`SELECT id FROM ppe_items WHERE id = ${itemKey} FOR UPDATE`;
    const item = itemKey === null ? null : await tx.ppe_items.findFirst({ where: { id: itemKey } });
    if (!item || !item.is_active) throw validationException({ ppe_item_id: ['Choose an active PPE item.'] });
    const size = (input.size as string | null) ?? '';
    if (size !== '' && !sizesOf(item.sizes).includes(size)) {
      throw validationException({ size: ["Choose one of this item's sizes, or leave empty."] });
    }

    const qty = Number(input.qty);
    const balance = await this.balance(user, worker.area_id, item.id, size, tx);
    const excess = ((input.excess_reason as string | null | undefined) ?? '').trim();
    if (qty > balance && excess === '')
      throw validationException({ excess_reason: ['Quantity exceeds the available qty. Enter a reason.'] });
    let note = ((input.note as string | null | undefined) ?? '').trim();
    if (qty > balance) note = `${note}${note ? '\n' : ''}Exceeds balance: ${excess}`.trim();
    if ([...note].length > 2000) {
      throw validationException({ note: ['Notes and the excess-qty reason together must be at most 2,000 characters.'] });
    }

    if (!boolInput(input.confirm_duplicate, false) && (await this.recentDuplicate(tx, user, worker.id, item.id, size, qty, date))) {
      throw new HttpException(
        {
          message: 'An identical PPE Out (same worker, item, size, qty and date) was recorded a moment ago. Confirm to record it again.',
          code: 'possible_duplicate',
        },
        409,
      );
    }
    const created = await tx.ppe_issues.store({
      date: parseYmd(date),
      area_id: areaKey,
      worker_id: worker.id,
      ppe_item_id: item.id,
      size,
      qty,
      reason: input.reason,
      note: note === '' ? null : note,
    });
    return created.id as bigint;
  }

  /** M3: the same user recording the same Out again within seconds is most likely a retry or a double tap. */
  private async recentDuplicate(
    tx: Tx,
    user: AreaUser,
    workerId: bigint,
    itemId: bigint,
    size: string,
    qty: number,
    date: string,
  ): Promise<boolean> {
    const since = new Date(this.clock.nowSeconds().getTime() - DUPLICATE_OUT_SECONDS * 1000);
    // @area-scope-exempt: the worker was resolved through the user's areas by the caller
    const found = await tx.ppe_issues.findFirst({
      where: {
        created_by: BigInt(user.id),
        worker_id: workerId,
        ppe_item_id: itemId,
        size,
        qty,
        date: parseYmd(date) as Date,
        created_at: { gte: since },
      },
      select: { id: true },
    });
    return found !== null;
  }

  // ---------- note-only update / delete ----------

  /** `PpeIssueNoteRequest`: only `reason` and `note` may be sent (any other field is the FINAL 422 on `qty`). */
  async updateNote(user: AreaUser, id: number, body: unknown, queryKeys: string[] = []): Promise<Json> {
    const input = asInput(body);
    const errors = await check(input, { reason: ['required', inList(PPE_ISSUE_REASON)], note: ['nullable', 'string', 'max:2000'] });
    if ([...Object.keys(input), ...queryKeys].some((key) => key !== 'reason' && key !== 'note')) errors.qty = [ISSUE_FINAL_MESSAGE];
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const issue = await this.findRow(user, id);
    await this.prisma.db.$transaction(async (tx) => {
      // @area-scope-exempt: row lock only; the worker belongs to an issue resolved through the area scope
      await tx.$queryRaw`SELECT id FROM workers WHERE id = ${issue.worker_id} FOR UPDATE`;
      // @area-scope-exempt: the worker belongs to an issue resolved through the area scope
      const worker = await tx.workers.findFirst({ where: { id: issue.worker_id, ...WITH_TRASHED } });
      if (!worker) throw this.notFound('Worker', issue.worker_id);
      assertActive(worker);
      const data: Row = { reason: input.reason };
      if (Object.prototype.hasOwnProperty.call(input, 'note')) data.note = input.note ?? null;
      await tx.ppe_issues.modify(issue.id, data, { trashed: issue.deleted_at !== null });
    });
    return this.find(user, id);
  }

  private async findRow(user: AreaUser, id: number) {
    const key = toBigIntId(id);
    const issue =
      key === null
        ? null
        : await this.prisma.db.ppe_issues.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
    if (!issue) throw this.notFound('PpeIssue', id);
    return issue;
  }

  /** `DELETE`: always refused (an Out is final), after the record is found inside the user's areas. */
  async destroy(user: AreaUser, id: number): Promise<never> {
    await this.findRow(user, id);
    throw new HttpException({ message: ISSUE_FINAL_MESSAGE }, 422);
  }

  // ---------- context ----------

  /** The Out form's helper: balance of the worker's area / item / size, whether an Out is possible, the last Out, the not-applicable reason. */
  async context(user: AreaUser, filters: { worker_id?: string | null; ppe_item_id?: string | null; size?: string | null }): Promise<Json> {
    if (filters.worker_id == null || filters.ppe_item_id == null)
      throw new HttpException({ message: 'Choose a worker and PPE item.' }, 422);
    const workerKey = toBigIntId(filters.worker_id);
    const worker =
      workerKey === null
        ? null
        : await this.prisma.db.workers.findFirst({
            where: { ...WITH_TRASHED, AND: [{ id: workerKey }, await this.areas.visibleTo(user)] },
          });
    if (!worker) throw this.notFound('Worker', filters.worker_id);
    const itemKey = toBigIntId(filters.ppe_item_id);
    const item = itemKey === null ? null : await this.prisma.db.ppe_items.findFirst({ where: { id: itemKey, ...WITH_TRASHED } });
    if (!item) throw this.notFound('PpeItem', filters.ppe_item_id);
    const last = await this.prisma.db.ppe_issues.findFirst({
      where: { ...WITH_TRASHED, AND: [{ worker_id: worker.id, ppe_item_id: item.id }, await this.areas.visibleTo(user)] },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
    const na = await this.prisma.db.ppe_not_applicable.findFirst({
      where: { worker_id: worker.id, ppe_item_id: item.id },
      select: { reason: true },
    });
    return {
      balance: await this.balance(user, worker.area_id, item.id, filters.size ?? ''),
      can_issue: worker.deleted_at === null && worker.status === 'Active' && item.deleted_at === null && item.is_active,
      last: last ? { date: ymd(last.date), size: last.size, qty: last.qty } : null,
      not_applicable: na?.reason ?? null,
    };
  }

  // ---------- applicability ----------

  /** Mark (`reason`) or unmark (`null`) a PPE item as not applicable to a worker; the issue history is never touched. */
  async applicability(user: AreaUser, workerId: number, itemId: number, reason: string | null): Promise<Json | null> {
    return this.prisma.db.$transaction(async (tx) => {
      const workerKey = toBigIntId(workerId);
      if (workerKey === null) throw this.notFound('Worker', workerId);
      // @area-scope-exempt: row lock only; the worker is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM workers WHERE id = ${workerKey} FOR UPDATE`;
      const worker = await tx.workers.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: workerKey }, await this.areas.visibleTo(user)] } });
      if (!worker) throw this.notFound('Worker', workerId);
      assertActive(worker);
      const itemKey = toBigIntId(itemId);
      const item = itemKey === null ? null : await tx.ppe_items.findFirst({ where: { id: itemKey, ...WITH_TRASHED } });
      if (!item) throw this.notFound('PpeItem', itemId);
      const record = await tx.ppe_not_applicable.findFirst({ where: { worker_id: workerKey, ppe_item_id: item.id, ...WITH_TRASHED } });
      const current = item.is_active && item.deleted_at === null;
      // @area-scope-exempt: the worker was resolved through the area scope above
      const usable =
        current ||
        record !== null ||
        (await tx.ppe_issues.count({ where: { worker_id: workerKey, ppe_item_id: item.id, ...WITH_TRASHED } })) > 0;
      if (!usable) throw new HttpException({ message: 'Choose a current or historically issued PPE item.' }, 422);

      if (reason === null) {
        if (record && record.deleted_at === null) await tx.ppe_not_applicable.trash(record.id);
        return null;
      }
      if (record) {
        const trashed = record.deleted_at !== null;
        await tx.ppe_not_applicable.modify(record.id, { reason }, { trashed });
        if (trashed) await tx.ppe_not_applicable.restore(record.id);
        const fresh = await tx.ppe_not_applicable.findFirst({ where: { id: record.id } });
        return this.naJson(fresh as Row, true);
      }
      const created = await tx.ppe_not_applicable.store({ worker_id: workerKey, ppe_item_id: item.id, reason });
      return this.naJson(created, false);
    });
  }

  /** The Eloquent model as JSON: a freshly created model has no `deleted_at` key, a loaded one has. */
  private naJson(row: Row, loaded: boolean): Json {
    return {
      id: n(row.id),
      worker_id: n(row.worker_id),
      ppe_item_id: n(row.ppe_item_id),
      reason: row.reason,
      created_by: row.created_by === null || row.created_by === undefined ? null : n(row.created_by),
      updated_by: row.updated_by === null || row.updated_by === undefined ? null : n(row.updated_by),
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
      ...(loaded ? { deleted_at: iso(row.deleted_at ?? null) } : {}),
    };
  }
}
