import { HttpException, Injectable, Logger } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { check, dateYmd, parseYmd, validate } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { asInput, conflict } from '../master/master.rules';
import { MasterService } from '../master/master.service';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { onOrAfter, onOrBefore, requiredWithout } from '../ppe/ppe.rules';
import { buildToolDefs } from './tools.defs';
import { ToolStockService, type Tx } from './tool-stock.service';
import { HARD_DELETE_NOT_ALLOWED, STILL_REFERENCED } from './tools.constants';
import { isForeignKeyViolation, modelNotFound, type Json, type Row } from './tools.support';

/**
 * Tool receipts (stock In), Laravel `ToolReceiptController` + `ToolReceiptRequest`. Reads ride on the generic list engine; every
 * write runs inside the stock write lock. Editing / deleting a receipt is NOT refused when the balance would go negative.
 */
@Injectable()
export class ToolReceiptsService {
  private readonly logger = new Logger('ToolReceipts');
  private readonly def;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly stock: ToolStockService,
    private readonly master: MasterService,
    private readonly clock: ClockService,
  ) {
    this.def = buildToolDefs(prisma).receipts;
  }

  list(user: AreaUser, query: Record<string, unknown>, path: string) {
    return this.master.list(this.def, user, query, path);
  }

  /** `ToolReceiptRequest` (+ `ResolvesReceiver`): the rules, then the access / existence checks, then the receiver snapshot. */
  private async validated(user: AreaUser, body: unknown, old: Row | null): Promise<Row> {
    const input = asInput(body);
    const errors = await check(input, {
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
      area_id: ['required', 'integer'],
      tool_id: ['required', 'integer'],
      qty: ['required', 'integer', 'min:1', 'max:1000000'],
      received_by_worker_id: ['nullable', 'integer'],
      received_by: [requiredWithout('received_by_worker_id'), 'nullable', 'string', 'max:255'],
      supplier: ['nullable', 'string', 'max:255'],
      note: ['nullable', 'string', 'max:2000'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const add = (field: string, message: string) => {
      errors[field] = [...(errors[field] ?? []), message];
    };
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
    const toolKey = toBigIntId(input.tool_id);
    const tool = toolKey === null ? null : await this.prisma.db.tools.findFirst({ where: { id: toolKey, ...WITH_TRASHED } });
    const historical = old !== null && tool !== null && old.tool_id === tool.id;
    if (!tool || (!historical && (tool.deleted_at !== null || tool.status !== 'Active'))) add('tool_id', 'Choose an active tool.');
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const hasWorker = workerKey !== undefined && workerKey !== null;
    return {
      date: parseYmd(input.date),
      area_id: areaKey,
      tool_id: toolKey,
      qty: Number(input.qty),
      received_by_worker_id: hasWorker ? workerKey : null,
      received_by: hasWorker ? receiverName : input.received_by,
      supplier: input.supplier ?? null,
      note: input.note ?? null,
    };
  }

  private async findRow(user: AreaUser, id: number | bigint, withTrashed: boolean, db: Pick<Tx, 'tool_receipts'> = this.prisma.db) {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await db.tool_receipts.findFirst({
            where: { ...(withTrashed ? WITH_TRASHED : {}), AND: [{ id: key }, await this.areas.visibleTo(user)] },
          });
    if (!row) throw modelNotFound('ToolReceipt', id);
    return row;
  }

  private async withBalance(user: AreaUser, id: bigint): Promise<{ data: Json; meta: { balance: number } }> {
    const row = await this.findRow(user, id, false);
    const balance = await this.stock.balance(this.prisma.db, user, row.area_id, row.tool_id);
    return { data: await this.master.show(this.def, user, Number(id)), meta: { balance } };
  }

  show(user: AreaUser, id: number): Promise<Json> {
    return this.master.show(this.def, user, id);
  }

  async create(user: AreaUser, body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    const data = await this.validated(user, body, null);
    const id = await this.stock.write(async (tx) => (await tx.tool_receipts.store(data)).id as bigint);
    return this.withBalance(user, id);
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    const old = await this.findRow(user, id, false);
    const data = await this.validated(user, body, old);
    await this.stock.write(async (tx) => {
      const row = await this.findRow(user, id, false, tx);
      await tx.tool_receipts.modify(row.id, data);
    });
    return this.withBalance(user, old.id);
  }

  async destroy(user: AreaUser, id: number): Promise<void> {
    await this.stock.write(async (tx) => {
      const row = await this.findRow(user, id, false, tx);
      await tx.tool_receipts.trash(row.id);
    });
  }

  async restore(user: AreaUser, id: number): Promise<Json> {
    await this.stock.write(async (tx) => {
      const row = await this.findRow(user, id, true, tx);
      if (row.deleted_at !== null) await tx.tool_receipts.restore(row.id);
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
        await tx.tool_receipts.forceDelete(row.id, reason);
      } catch (error) {
        if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
        throw error;
      }
      return row.id;
    });
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: 'tool_receipts', id: Number(key), reason }));
  }
}
