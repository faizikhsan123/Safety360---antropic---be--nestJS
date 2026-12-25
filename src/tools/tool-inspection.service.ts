import { HttpException, Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { check, dateYmd, inList, parseYmd, present, regex, type Rule, type RuleFn, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, ymd } from '../master/master.casts';
import { SHARED_EQUIPMENT_RESULTS, TOOL_INSPECTION_STATUSES } from '../master/master-options';
import { asInput, conflict } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { escapeLike } from '../ppe/ppe-stock.logic';
import { keyedArray } from '../ppe/ppe.rules';
import { normalizeQuery } from '../training/normalize-query';
import type { Tx } from './tool-stock.service';
import { DRAFT, MAX_PENDING, RESULTS, SUBMITTED, TOOL_DEFAULT_TEMPLATE, TOOL_INSPECTION_LOCKED } from './tools.constants';
import { modelNotFound, n, text, periodBounds, periodLabel, PERIOD_MESSAGE, PERIOD_PATTERN, type Json, type Row } from './tools.support';

type Counts = { available: number; not_available: number; broken: number; total: number; not_checked: number };
const COUNT_KEYS = ['available', 'not_available', 'broken', 'total', 'not_checked'] as const;
const SORTS = ['period', 'submitted_at', 'status', 'inspected_on', 'updated_at'];
const resultLabel = (result: string | null): string =>
  result === null ? 'Not checked' : ((SHARED_EQUIPMENT_RESULTS as Record<string, string>)[result] ?? result);

/** `ToolInspectionService::line` */
function line(rows: { item_name: string }[], what: string): string {
  const names = rows
    .slice(0, 10)
    .map((r) => r.item_name)
    .join('; ');
  return `${rows.length} ${rows.length === 1 ? 'tool has' : 'tools have'} ${what}: ${names}${rows.length > 10 ? `; and ${rows.length - 10} more` : ''}.`;
}

/**
 * The monthly tools inspection of ONE WORKER against a template (Laravel `ToolInspectionService`): board, history, draft rows,
 * header, Submit and Reopen. One inspection per worker and month. Start copies the template items into live rows; Submit stores
 * counts and a snapshot. Every write locks the inspection row, so a write can never slip into a month while it is submitted.
 * Area scoped: another area's inspection is 404.
 */
@Injectable()
export class ToolInspectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
  ) {}

  // ---------------------------------------------------------------- validation

  private periodRules(required: boolean): Rule[] {
    return [...(required ? ['required' as const] : ['nullable' as const]), regex(PERIOD_PATTERN), periodBounds(this.clock)];
  }

  private async validatedFilters(
    raw: Record<string, unknown>,
    kind: 'board' | 'history',
  ): Promise<{ filter: Row; query: Row; sort: string; page: number; perPage: number }> {
    const query = normalizeQuery(raw) as Row;
    const spec: Spec =
      kind === 'board'
        ? {
            filter: ['sometimes', keyedArray],
            'filter.area_id': ['nullable', 'integer', 'min:1'],
            'filter.search': ['nullable', 'string', 'max:255'],
            'filter.period': ['nullable', regex(PERIOD_PATTERN), periodBounds(this.clock)],
          }
        : {
            filter: ['sometimes', keyedArray],
            'filter.area_id': ['nullable', 'integer', 'min:1'],
            'filter.worker_id': ['nullable', 'integer', 'min:1'],
            'filter.year': ['nullable', regex(/^20[0-9]{2}$/)],
            'filter.period': ['nullable', regex(PERIOD_PATTERN)],
            'filter.status': ['nullable', inList(Object.keys(TOOL_INSPECTION_STATUSES))],
            sort: ['nullable', 'string', 'max:30'],
            per_page: ['sometimes', 'integer', 'between:1,100'],
            page: ['sometimes', 'integer', 'min:1'],
          };
    const errors = await check(query, spec, {
      'filter.year.regex': 'The year must look like 2026.',
      'filter.period.regex': PERIOD_MESSAGE,
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    const perPage = query.per_page === undefined || query.per_page === null ? 25 : Math.min(Number(query.per_page), 100);
    return {
      filter,
      query,
      sort: typeof query.sort === 'string' ? query.sort : '',
      page: query.page === undefined || query.page === null ? 1 : Number(query.page),
      perPage,
    };
  }

  // ---------------------------------------------------------------- presentation

  private async lookups(rows: Row[]) {
    const ids = (column: string) => [...new Set(rows.map((r) => r[column]).filter((v) => v !== null && v !== undefined))] as bigint[];
    const [workers, templates, areas, submitters] = await Promise.all([
      // @area-scope-exempt: display lookup of workers already referenced by inspections read through the area scope
      this.prisma.db.workers.findMany({
        where: { id: { in: [...ids('worker_id'), ...ids('inspected_by_worker_id')] }, ...WITH_TRASHED },
        select: { id: true, uid: true, name: true },
      }),
      this.prisma.db.tool_templates.findMany({
        where: { id: { in: ids('tool_template_id') }, ...WITH_TRASHED },
        select: { id: true, name: true },
      }),
      this.prisma.db.areas.findMany({
        where: { id: { in: ids('area_id') }, ...WITH_TRASHED },
        select: { id: true, code: true, name: true },
      }),
      this.prisma.auth_user.findMany({
        where: { id: { in: ids('submitted_by').map((i) => Number(i)) } },
        select: { id: true, name: true },
      }),
    ]);
    const by = <T extends { id: unknown }>(list: T[]) => new Map(list.map((x) => [String(x.id), x]));
    return { workers: by(workers), templates: by(templates), areas: by(areas), submitters: by(submitters) };
  }

  /** Live counts of the DRAFT inspections (their rows), one query for all. */
  private async liveCounts(rows: Row[]): Promise<Map<string, Counts>> {
    const drafts = rows.filter((r) => r.status !== SUBMITTED).map((r) => r.id as bigint);
    const result = new Map<string, Counts>();
    if (drafts.length === 0) return result;
    const groups = await this.prisma.db.tool_inspection_rows.groupBy({
      by: ['tool_inspection_id', 'result'],
      where: { tool_inspection_id: { in: drafts } },
      _count: { _all: true },
    });
    for (const id of drafts) result.set(String(id), { available: 0, not_available: 0, broken: 0, total: 0, not_checked: 0 });
    for (const g of groups) {
      const c = result.get(String(g.tool_inspection_id)) as Counts;
      const count = g._count._all;
      c.total += count;
      c[(g.result ?? 'not_checked') as keyof Counts] += count;
    }
    return result;
  }

  private counts(row: Row, live: Map<string, Counts>): Counts {
    const source = (row.status === SUBMITTED ? (row.counts as Record<string, unknown> | null) : live.get(String(row.id))) ?? {};
    return Object.fromEntries(COUNT_KEYS.map((k) => [k, Number((source as Record<string, unknown>)[k] ?? 0)])) as Counts;
  }

  private async resources(rows: Row[]): Promise<Json[]> {
    const [look, live] = await Promise.all([this.lookups(rows), this.liveCounts(rows)]);
    return rows.map((i) => {
      const worker = look.workers.get(String(i.worker_id));
      const inspector = i.inspected_by_worker_id === null ? undefined : look.workers.get(text(i.inspected_by_worker_id));
      const template = look.templates.get(String(i.tool_template_id));
      const area = look.areas.get(String(i.area_id));
      const submitter = i.submitted_by === null ? undefined : look.submitters.get(text(i.submitted_by));
      return {
        id: n(i.id),
        worker: worker ? { id: n(worker.id), uid: worker.uid, name: worker.name } : null,
        template: template ? { id: n(template.id), name: template.name } : null,
        area: area ? { id: n(area.id), code: area.code, name: area.name } : null,
        period: i.period,
        period_label: periodLabel(i.period as string),
        status: i.status,
        status_label: (TOOL_INSPECTION_STATUSES as Record<string, string>)[i.status as string] ?? i.status,
        inspected_on: ymd(i.inspected_on),
        inspected_by: inspector ? { id: n(inspector.id), name: inspector.name } : null,
        submitted_at: iso(i.submitted_at),
        submitted_by: submitter ? { id: n(submitter.id), name: submitter.name } : null,
        note: i.note ?? null,
        counts: this.counts(i, live),
        reopened_at: iso(i.reopened_at),
        reopen_reason: i.reopen_reason ?? null,
        created_at: iso(i.created_at),
        updated_at: iso(i.updated_at),
      };
    });
  }

  private rowShape(
    id: number | null,
    itemId: number | null,
    name: string,
    quantity: number,
    result: string | null,
    remarks: string | null,
    followUp: string | null,
  ): Json {
    return {
      id,
      tool_template_item_id: itemId,
      item_name: name,
      quantity,
      result,
      result_label: resultLabel(result),
      remarks,
      follow_up: followUp,
    };
  }

  // ---------------------------------------------------------------- lookups

  private async findVisible(
    user: AreaUser,
    id: number | bigint,
    db: Pick<Tx, 'tool_inspections'> = this.prisma.db,
  ): Promise<Row & { id: bigint }> {
    const key = toBigIntId(id);
    const row = key === null ? null : await db.tool_inspections.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
    if (!row) throw modelNotFound('ToolInspection', id);
    return row;
  }

  /** `visibleTo()->lockForUpdate()->findOrFail()`: the area scope first (404), then the row lock, then a fresh read. */
  private async lockVisible(tx: Tx, user: AreaUser, id: number | bigint): Promise<Row & { id: bigint }> {
    const row = await this.findVisible(user, id, tx);
    // @area-scope-exempt: row lock only; the row was resolved through the area scope on the line above
    await tx.$queryRaw`SELECT id FROM tool_inspections WHERE id = ${row.id} FOR UPDATE`;
    return this.findVisible(user, id, tx);
  }

  async show(user: AreaUser, id: number | bigint): Promise<Json> {
    return (await this.resources([await this.findVisible(user, id)]))[0];
  }

  /** The inspection and its rows: the snapshot of a submitted month, the live rows of a draft. */
  async detail(user: AreaUser, id: number | bigint): Promise<Json> {
    const inspection = await this.findVisible(user, id);
    const [resource] = await this.resources([inspection]);
    let rows: Json[];
    if (inspection.status === SUBMITTED) {
      const snapshot = (Array.isArray(inspection.snapshot) ? inspection.snapshot : []) as Record<string, unknown>[];
      rows = snapshot.map((s) =>
        this.rowShape(
          (s.id as number | null | undefined) ?? null,
          (s.tool_template_item_id as number | null | undefined) ?? null,
          s.item_name as string,
          Number(s.quantity),
          (s.result as string | null) ?? null,
          (s.remarks as string | null | undefined) ?? null,
          (s.follow_up as string | null | undefined) ?? null,
        ),
      );
    } else {
      const live = await this.prisma.db.tool_inspection_rows.findMany({
        where: { tool_inspection_id: inspection.id },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      });
      rows = live.map((r) =>
        this.rowShape(
          n(r.id),
          r.tool_template_item_id === null ? null : n(r.tool_template_item_id),
          r.item_name,
          r.quantity,
          r.result,
          r.remarks,
          r.follow_up,
        ),
      );
    }
    return { ...resource, rows };
  }

  // ---------------------------------------------------------------- lists

  async board(user: AreaUser, raw: Record<string, unknown>): Promise<{ data: Json[]; meta: Json }> {
    const { filter } = await this.validatedFilters(raw, 'board');
    const period = typeof filter.period === 'string' && filter.period !== '' ? filter.period : this.clock.period();
    const where: Prisma.workersWhereInput[] = [await this.areas.visibleTo(user), { status: 'Active' }];
    if (filter.area_id !== undefined && filter.area_id !== null) where.push({ area_id: toBigIntId(filter.area_id) ?? -1n });
    if (typeof filter.search === 'string' && filter.search.trim() !== '') {
      const like = { contains: escapeLike(filter.search.trim()), mode: 'insensitive' as const };
      where.push({ OR: [{ name: like }, { uid: like }] });
    }
    // @area-scope-exempt: `where` ANDs the area scope (areas.visibleTo)
    const found = await this.prisma.db.workers.findMany({ where: { AND: where } });
    const workers = [...found].sort(
      (a, b) => Number(a.area_id - b.area_id) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || Number(a.id - b.id),
    );
    const ids = workers.map((w) => w.id);
    // @area-scope-exempt: only the inspections of the workers resolved through the area scope above
    const inspections =
      ids.length === 0 ? [] : await this.prisma.db.tool_inspections.findMany({ where: { worker_id: { in: ids }, period } });
    const byWorker = new Map(inspections.map((i) => [String(i.worker_id), i as Row]));
    const [areas, positions, templates, inspectors, live] = await Promise.all([
      this.prisma.db.areas.findMany({ where: { id: { in: [...new Set(workers.map((w) => w.area_id))] }, ...WITH_TRASHED } }),
      this.prisma.db.positions.findMany({ where: { id: { in: [...new Set(workers.map((w) => w.position_id))] }, ...WITH_TRASHED } }),
      this.prisma.db.tool_templates.findMany({ where: { id: { in: inspections.map((i) => i.tool_template_id) }, ...WITH_TRASHED } }),
      // @area-scope-exempt: display lookup of the inspector names of the inspections resolved above
      this.prisma.db.workers.findMany({
        where: { id: { in: inspections.map((i) => i.inspected_by_worker_id).filter((v): v is bigint => v !== null) }, ...WITH_TRASHED },
        select: { id: true, name: true },
      }),
      this.liveCounts(inspections),
    ]);
    const byId = <T extends { id: bigint }>(list: T[]) => new Map(list.map((x) => [String(x.id), x]));
    const [areaBy, positionBy, templateBy, inspectorBy] = [byId(areas), byId(positions), byId(templates), byId(inspectors)];
    const summary = { workers: workers.length, submitted: 0, draft: 0, not_started: 0 };
    const data = workers.map((w) => {
      const i = byWorker.get(String(w.id));
      if (i === undefined) summary.not_started += 1;
      else summary[i.status === SUBMITTED ? 'submitted' : 'draft'] += 1;
      const position = positionBy.get(String(w.position_id));
      const area = areaBy.get(String(w.area_id));
      const template = i ? templateBy.get(String(i.tool_template_id)) : undefined;
      const inspector = i && i.inspected_by_worker_id !== null ? inspectorBy.get(text(i.inspected_by_worker_id)) : undefined;
      return {
        worker: { id: n(w.id), uid: w.uid, name: w.name, position: position ? { id: n(position.id), name: position.name } : null },
        area: area ? { id: n(area.id), code: area.code, name: area.name } : null,
        inspection:
          i === undefined
            ? null
            : {
                id: n(i.id),
                status: i.status,
                template: template ? { id: n(template.id), name: template.name } : null,
                counts: this.counts(i, live),
                inspected_on: ymd(i.inspected_on),
                inspected_by: inspector ? { id: n(inspector.id), name: inspector.name } : null,
                submitted_at: iso(i.submitted_at),
              },
      };
    });
    return { data, meta: { period, summary } };
  }

  async index(user: AreaUser, raw: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const { filter, sort, page, perPage } = await this.validatedFilters(raw, 'history');
    const and: Prisma.tool_inspectionsWhereInput[] = [await this.areas.visibleTo(user)];
    const given = (v: unknown) => v !== undefined && v !== null && v !== '';
    if (given(filter.area_id)) and.push({ area_id: toBigIntId(filter.area_id) ?? -1n });
    if (given(filter.worker_id)) and.push({ worker_id: toBigIntId(filter.worker_id) ?? -1n });
    if (given(filter.status)) and.push({ status: String(filter.status) });
    if (given(filter.period)) and.push({ period: String(filter.period) });
    if (given(filter.year)) and.push({ period: { gte: `${String(filter.year)}-01`, lte: `${String(filter.year)}-12` } });
    const column = sort.replace(/^-/, '');
    const first: Prisma.tool_inspectionsOrderByWithRelationInput =
      sort !== '' && SORTS.includes(column) ? { [column]: sort.startsWith('-') ? 'desc' : 'asc' } : { period: 'desc' };
    const where = { AND: and };
    // @area-scope-exempt: `where` ANDs the area scope (areas.visibleTo)
    const total = await this.prisma.db.tool_inspections.count({ where });
    // @area-scope-exempt: `where` ANDs the area scope (areas.visibleTo)
    const rows = await this.prisma.db.tool_inspections.findMany({
      where,
      orderBy: [first, { area_id: 'asc' }, { worker_id: 'asc' }, { id: 'desc' }],
      skip: (page - 1) * perPage,
      take: perPage,
    });
    return paginate({ items: await this.resources(rows), total, page, perPage, path, query: raw });
  }

  // ---------------------------------------------------------------- start

  /** Get or create the draft inspection of a worker and month (idempotent; the untouched-draft template swap of K141). */
  async start(user: AreaUser, body: unknown): Promise<Json> {
    const input = asInput(body);
    if (!Object.prototype.hasOwnProperty.call(input, 'tool_template_id') && Object.prototype.hasOwnProperty.call(input, 'template_id')) {
      input.tool_template_id = input.template_id;
    }
    const existsLive =
      (table: 'workers' | 'tool_templates'): RuleFn =>
      async (value, ctx) => {
        if (!/^[+-]?\d{1,18}$/.test(String(value))) return null;
        const key = BigInt(String(value));
        // @area-scope-exempt: `exists` rule of the request (the worker is re-read through the area scope in the transaction)
        const found = await (this.prisma.db[table] as unknown as { findFirst(a: { where: Row }): Promise<Row | null> }).findFirst({
          where: { id: key },
        });
        return found ? null : ctx.message('exists', `The selected ${ctx.path.replace(/_/g, ' ')} is invalid.`);
      };
    const errors = await check(
      input,
      {
        worker_id: ['required', 'integer', existsLive('workers')],
        tool_template_id: ['nullable', 'integer', existsLive('tool_templates')],
        period: this.periodRules(true),
      },
      { 'period.regex': PERIOD_MESSAGE },
    );
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const workerKey = toBigIntId(input.worker_id) as bigint;
    const period = input.period as string;
    const templateKey = input.tool_template_id === null || input.tool_template_id === undefined ? null : toBigIntId(input.tool_template_id);

    const id = await this.prisma.db.$transaction(async (tx) => {
      // @area-scope-exempt: row lock only; the worker is re-read through the area scope on the next line
      await tx.$queryRaw`SELECT id FROM workers WHERE id = ${workerKey} FOR UPDATE`;
      const worker = await tx.workers.findFirst({ where: await this.areas.scopedWhere(user, { id: workerKey }) });
      if (!worker) throw modelNotFound('Worker', input.worker_id);
      // @area-scope-exempt: the worker above was resolved through the area scope
      await tx.$queryRaw`SELECT id FROM tool_inspections WHERE worker_id = ${worker.id} AND period = ${period} AND deleted_at IS NULL FOR UPDATE`;
      // @area-scope-exempt: the worker above was resolved through the area scope
      const existing = await tx.tool_inspections.findFirst({ where: { worker_id: worker.id, period } });
      if (existing) {
        await this.swapTemplateIfUntouched(tx, existing, templateKey);
        return existing.id;
      }
      if (worker.status !== 'Active')
        throw validationException({ worker_id: ['This worker is not Active. Only Active workers are inspected.'] });
      let template: Row | null;
      if (templateKey === null && input.tool_template_id !== null && input.tool_template_id !== undefined) template = null;
      else if (templateKey === null) {
        const found = await tx.$queryRaw<
          { id: bigint }[]
        >`SELECT id FROM tool_templates WHERE lower(name) = ${TOOL_DEFAULT_TEMPLATE.toLowerCase()} AND deleted_at IS NULL LIMIT 1`;
        template = found[0] ? await tx.tool_templates.findFirst({ where: { id: found[0].id } }) : null;
      } else template = await tx.tool_templates.findFirst({ where: { id: templateKey } });
      if (!template) {
        throw validationException({
          tool_template_id: [
            input.tool_template_id === null || input.tool_template_id === undefined
              ? `The template "${TOOL_DEFAULT_TEMPLATE}" does not exist. Choose a template.`
              : 'Choose an existing template.',
          ],
        });
      }
      const items = await tx.tool_template_items.findMany({
        where: { tool_template_id: template.id as bigint },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      });
      if (items.length === 0) throw validationException({ tool_template_id: ['This template has no tools.'] });
      const created = await tx.tool_inspections.store({
        worker_id: worker.id,
        tool_template_id: template.id,
        area_id: worker.area_id,
        period,
        status: DRAFT,
      });
      await this.copyItems(tx, created.id as bigint, items);
      return created.id as bigint;
    });
    return this.detail(user, id);
  }

  private async copyItems(tx: Tx, inspectionId: bigint, items: Row[]): Promise<void> {
    for (const item of items) {
      await tx.tool_inspection_rows.store({
        tool_inspection_id: inspectionId,
        tool_template_item_id: item.id,
        item_name: item.name,
        quantity: item.quantity,
        sort_order: item.sort_order,
      });
    }
  }

  private async swapTemplateIfUntouched(tx: Tx, inspection: Row & { id: bigint }, templateKey: bigint | null): Promise<void> {
    if (templateKey === null || templateKey === inspection.tool_template_id || inspection.status === SUBMITTED) return;
    const filled = await tx.$queryRaw<
      { id: bigint }[]
    >`SELECT id FROM tool_inspection_rows WHERE tool_inspection_id = ${inspection.id} AND deleted_at IS NULL
      AND (result IS NOT NULL OR coalesce(trim(remarks), '') <> '' OR coalesce(trim(follow_up), '') <> '') LIMIT 1`;
    const template = await tx.tool_templates.findFirst({ where: { id: templateKey } });
    if (filled.length > 0 || !template) return;
    const items = await tx.tool_template_items.findMany({
      where: { tool_template_id: template.id },
      orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
    });
    if (items.length === 0) throw validationException({ tool_template_id: ['This template has no tools.'] });
    const now = this.clock.nowSeconds();
    await tx.$executeRaw`UPDATE tool_inspection_rows SET deleted_at = ${now}, updated_at = ${now} WHERE tool_inspection_id = ${inspection.id} AND deleted_at IS NULL`;
    await tx.tool_inspections.modify(inspection.id, { tool_template_id: template.id });
    await this.copyItems(tx, inspection.id, items);
  }

  // ---------------------------------------------------------------- writes on a draft

  /** Runs `edit` with the inspection row locked; 409 when the month is submitted. */
  private async editDraft<T>(user: AreaUser, id: number, edit: (tx: Tx, inspection: Row & { id: bigint }) => Promise<T>): Promise<T> {
    return this.prisma.db.$transaction(async (tx) => {
      const inspection = await this.lockVisible(tx, user, id);
      if (inspection.status === SUBMITTED) throw conflict(TOOL_INSPECTION_LOCKED);
      return edit(tx, inspection);
    });
  }

  private async touch(tx: Tx, inspectionId: bigint, userId: number): Promise<void> {
    const now = this.clock.nowSeconds();
    // @area-scope-exempt: the inspection was locked through the area scope in editDraft()
    await tx.$executeRaw`UPDATE tool_inspections SET updated_at = ${now}::timestamp, updated_by = ${BigInt(userId)} WHERE id = ${inspectionId}`;
  }

  /** `ToolInspectionHeaderRequest`, then the draft edit. Validation runs before the 404 / 409. */
  async updateHeader(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = asInput(body);
    const errors = await check(input, {
      inspected_on: ['sometimes', 'nullable', dateYmd()],
      inspected_by_worker_id: ['sometimes', 'nullable', 'integer'],
      note: ['sometimes', 'nullable', 'string', 'max:500'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const key = toBigIntId(id);
    const inspection =
      key === null ? null : await this.prisma.db.tool_inspections.findFirst({ where: await this.areas.scopedWhere(user, { id: key }) });
    if (inspection) {
      const add = (field: string, message: string) => {
        errors[field] = [...(errors[field] ?? []), message];
      };
      const date = input.inspected_on as string | null | undefined;
      if (date !== null && date !== undefined) {
        if (date.slice(0, 7) !== inspection.period) add('inspected_on', `The date must lie in ${periodLabel(inspection.period)}.`);
        else if (date > this.clock.today()) add('inspected_on', 'The inspection date cannot be in the future.');
      }
      const workerId = input.inspected_by_worker_id;
      if (workerId !== null && workerId !== undefined) {
        const wk = toBigIntId(workerId);
        // @area-scope-exempt: the inspector must belong to the inspection's own area, which was resolved through the area scope above
        const worker =
          wk === null ? null : await this.prisma.db.workers.findFirst({ where: { id: wk, area_id: inspection.area_id, status: 'Active' } });
        if (!worker) add('inspected_by_worker_id', 'Choose an Active worker of this area.');
      }
      if (Object.keys(errors).length > 0) throw validationException(errors);
    }
    const data: Row = {};
    if (Object.prototype.hasOwnProperty.call(input, 'inspected_on'))
      data.inspected_on = input.inspected_on === null ? null : parseYmd(input.inspected_on);
    if (Object.prototype.hasOwnProperty.call(input, 'inspected_by_worker_id')) {
      data.inspected_by_worker_id = input.inspected_by_worker_id === null ? null : toBigIntId(input.inspected_by_worker_id);
    }
    if (Object.prototype.hasOwnProperty.call(input, 'note')) data.note = input.note ?? null;
    await this.editDraft(user, id, async (tx, i) => {
      await tx.tool_inspections.modify(i.id, data);
    });
    return this.detail(user, id);
  }

  /** Autosave of one row; `meta.counts` are the live counts. */
  async updateRow(user: AreaUser, id: number, rowId: number, body: unknown): Promise<{ data: Json; meta: { counts: Counts } }> {
    const input = asInput(body);
    const errors = await check(input, {
      result: [present(), 'nullable', 'string', inList(RESULTS)],
      remarks: ['sometimes', 'nullable', 'string', 'max:500'],
      follow_up: ['sometimes', 'nullable', 'string', 'max:500'],
    });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const saved = await this.editDraft(user, id, async (tx, i) => {
      const rowKey = toBigIntId(rowId);
      const row = rowKey === null ? null : await tx.tool_inspection_rows.findFirst({ where: { id: rowKey, tool_inspection_id: i.id } });
      if (!row) throw modelNotFound('ToolInspectionRow', rowId);
      const data: Row = {};
      for (const key of ['result', 'remarks', 'follow_up'])
        if (Object.prototype.hasOwnProperty.call(input, key)) data[key] = input[key] ?? null;
      const after = (await tx.tool_inspection_rows.modify(row.id, data)) ?? row;
      await this.touch(tx, i.id, user.id);
      return after;
    });
    const inspection = await this.findVisible(user, id);
    const live = await this.liveCounts([inspection]);
    return {
      data: this.rowShape(
        n(saved.id),
        saved.tool_template_item_id === null ? null : n(saved.tool_template_item_id),
        saved.item_name as string,
        saved.quantity as number,
        saved.result as string | null,
        saved.remarks as string | null,
        saved.follow_up as string | null,
      ),
      meta: { counts: this.counts(inspection, live) },
    };
  }

  async markAllAvailable(user: AreaUser, id: number): Promise<Json> {
    await this.editDraft(user, id, async (tx, i) => {
      const blank = await tx.tool_inspection_rows.findMany({
        where: { tool_inspection_id: i.id, result: null },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      });
      for (const row of blank) await tx.tool_inspection_rows.modify(row.id, { result: 'available' });
      await this.touch(tx, i.id, user.id);
    });
    return this.detail(user, id);
  }

  // ---------------------------------------------------------------- submit / reopen

  /** Submit the month of one worker (idempotent: a submitted inspection is returned unchanged). */
  async submit(user: AreaUser, id: number): Promise<Json> {
    await this.prisma.db.$transaction(async (tx) => {
      const inspection = await this.lockVisible(tx, user, id);
      if (inspection.status === SUBMITTED) return;
      const rows = await tx.tool_inspection_rows.findMany({
        where: { tool_inspection_id: inspection.id },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      });
      const errors: Record<string, string[]> = {};
      if (inspection.inspected_on === null) errors.inspected_on = ['The inspection date is required.'];
      if (inspection.inspected_by_worker_id === null) errors.inspected_by_worker_id = ['Choose who inspected the tools.'];
      let pending: { id: number; item_name: string; missing: string }[] = [];
      if (rows.length === 0) errors.rows = ['This inspection has no tools to check.'];
      else {
        const noResult = rows.filter((r) => r.result === null);
        const noRemarks = rows.filter((r) => (r.result === 'not_available' || r.result === 'broken') && (r.remarks ?? '').trim() === '');
        const lines: string[] = [];
        if (noResult.length > 0) lines.push(line(noResult, 'no condition'));
        if (noRemarks.length > 0) lines.push(line(noRemarks, 'no remarks (needed for Not available and Broken)'));
        if (lines.length > 0) errors.rows = lines;
        pending = [
          ...noResult.map((r) => ({ id: n(r.id), item_name: r.item_name, missing: 'result' })),
          ...noRemarks.map((r) => ({ id: n(r.id), item_name: r.item_name, missing: 'remarks' })),
        ];
      }
      if (Object.keys(errors).length > 0) {
        throw new HttpException(
          {
            message: `The inspection cannot be submitted yet. ${Object.values(errors).flat().join(' ')}`,
            errors,
            pending_rows: pending.slice(0, MAX_PENDING),
          },
          422,
        );
      }
      const counts = { available: 0, not_available: 0, broken: 0, total: rows.length };
      const snapshot = rows.map((r) => {
        counts[r.result as 'available' | 'not_available' | 'broken'] += 1;
        return {
          id: n(r.id),
          tool_template_item_id: r.tool_template_item_id === null ? null : n(r.tool_template_item_id),
          item_name: r.item_name,
          quantity: r.quantity,
          result: r.result,
          remarks: r.remarks,
          follow_up: r.follow_up,
        };
      });
      await tx.tool_inspections.modify(inspection.id, {
        status: SUBMITTED,
        submitted_at: this.clock.nowSeconds(),
        submitted_by: BigInt(user.id),
        counts,
        snapshot,
      });
    });
    return this.detail(user, id);
  }

  async reopen(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = asInput(body);
    const errors = await check(input, { reason: ['required', 'string', 'min:5', 'max:500'] });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    await this.prisma.db.$transaction(async (tx) => {
      const inspection = await this.lockVisible(tx, user, id);
      if (inspection.status !== SUBMITTED) throw conflict('Only a submitted inspection can be reopened.');
      await tx.tool_inspections.modify(inspection.id, {
        status: DRAFT,
        reopened_at: this.clock.nowSeconds(),
        reopen_reason: input.reason,
        submitted_at: null,
        submitted_by: null,
        counts: Prisma.DbNull,
        snapshot: Prisma.DbNull,
      });
    });
    return this.detail(user, id);
  }
}
