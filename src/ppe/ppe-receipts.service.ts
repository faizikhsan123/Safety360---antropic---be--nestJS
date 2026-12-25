import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { check, dateYmd, parseYmd, present, validate, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { iso, ymd } from '../master/master.casts';
import { asInput, conflict } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { PpeStockService, type Tx } from './ppe-stock.service';
import { HARD_DELETE_NOT_ALLOWED, PPE_RECEIPT_MORPH, STILL_REFERENCED } from './ppe.constants';
import { onOrAfter, onOrBefore, requiredWithout } from './ppe.rules';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;
const n = (value: unknown): number => Number(value);
const sizesOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown; meta?: unknown };
  return (
    e.code === 'P2003' ||
    (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message)) ||
    JSON.stringify(e.meta ?? {}).includes('23503')
  );
};

/**
 * PPE receipts (stock In), Laravel `PpeReceiptController` + `PpeReceiptRequest`. Every write runs inside the stock write lock.
 * Editing / deleting a receipt is NOT refused when the balance would go negative (the ledger shows it as a negative balance),
 * exactly as in Laravel.
 */
@Injectable()
export class PpeReceiptsService {
  private readonly logger = new Logger('PpeReceipts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly stock: PpeStockService,
    private readonly attachments: AttachmentsService,
    private readonly clock: ClockService,
  ) {}

  private notFound(id: unknown): NotFoundException {
    return new NotFoundException(`No query results for model [App\\Models\\PpeReceipt] ${String(id)}`);
  }

  /** `PpeReceiptRequest` (+ `ResolvesReceiver`): the rules, then the access / existence checks, then the receiver snapshot. */
  private async validated(user: AreaUser, body: unknown, old: Row | null): Promise<Row> {
    const input = asInput(body);
    if (input.size === undefined || input.size === null) input.size = '';
    const spec: Spec = {
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
      area_id: ['required', 'integer'],
      ppe_item_id: ['required', 'integer'],
      size: [present(), 'nullable', 'string', 'max:30'],
      qty: ['required', 'integer', 'min:1', 'max:1000000'],
      received_by_worker_id: ['nullable', 'integer'],
      received_by: [requiredWithout('received_by_worker_id'), 'nullable', 'string', 'max:255'],
    };
    const errors = await check(input, spec);
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const add = (field: string, message: string) => {
      errors[field] = [...(errors[field] ?? []), message];
    };
    // checkReceiver
    let receiverName: string | null = null;
    const workerKey =
      input.received_by_worker_id === null || input.received_by_worker_id === '' || input.received_by_worker_id === undefined
        ? undefined
        : toBigIntId(input.received_by_worker_id);
    if (workerKey !== undefined) {
      const worker =
        workerKey === null
          ? null
          : await this.prisma.db.workers.findFirst({ where: await this.areas.scopedWhere(user, { id: workerKey }) });
      if (!worker || (worker.status !== 'Active' && old?.received_by_worker_id !== worker.id)) {
        add('received_by_worker_id', 'Choose an active worker you may access.');
      }
      receiverName = worker?.name ?? null;
    }
    const areaKey = toBigIntId(input.area_id);
    const oldArea = (old?.area_id as bigint | undefined) ?? null;
    if (
      !(await this.areas.canAccess(user, areaKey)) ||
      (oldArea !== areaKey && (areaKey === null || (await this.prisma.db.areas.count({ where: { id: areaKey, is_active: true } })) === 0))
    ) {
      add('area_id', 'Choose an active area you may access.');
    }
    const itemKey = toBigIntId(input.ppe_item_id);
    const item = itemKey === null ? null : await this.prisma.db.ppe_items.findFirst({ where: { id: itemKey, ...WITH_TRASHED } });
    const historical = old !== null && item !== null && old.ppe_item_id === item.id;
    if (!item || (!historical && (item.deleted_at !== null || !item.is_active))) {
      add('ppe_item_id', 'Choose an active PPE item.');
    } else {
      const size = input.size as string;
      if (size !== '' && !sizesOf(item.sizes).includes(size) && !(historical && old?.size === size)) {
        add('size', "Choose one of this item's sizes, or leave empty.");
      }
    }
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const hasWorker = workerKey !== undefined && workerKey !== null;
    return {
      date: parseYmd(input.date),
      area_id: areaKey,
      ppe_item_id: itemKey,
      size: input.size,
      qty: Number(input.qty),
      received_by_worker_id: hasWorker ? workerKey : null,
      received_by: hasWorker ? receiverName : input.received_by,
    };
  }

  private async findRow(user: AreaUser, id: number | bigint, withTrashed: boolean, db: Pick<Tx, 'ppe_receipts'> = this.prisma.db) {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await db.ppe_receipts.findFirst({
            where: { ...(withTrashed ? WITH_TRASHED : {}), AND: [{ id: key }, await this.areas.visibleTo(user)] },
          });
    if (!row) throw this.notFound(id);
    return row;
  }

  private async present(row: Row & { id: bigint }): Promise<Json> {
    // @area-scope-exempt: area / item of a receipt the caller already resolved through the user's areas (withTrashed relations)
    const area = await this.prisma.db.areas.findFirst({
      where: { id: row.area_id as bigint, ...WITH_TRASHED },
      select: { id: true, name: true },
    });
    const item = await this.prisma.db.ppe_items.findFirst({
      where: { id: row.ppe_item_id as bigint, ...WITH_TRASHED },
      select: { id: true, name: true, sizes: true },
    });
    if (!area || !item) throw new Error('PPE receipt without area or item'); // FK-protected
    return {
      id: n(row.id),
      date: ymd(row.date),
      area_id: n(row.area_id),
      area: { id: n(area.id), name: area.name },
      ppe_item_id: n(row.ppe_item_id),
      item: { id: n(item.id), name: item.name, sizes: item.sizes },
      size: row.size,
      qty: row.qty,
      received_by: row.received_by,
      received_by_worker_id: row.received_by_worker_id === null ? null : n(row.received_by_worker_id),
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
      deleted_at: iso(row.deleted_at),
    };
  }

  private async withBalance(user: AreaUser, id: bigint): Promise<{ data: Json; meta: { balance: number } }> {
    const row = await this.findRow(user, id, false);
    const balance = await this.stock.balance(this.prisma.db, user, row.area_id, row.ppe_item_id, row.size);
    return { data: await this.present(row), meta: { balance } };
  }

  async show(user: AreaUser, id: number): Promise<Json> {
    return this.present(await this.findRow(user, id, true));
  }

  async create(user: AreaUser, body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    const data = await this.validated(user, body, null);
    const id = await this.stock.write(async (tx) => (await tx.ppe_receipts.store(data)).id as bigint);
    return this.withBalance(user, id);
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    const old = await this.findRow(user, id, false); // the FormRequest's visibleTo()->find(): an invisible / deleted record has no `old`
    const data = await this.validated(user, body, old);
    await this.stock.write(async (tx) => {
      const row = await this.findRow(user, id, false, tx);
      await tx.ppe_receipts.modify(row.id, data);
    });
    return this.withBalance(user, old.id);
  }

  async destroy(user: AreaUser, id: number): Promise<void> {
    await this.stock.write(async (tx) => {
      const row = await this.findRow(user, id, false, tx);
      await tx.ppe_receipts.trash(row.id);
    });
  }

  async restore(user: AreaUser, id: number): Promise<Json> {
    await this.stock.write(async (tx) => {
      const row = await this.findRow(user, id, true, tx);
      if (row.deleted_at !== null) await tx.ppe_receipts.restore(row.id);
    });
    return this.show(user, id);
  }

  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const input = asInput(body);
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    const reason = input.reason as string;
    const key = await this.stock.write(async (tx) => {
      const row = await this.findRow(user, id, true, tx);
      if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);
      try {
        await tx.ppe_receipts.forceDelete(row.id, reason);
      } catch (error) {
        if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
        throw error;
      }
      return row.id;
    });
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'ppe_receipts', id: Number(key), reason }));
    await this.attachments.purgeFor(PPE_RECEIPT_MORPH, key);
  }
}
