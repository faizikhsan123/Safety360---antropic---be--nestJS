import { HttpException, Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { boolInput, check, dateYmd, inList, parseYmd, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { iso, ymd } from '../master/master.casts';
import { TOOL_ISSUE_REASONS } from '../master/master-options';
import { asInput } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { DUPLICATE_OUT_SECONDS } from '../ppe/ppe.constants';
import { onOrAfter, onOrBefore } from '../ppe/ppe.rules';
import { ToolStockService, type Tx } from './tool-stock.service';
import type { ToolFilters } from './tool-stock.request';
import { TOOL_ISSUE_FINAL_MESSAGE, TOOL_WORKER_ARCHIVED } from './tools.constants';
import { modelNotFound, n, type Json, type Row } from './tools.support';

/** `ToolIssueService::assertActive`: a resigned / inactive / deleted worker's tool card is archived (read-only). */
export function assertActive(worker: { deleted_at: Date | null; status: string }): void {
  if (worker.deleted_at !== null || worker.status !== 'Active') throw validationException({ worker_id: [TOOL_WORKER_ARCHIVED] });
}

/**
 * Tool Out (distribution to a worker), Laravel `ToolIssueController` + `ToolIssueService`. An Out is FINAL: only its reason and
 * note can change, it can never be deleted or restored. The create runs inside the stock write lock; an Out above the balance
 * needs a written reason.
 */
@Injectable()
export class ToolIssuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly stock: ToolStockService,
    private readonly clock: ClockService,
  ) {}

  private async findRow(user: AreaUser, id: number | bigint) {
    const key = toBigIntId(id);
    const issue =
      key === null
        ? null
        : await this.prisma.db.tool_issues.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
    if (!issue) throw modelNotFound('ToolIssue', id);
    return issue;
  }

  async find(user: AreaUser, id: number | bigint): Promise<Json> {
    return this.present(await this.findRow(user, id));
  }

  private async present(issue: Row & { id: bigint; worker_id: bigint; tool_id: bigint }): Promise<Json> {
    // @area-scope-exempt: the worker / tool of an issue the caller already resolved through the user's areas (withTrashed relations)
    const worker = await this.prisma.db.workers.findFirst({ where: { id: issue.worker_id, ...WITH_TRASHED } });
    const tool = await this.prisma.db.tools.findFirst({ where: { id: issue.tool_id, ...WITH_TRASHED } });
    if (!worker || !tool) throw new Error('Tool issue without worker or tool'); // FK-protected
    return {
      id: n(issue.id),
      date: ymd(issue.date),
      area_id: n(issue.area_id),
      worker_id: n(issue.worker_id),
      tool_id: n(issue.tool_id),
      qty: issue.qty,
      reason: issue.reason,
      note: issue.note,
      worker: { id: n(worker.id), uid: worker.uid, name: worker.name },
      tool: { id: n(tool.id), name: tool.name, unit: tool.unit },
      archived: worker.deleted_at !== null || worker.status !== 'Active',
      created_at: iso(issue.created_at),
      updated_at: iso(issue.updated_at),
    };
  }

  async create(user: AreaUser, body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    const input = asInput(body);
    const spec: Spec = {
      date: ['required', dateYmd(), onOrAfter('2000-01-01'), onOrBefore(this.clock.today())],
      area_id: ['required', 'integer'],
      worker_id: ['required', 'integer'],
      tool_id: ['required', 'integer'],
      qty: ['required', 'integer', 'min:1', 'max:1000000'],
      reason: ['required', inList(TOOL_ISSUE_REASONS)],
      note: ['nullable', 'string', 'max:2000'],
      excess_reason: ['nullable', 'string', 'max:1000'],
      confirm_duplicate: ['sometimes', 'boolean'],
    };
    const errors = await check(input, spec);
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const issueId = await this.stock.write((tx) => this.createInside(tx, user, input));
    const issue = await this.findRow(user, issueId);
    return {
      data: await this.present(issue),
      meta: { balance: await this.stock.balance(this.prisma.db, user, issue.area_id, issue.tool_id) },
    };
  }

  private async createInside(tx: Tx, user: AreaUser, input: Row): Promise<bigint> {
    const workerKey = toBigIntId(input.worker_id);
    if (workerKey === null) throw modelNotFound('Worker', input.worker_id);
    // @area-scope-exempt: row lock only; the worker is re-read through the area scope on the next line
    await tx.$queryRaw`SELECT id FROM workers WHERE id = ${workerKey} FOR UPDATE`;
    const worker = await tx.workers.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: workerKey }, await this.areas.visibleTo(user)] } });
    if (!worker) throw modelNotFound('Worker', input.worker_id);
    assertActive(worker);

    const areaKey = toBigIntId(input.area_id);
    if (areaKey === null || worker.area_id !== areaKey || (await tx.areas.count({ where: { id: areaKey, is_active: true } })) === 0) {
      throw validationException({ area_id: ["Choose the worker's active area."] });
    }
    const date = input.date as string;
    if (date < (ymd(worker.join_date) as string)) throw validationException({ date: ["Date cannot precede the worker's joining date."] });

    const toolKey = toBigIntId(input.tool_id);
    if (toolKey !== null) await tx.$queryRaw`SELECT id FROM tools WHERE id = ${toolKey} FOR UPDATE`;
    const tool = toolKey === null ? null : await tx.tools.findFirst({ where: { id: toolKey } });
    if (!tool || tool.status !== 'Active') throw validationException({ tool_id: ['Choose an active tool.'] });

    const qty = Number(input.qty);
    const balance = await this.stock.balance(tx, user, worker.area_id, tool.id);
    const excess = ((input.excess_reason as string | null | undefined) ?? '').trim();
    if (qty > balance && excess === '')
      throw validationException({ excess_reason: ['Quantity exceeds the available qty. Enter a reason.'] });
    let note = ((input.note as string | null | undefined) ?? '').trim();
    if (qty > balance) note = `${note}${note ? '\n' : ''}Exceeds balance: ${excess}`.trim();
    if ([...note].length > 2000) {
      throw validationException({ note: ['Notes and the excess-qty reason together must be at most 2,000 characters.'] });
    }

    if (!boolInput(input.confirm_duplicate, false) && (await this.recentDuplicate(tx, user, worker.id, tool.id, qty, date))) {
      throw new HttpException(
        {
          message: 'An identical tool Out (same worker, tool, qty and date) was recorded a moment ago. Confirm to record it again.',
          code: 'possible_duplicate',
        },
        409,
      );
    }
    const created = await tx.tool_issues.store({
      date: parseYmd(date),
      area_id: areaKey,
      worker_id: worker.id,
      tool_id: tool.id,
      qty,
      reason: input.reason,
      note: note === '' ? null : note,
    });
    return created.id as bigint;
  }

  private async recentDuplicate(tx: Tx, user: AreaUser, workerId: bigint, toolId: bigint, qty: number, date: string): Promise<boolean> {
    const since = new Date(this.clock.nowSeconds().getTime() - DUPLICATE_OUT_SECONDS * 1000);
    // @area-scope-exempt: the worker was resolved through the user's areas by the caller
    const found = await tx.tool_issues.findFirst({
      where: {
        created_by: BigInt(user.id),
        worker_id: workerId,
        tool_id: toolId,
        qty,
        date: parseYmd(date) as Date,
        created_at: { gte: since },
      },
      select: { id: true },
    });
    return found !== null;
  }

  /** `ToolIssueNoteRequest`: only `reason` and `note` may be sent (any other field is the FINAL 422 on `qty`). */
  async updateNote(user: AreaUser, id: number, body: unknown, queryKeys: string[] = []): Promise<Json> {
    const input = asInput(body);
    const errors = await check(input, { reason: ['required', inList(TOOL_ISSUE_REASONS)], note: ['nullable', 'string', 'max:2000'] });
    if ([...Object.keys(input), ...queryKeys].some((key) => key !== 'reason' && key !== 'note')) errors.qty = [TOOL_ISSUE_FINAL_MESSAGE];
    if (Object.keys(errors).length > 0) throw validationException(errors);

    const issue = await this.findRow(user, id);
    await this.prisma.db.$transaction(async (tx) => {
      // @area-scope-exempt: row lock only; the worker belongs to an issue resolved through the area scope
      await tx.$queryRaw`SELECT id FROM workers WHERE id = ${issue.worker_id} FOR UPDATE`;
      // @area-scope-exempt: the worker belongs to an issue resolved through the area scope
      const worker = await tx.workers.findFirst({ where: { id: issue.worker_id, ...WITH_TRASHED } });
      if (!worker) throw modelNotFound('Worker', issue.worker_id);
      assertActive(worker);
      const data: Row = { reason: input.reason };
      if (Object.prototype.hasOwnProperty.call(input, 'note')) data.note = input.note ?? null;
      await tx.tool_issues.modify(issue.id, data, { trashed: issue.deleted_at !== null });
    });
    return this.find(user, id);
  }

  /** `DELETE`: always refused (an Out is final), after the record is found inside the user's areas. */
  async destroy(user: AreaUser, id: number): Promise<never> {
    await this.findRow(user, id);
    throw new HttpException({ message: TOOL_ISSUE_FINAL_MESSAGE }, 422);
  }

  /** The Out form's helper. */
  async context(user: AreaUser, filters: ToolFilters): Promise<Json> {
    if (filters.worker_id == null || filters.tool_id == null) throw new HttpException({ message: 'Choose a worker and a tool.' }, 422);
    const workerKey = toBigIntId(filters.worker_id);
    const worker =
      workerKey === null
        ? null
        : await this.prisma.db.workers.findFirst({
            where: { ...WITH_TRASHED, AND: [{ id: workerKey }, await this.areas.visibleTo(user)] },
          });
    if (!worker) throw modelNotFound('Worker', filters.worker_id);
    const toolKey = toBigIntId(filters.tool_id);
    const tool = toolKey === null ? null : await this.prisma.db.tools.findFirst({ where: { id: toolKey, ...WITH_TRASHED } });
    if (!tool) throw modelNotFound('Tool', filters.tool_id);
    const scope = { ...WITH_TRASHED, AND: [{ worker_id: worker.id, tool_id: tool.id }, await this.areas.visibleTo(user)] };
    const last = await this.prisma.db.tool_issues.findFirst({ where: scope, orderBy: [{ date: 'desc' }, { id: 'desc' }] });
    const held = await this.prisma.db.tool_issues.aggregate({ where: scope, _sum: { qty: true } });
    return {
      balance: await this.stock.balance(this.prisma.db, user, worker.area_id, tool.id),
      can_issue: worker.deleted_at === null && worker.status === 'Active' && tool.deleted_at === null && tool.status === 'Active',
      held: held._sum.qty ?? 0,
      last: last ? { date: ymd(last.date), qty: last.qty } : null,
    };
  }
}
