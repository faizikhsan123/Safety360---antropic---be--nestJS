import { Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { ClockService } from '../common/clock/clock.service';
import { uniqueViolationErrors } from '../common/filters/unique-violation';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { check, dateYmd, inList, parseYmd, regex, type RuleFn, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso, ymd } from '../master/master.casts';
import { SHARED_EQUIPMENT_RESULTS } from '../master/master-options';
import { asInput, conflict, normaliseIntegers } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { escapeLike } from '../ppe/ppe-stock.logic';
import { keyedArray } from '../ppe/ppe.rules';
import { normalizeQuery } from '../training/normalize-query';
import type { Tx } from '../tools/tool-stock.service';
import {
  FIRST_PERIOD,
  HARD_DELETE_NOT_ALLOWED,
  MONTH_LOCKED,
  RESULTS,
  STATUSES,
  STILL_REFERENCED,
  SUBMITTED,
} from '../tools/tools.constants';
import {
  isForeignKeyViolation,
  listInput,
  modelNotFound,
  n,
  text,
  periodBounds,
  periodLabel,
  PERIOD_MESSAGE,
  PERIOD_PATTERN,
  sameOrAfter,
  sameOrBefore,
  uniqueCiScoped,
  type Json,
  type Row,
} from '../tools/tools.support';

export const resultLabel = (result: string | null): string =>
  result === null ? 'Not checked' : ((SHARED_EQUIPMENT_RESULTS as Record<string, string>)[result] ?? result);

export interface CheckFilters {
  area_id?: string;
  period: string;
  category_id?: string;
}
const ITEM_SORTS = ['code', '-code', 'name', '-name', 'category', '-category', 'updated_at', '-updated_at'];

/**
 * Shared equipment (Laravel `SharedEquipmentService`): units per area (body harness, ...) and their monthly availability check.
 * Everything is area scoped through `visibleTo`: a unit outside the user's areas is 404.
 */
@Injectable()
export class SharedEquipmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly clock: ClockService,
  ) {}

  private isOwner = (user: AreaUser): boolean => user.role === ROLE_OWNER;

  // ---------------------------------------------------------------- presentation

  private async present(rows: Row[]): Promise<Json[]> {
    const areaIds = [...new Set(rows.map((r) => r.area_id as bigint))];
    const categoryIds = [...new Set(rows.map((r) => r.category_id).filter((v): v is bigint => v !== null && v !== undefined))] as bigint[];
    const [areas, categories] = await Promise.all([
      this.prisma.db.areas.findMany({ where: { id: { in: areaIds }, ...WITH_TRASHED }, select: { id: true, code: true, name: true } }),
      this.prisma.db.shared_equipment_categories.findMany({
        where: { id: { in: categoryIds }, ...WITH_TRASHED },
        select: { id: true, name: true },
      }),
    ]);
    const areaBy = new Map(areas.map((a) => [String(a.id), a]));
    const categoryBy = new Map(categories.map((c) => [String(c.id), c]));
    return rows.map((r) => {
      const area = areaBy.get(String(r.area_id));
      const category = r.category_id === null ? undefined : categoryBy.get(text(r.category_id));
      return {
        id: n(r.id),
        area: area ? { id: n(area.id), code: area.code, name: area.name } : null,
        category: category ? { id: n(category.id), name: category.name } : null,
        name: r.name,
        code: r.code,
        status: r.status,
        notes: r.notes ?? null,
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
        deleted_at: iso(r.deleted_at),
      };
    });
  }

  // ---------------------------------------------------------------- list / find

  async list(user: AreaUser, raw: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const { filter, sort, page, perPage, query } = await listInput(raw, {
      filter: ['sometimes', keyedArray],
      'filter.area_id': ['nullable', 'integer', 'min:1'],
      'filter.category_id': ['nullable', 'integer', 'min:1'],
      'filter.status': ['nullable', inList(STATUSES)],
      'filter.search': ['nullable', 'string', 'max:255'],
      'filter.trashed': ['nullable', inList(['only', 'with'])],
      sort: ['sometimes', 'string', inList(ITEM_SORTS)],
      per_page: ['sometimes', 'integer', 'between:1,100'],
      page: ['sometimes', 'integer', 'min:1'],
    });
    const scope = await this.areas.visibleTo(user);
    const where: Prisma.Sql[] = [Prisma.sql`e."category_id" IS NOT NULL`];
    if ('area_id' in scope)
      where.push(scope.area_id.in.length > 0 ? Prisma.sql`e."area_id" IN (${Prisma.join(scope.area_id.in)})` : Prisma.sql`FALSE`);
    const mode = this.isOwner(user) ? filter.trashed : null; // TrashedView: only the owner may look at deleted units
    where.push(
      mode === 'only' ? Prisma.sql`e."deleted_at" IS NOT NULL` : mode === 'with' ? Prisma.sql`TRUE` : Prisma.sql`e."deleted_at" IS NULL`,
    );
    for (const column of ['area_id', 'category_id'] as const) {
      if (filter[column] === undefined || filter[column] === null) continue;
      const key = toBigIntId(filter[column]);
      where.push(key === null ? Prisma.sql`FALSE` : Prisma.sql`e.${Prisma.raw(`"${column}"`)} = ${key}`);
    }
    if (typeof filter.status === 'string') where.push(Prisma.sql`e."status" = ${filter.status}`);
    if (typeof filter.search === 'string' && filter.search !== '') {
      const like = `%${escapeLike(filter.search)}%`;
      where.push(Prisma.sql`(e."name" ILIKE ${like} OR e."code" ILIKE ${like})`);
    }
    const column = sort.replace(/^-/, '');
    const dir = sort.startsWith('-') ? Prisma.sql`DESC` : Prisma.sql`ASC`;
    const categoryOrder = (c: 'sort_order' | 'name', d: Prisma.Sql) =>
      c === 'name'
        ? Prisma.sql`(SELECT lower(c.name) FROM shared_equipment_categories c WHERE c.id = e.category_id) ${d}`
        : Prisma.sql`(SELECT c.sort_order FROM shared_equipment_categories c WHERE c.id = e.category_id) ${d}`;
    let order: Prisma.Sql;
    if (sort === '') {
      order = Prisma.sql`e."area_id" ASC, ${categoryOrder('sort_order', Prisma.sql`ASC`)}, ${categoryOrder('name', Prisma.sql`ASC`)}, lower(e."code") ASC`;
    } else if (column === 'category') order = Prisma.sql`${categoryOrder('sort_order', dir)}, ${categoryOrder('name', dir)}`;
    else if (column === 'code') order = Prisma.sql`e."code" ${dir}`;
    else if (column === 'name') order = Prisma.sql`e."name" ${dir}`;
    else order = Prisma.sql`e."updated_at" ${dir}`;
    const condition = Prisma.join(where, ' AND ');
    // @area-scope-exempt: `condition` is built with the area scope (visible areas) above
    const [{ total }] = await this.prisma.$queryRaw<
      { total: bigint }[]
    >`SELECT COUNT(*) AS total FROM shared_equipment e WHERE ${condition}`;
    // @area-scope-exempt: same `condition` as the count above (area scope applied)
    const ids = (
      await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT e."id" FROM shared_equipment e WHERE ${condition}
        ORDER BY ${order}, e."id" ASC LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`
    ).map((r) => r.id);
    // @area-scope-exempt: `ids` come from the SQL above, which applies the area scope
    const rows = ids.length === 0 ? [] : await this.prisma.db.shared_equipment.findMany({ where: { id: { in: ids }, ...WITH_TRASHED } });
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const ordered = ids.map((id) => byId.get(String(id))).filter((r): r is NonNullable<typeof r> => r !== undefined);
    return paginate({ items: await this.present(ordered), total: n(total), page, perPage, path, query });
  }

  /** One unit the user may see; the owner can open a deleted one (trashed view), a viewer gets 404. */
  private async findRow(
    user: AreaUser,
    id: number | bigint,
    db: Pick<Tx, 'shared_equipment'> = this.prisma.db,
  ): Promise<Row & { id: bigint }> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await db.shared_equipment.findFirst({
            where: {
              ...(this.isOwner(user) ? WITH_TRASHED : {}),
              AND: [{ id: key, category_id: { not: null } }, await this.areas.visibleTo(user)],
            },
          });
    if (!row) throw modelNotFound('SharedEquipment', id);
    return row;
  }

  async find(user: AreaUser, id: number | bigint): Promise<Json> {
    return (await this.present([await this.findRow(user, id)]))[0];
  }

  // ---------------------------------------------------------------- write

  private async validatedItem(user: AreaUser, body: unknown, existing: Row | null, ignoreId: number | null): Promise<Row> {
    const input = asInput(body);
    normaliseIntegers(input, ['area_id', 'category_id']);
    const reference = (table: 'areas' | 'shared_equipment_categories', field: 'area_id' | 'category_id'): RuleFn => {
      const unchanged = existing !== null && existing[field] !== null && text(existing[field]) === text(input[field]);
      return async (value, ctx) => {
        if (!/^\d{1,18}$/.test(String(value))) return null;
        const row = await (this.prisma.db[table] as unknown as { findFirst(a: { where: Row }): Promise<Row | null> }).findFirst({
          where: { id: BigInt(String(value)), ...(unchanged ? WITH_TRASHED : {}) },
        });
        return row ? null : ctx.message('exists', `The selected ${ctx.path.replace(/_/g, ' ')} is invalid.`);
      };
    };
    const areaId = typeof input.area_id === 'number' ? input.area_id : 0;
    const spec: Spec = {
      area_id: ['required', 'integer', reference('areas', 'area_id')],
      category_id: ['required', 'integer', reference('shared_equipment_categories', 'category_id')],
      name: ['required', 'string', 'max:150'],
      code: ['required', 'string', 'max:40', uniqueCiScoped(this.prisma, 'shared_equipment', 'code', ignoreId, { area_id: areaId })],
      status: ['sometimes', 'string', inList(STATUSES)],
      notes: ['nullable', 'string', 'max:1000'],
    };
    const errors = await check(input, spec);
    if (Object.keys(errors).length > 0) throw validationException(errors);
    // `after`: only once the rules passed
    const add = (field: string, message: string) => {
      errors[field] = [...(errors[field] ?? []), message];
    };
    const area = Number(input.area_id);
    if (
      !(existing !== null && existing.area_id === BigInt(area)) &&
      (await this.prisma.db.areas.count({ where: { id: BigInt(area), is_active: true } })) === 0
    ) {
      add('area_id', 'Choose an active area.');
    }
    const category = Number(input.category_id);
    const same = existing !== null && existing.category_id === BigInt(category);
    if (!same && (await this.prisma.db.shared_equipment_categories.count({ where: { id: BigInt(category), status: 'Active' } })) === 0) {
      add('category_id', 'Choose an Active category.');
    }
    if (!(await this.areas.canAccess(user, BigInt(area)))) add('area_id', 'You cannot manage equipment of this area.');
    if (Object.keys(errors).length > 0) throw validationException(errors);
    return input;
  }

  async create(user: AreaUser, body: unknown): Promise<Json> {
    const input = await this.validatedItem(user, body, null, null);
    const id = await this.save(null, input);
    return this.find(user, id);
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const key = toBigIntId(id);
    // `SharedEquipment::query()->find()` of the request: the default scope, no area scope
    // @area-scope-exempt: the FormRequest reads the unit to compare area / category; access is checked by the rules and the service
    const existing = key === null ? null : await this.prisma.db.shared_equipment.findFirst({ where: { id: key } });
    const input = await this.validatedItem(user, body, existing, id);
    const saved = await this.save(id, input, user);
    return this.find(user, saved);
  }

  private async save(id: number | null, input: Row, user?: AreaUser): Promise<number> {
    const attributes: Row = {};
    for (const key of ['area_id', 'category_id', 'name', 'code', 'status', 'notes']) {
      if (Object.prototype.hasOwnProperty.call(input, key)) attributes[key] = input[key];
    }
    attributes.area_id = BigInt(Number(attributes.area_id));
    attributes.category_id = BigInt(Number(attributes.category_id));
    return this.prisma.db.$transaction(async (tx) => {
      // the category row is locked so it cannot be deleted or made Inactive between the validation and this write
      await tx.$queryRaw`SELECT id FROM shared_equipment_categories WHERE id = ${attributes.category_id as bigint} FOR UPDATE`;
      const category = await tx.shared_equipment_categories.findFirst({ where: { id: attributes.category_id as bigint, ...WITH_TRASHED } });
      if (!category) throw validationException({ category_id: ['Choose an Active category.'] });
      if (id === null) {
        if (category.status !== 'Active') throw validationException({ category_id: ['Choose an Active category.'] });
        // @area-scope-exempt: a new unit: the target area was validated with canAccess in the request rules
        const created = await tx.shared_equipment.store({ ...attributes, status: attributes.status ?? 'Active' });
        return n(created.id);
      }
      const key = toBigIntId(id) as bigint;
      // @area-scope-exempt: Laravel locks the unit without the area scope here; access to the target area was validated, the unit is re-read through the scope below
      await tx.$queryRaw`SELECT id FROM shared_equipment WHERE id = ${key} AND deleted_at IS NULL FOR UPDATE`;
      // @area-scope-exempt: see above
      const item = await tx.shared_equipment.findFirst({ where: { id: key } });
      if (!item) throw modelNotFound('SharedEquipment', id);
      if (user) await this.findRow(user, id, tx); // a unit of another area stays invisible (404)
      const moving = attributes.area_id !== item.area_id;
      if (moving) await this.guardAreaMove(tx, item, attributes.area_id as bigint);
      await tx.shared_equipment.modify(key, attributes);
      if (moving) {
        // the checks carry a copy of the area (scoping); it follows the unit
        const now = this.clock.nowSeconds();
        // @area-scope-exempt: bulk update of the moved unit's own checks
        await tx.$executeRaw`UPDATE shared_equipment_checks SET area_id = ${attributes.area_id as bigint}, updated_at = ${now}::timestamp WHERE shared_equipment_id = ${key}`;
      }
      return id;
    });
  }

  /** A unit with a check in a SUBMITTED month cannot change area (422). Both areas are locked (lowest id first). */
  private async guardAreaMove(tx: Tx, item: Row & { id: bigint }, newAreaId: bigint): Promise<void> {
    // @area-scope-exempt: the unit's own checks
    const periods = (await tx.shared_equipment_checks.findMany({ where: { shared_equipment_id: item.id }, select: { period: true } })).map(
      (c) => c.period,
    );
    if (periods.length === 0) return;
    const areaIds = [item.area_id as bigint, newAreaId].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    await tx.$queryRaw`SELECT id FROM areas WHERE id IN (${Prisma.join(areaIds)}) ORDER BY id FOR UPDATE`;
    // @area-scope-exempt: both areas of the move were resolved by the caller
    const locked = await tx.shared_equipment_submissions.findMany({
      where: { area_id: { in: areaIds }, period: { in: [...new Set(periods)] }, status: SUBMITTED },
      select: { period: true },
      orderBy: { period: 'asc' },
    });
    const months = [...new Set(locked.map((l) => l.period))];
    if (months.length > 0) {
      throw validationException({
        area_id: [
          `This unit has checks in a month that was already submitted (${months.slice(0, 5).map(periodLabel).join(', ')}). Reopen that month first, or keep the unit in its area.`,
        ],
      });
    }
  }

  async destroy(user: AreaUser, id: number): Promise<void> {
    const row = await this.findRow(user, id);
    // @area-scope-exempt: the row came from findRow(), which applies the area scope
    await this.prisma.db.$transaction((tx) => tx.shared_equipment.trash(row.id));
  }

  async restore(user: AreaUser, id: number): Promise<Json> {
    const row = await this.findRow(user, id);
    if (row.deleted_at !== null) {
      try {
        // @area-scope-exempt: the row came from findRow(), which applies the area scope
        await this.prisma.db.$transaction((tx) => tx.shared_equipment.restore(row.id));
      } catch (error) {
        if (uniqueViolationErrors(error) !== null) {
          throw validationException({ code: ['Another unit in this area already uses this code. Change that unit first.'] });
        }
        throw error;
      }
    }
    return this.find(user, id);
  }

  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const input = asInput(body);
    const errors = await check(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const row = await this.findRow(user, id);
    if (row.deleted_at === null) throw conflict(HARD_DELETE_NOT_ALLOWED);
    try {
      // @area-scope-exempt: the row came from findRow(), which applies the area scope
      await this.prisma.db.$transaction((tx) => tx.shared_equipment.forceDelete(row.id, input.reason as string));
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
      throw error;
    }
  }

  // ---------------------------------------------------------------- monthly view

  /** `filter[...]` of the monthly view (422 on a bad value), `period` defaults to this month. */
  async viewFilters(raw: Record<string, unknown>): Promise<CheckFilters> {
    const query = normalizeQuery(raw) as Row;
    const errors = await check(
      query,
      {
        filter: ['sometimes', keyedArray],
        'filter.area_id': ['nullable', 'integer', 'min:1'],
        'filter.period': ['nullable', regex(PERIOD_PATTERN), periodBounds(this.clock)],
        'filter.category_id': ['nullable', 'integer', 'min:1'],
      },
      { 'filter.period.regex': PERIOD_MESSAGE },
    );
    if (Object.keys(errors).length > 0) throw validationException(errors);
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    const out: CheckFilters = { period: typeof filter.period === 'string' && filter.period !== '' ? filter.period : this.clock.period() };
    if (typeof filter.area_id === 'string' && filter.area_id !== '') out.area_id = filter.area_id;
    if (typeof filter.category_id === 'string' && filter.category_id !== '') out.category_id = filter.category_id;
    return out;
  }

  /** Ids of the checkable units (Active unit, Active category) of the given areas in the view order. */
  async checkableIds(areaIds: bigint[], categoryId?: bigint | null): Promise<bigint[]> {
    if (areaIds.length === 0) return [];
    const category =
      categoryId === undefined ? Prisma.empty : categoryId === null ? Prisma.sql`AND FALSE` : Prisma.sql`AND e.category_id = ${categoryId}`;
    // @area-scope-exempt: callers pass only the area ids the user can see (or the area just resolved through the scope)
    const rows = await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT e.id FROM shared_equipment e
      JOIN shared_equipment_categories c ON c.id = e.category_id AND c.deleted_at IS NULL AND c.status = 'Active'
      WHERE e.deleted_at IS NULL AND e.status = 'Active' AND e.area_id IN (${Prisma.join(areaIds)}) ${category}
      ORDER BY e.area_id, c.sort_order, lower(c.name), lower(e.code), e.id`;
    return rows.map((r) => r.id);
  }

  private viewRow(area: Json, unitId: number, category: Json, name: string, code: string, checkRow: Json | null): Json {
    return {
      id: unitId,
      area: { id: area.id, code: area.code, name: area.name },
      category: { id: category.id, name: category.name },
      name,
      code,
      check: checkRow,
    };
  }

  /**
   * Every Active unit of the visible areas with its check of the month. A SUBMITTED month of an area shows the snapshot taken at
   * submit time; the other areas show live rows. `meta.submissions` has one entry per visible area of the filter.
   */
  async checks(user: AreaUser, filters: CheckFilters, limit: number | null = null): Promise<{ data: Json[]; meta: Json }> {
    const period = filters.period;
    const areaFilter = filters.area_id === undefined ? undefined : (toBigIntId(filters.area_id) ?? -1n);
    const visibleAreaIds = await this.areas.areaIds(user);
    const areas = await this.prisma.db.areas.findMany({
      where: { id: { in: areaFilter === undefined ? visibleAreaIds : visibleAreaIds.filter((a) => a === areaFilter) } },
      select: { id: true, code: true, name: true },
      orderBy: { id: 'asc' },
    });
    const submissionRows = await this.prisma.db.shared_equipment_submissions.findMany({
      where: await this.areas.scopedWhere(user, { period, ...(areaFilter === undefined ? {} : { area_id: areaFilter }) }),
    });
    const submissions = new Map(submissionRows.map((s) => [String(s.area_id), s]));
    const submittedAreas = submissionRows.filter((s) => s.status === SUBMITTED).map((s) => s.area_id);
    const categoryFilter = filters.category_id === undefined ? undefined : toBigIntId(filters.category_id);

    const scopeIds = visibleAreaIds.filter((a) => (areaFilter === undefined || a === areaFilter) && !submittedAreas.includes(a));
    const unitIds = await this.checkableIds(scopeIds, categoryFilter);
    // @area-scope-exempt: `unitIds` come from checkableIds(), restricted to the user's visible areas
    const units = unitIds.length === 0 ? [] : await this.prisma.db.shared_equipment.findMany({ where: { id: { in: unitIds } } });
    const unitBy = new Map(units.map((u) => [String(u.id), u]));
    // @area-scope-exempt: the checks of the units resolved above
    const checkRows =
      unitIds.length === 0
        ? []
        : await this.prisma.db.shared_equipment_checks.findMany({ where: { shared_equipment_id: { in: unitIds }, period } });
    const checkBy = new Map(checkRows.map((c) => [String(c.shared_equipment_id), c]));
    const categories = await this.prisma.db.shared_equipment_categories.findMany({
      where: { id: { in: [...new Set(units.map((u) => u.category_id).filter((v): v is bigint => v !== null))] }, ...WITH_TRASHED },
      select: { id: true, name: true },
    });
    const categoryBy = new Map(categories.map((c) => [String(c.id), c]));
    const areaBy = new Map(areas.map((a) => [String(a.id), a]));
    const areaJson = (areaId: bigint): Json => {
      const a = areaBy.get(String(areaId));
      return { id: a ? n(a.id) : n(areaId), code: a?.code ?? '', name: a?.name ?? '' };
    };

    const rows: Json[] = [];
    for (const id of unitIds) {
      const unit = unitBy.get(String(id));
      if (!unit) continue;
      const c = checkBy.get(String(id));
      const category = categoryBy.get(String(unit.category_id));
      rows.push(
        this.viewRow(
          areaJson(unit.area_id),
          n(unit.id),
          { id: category ? n(category.id) : null, name: category?.name ?? '' },
          unit.name,
          unit.code,
          c ? { id: n(c.id), result: c.result, note: c.note, checked_on: ymd(c.checked_on), updated_at: iso(c.updated_at) } : null,
        ),
      );
    }
    for (const submission of submissionRows) {
      if (submission.status !== SUBMITTED) continue;
      const area = areaJson(submission.area_id);
      for (const s of (Array.isArray(submission.snapshot) ? submission.snapshot : []) as Record<string, unknown>[]) {
        if (filters.category_id !== undefined && Number(s.category_id ?? 0) !== Number(filters.category_id)) continue;
        rows.push(
          this.viewRow(
            area,
            Number(s.shared_equipment_id),
            { id: Number(s.category_id ?? 0), name: text(s.category) },
            s.name as string,
            s.code as string,
            {
              id: s.check_id ?? null,
              result: s.result,
              note: s.note ?? null,
              checked_on: s.checked_on,
              updated_at: s.check_updated_at ?? iso(submission.submitted_at),
            },
          ),
        );
      }
    }
    // stable: the order inside an area is kept
    const sorted = rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => Number((a.row.area as Json).id) - Number((b.row.area as Json).id) || a.index - b.index)
      .map((x) => x.row);
    const limited = limit === null ? sorted : sorted.slice(0, limit);

    const summary: Record<string, number> = { available: 0, not_available: 0, broken: 0, not_checked: 0, total: limited.length };
    for (const row of limited) summary[((row.check as Json | null)?.result as string | undefined) ?? 'not_checked'] += 1;

    const submitterIds = submissionRows.map((s) => s.submitted_by).filter((v): v is bigint => v !== null);
    const submitters = await this.prisma.auth_user.findMany({
      where: { id: { in: submitterIds.map(Number) } },
      select: { id: true, name: true },
    });
    const submitterBy = new Map(submitters.map((u) => [String(u.id), u]));
    const statuses = areas.map((area) => {
      const s = submissions.get(String(area.id));
      const submitter = s?.submitted_by ? submitterBy.get(String(s.submitted_by)) : undefined;
      return {
        area_id: n(area.id),
        id: s ? n(s.id) : null,
        status: s?.status ?? 'none',
        submitted_at: s ? iso(s.submitted_at) : null,
        submitted_by: submitter ? { id: n(submitter.id), name: submitter.name } : null,
      };
    });
    return { data: limited, meta: { summary, submissions: statuses } };
  }

  // ---------------------------------------------------------------- check writes

  /** Locks the area row, then the month's submission row (null when there is none yet). Lock order: unit -> area -> submission. */
  async lockMonth(tx: Tx, areaId: bigint, period: string): Promise<(Row & { id: bigint }) | null> {
    await tx.$queryRaw`SELECT id FROM areas WHERE id = ${areaId} FOR UPDATE`;
    // @area-scope-exempt: keyed by the area of a unit / submission the caller already resolved through the area scope
    await tx.$queryRaw`SELECT id FROM shared_equipment_submissions WHERE area_id = ${areaId} AND period = ${period} AND deleted_at IS NULL FOR UPDATE`;
    // @area-scope-exempt: see above
    return await tx.shared_equipment_submissions.findFirst({ where: { area_id: areaId, period } });
  }

  /** The unit, row-locked, visible to the user and not deleted (a deleted unit is 422: restore it first). */
  private async lockedItem(tx: Tx, user: AreaUser, id: number): Promise<Row & { id: bigint }> {
    const seen = await this.findVisibleAny(tx, user, id);
    // @area-scope-exempt: seen came from findVisibleAny(), which applies the area scope
    await tx.$queryRaw`SELECT id FROM shared_equipment WHERE id = ${seen.id} FOR UPDATE`;
    const item = await this.findVisibleAny(tx, user, id);
    if (item.deleted_at !== null) throw validationException({ item: ['This equipment is deleted. Restore it first.'] });
    return item;
  }

  private async findVisibleAny(tx: Tx, user: AreaUser, id: number): Promise<Row & { id: bigint }> {
    const key = toBigIntId(id);
    const row =
      key === null
        ? null
        : await tx.shared_equipment.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
    if (!row) throw modelNotFound('SharedEquipment', id);
    return row;
  }

  /** Validates the `{period}` of the URL plus the body; returns the cleaned body. */
  private async validatedCheck(period: string, body: unknown): Promise<Row> {
    const input = asInput(body);
    const merged: Row = { ...input, period };
    const errors = await check(
      merged,
      {
        period: ['required', 'string', regex(PERIOD_PATTERN), periodBounds(this.clock)],
        result: ['required', 'string', inList(RESULTS)],
        note: ['nullable', 'string', 'max:500'],
        checked_on: ['nullable', dateYmd(), sameOrAfter(`${FIRST_PERIOD}-01`), sameOrBefore(this.clock.today())],
      },
      { 'period.regex': PERIOD_MESSAGE, 'checked_on.before_or_equal': 'The check date cannot be in the future.' },
    );
    if (Object.keys(errors).length > 0) throw validationException(errors);
    return input;
  }

  async saveCheck(user: AreaUser, id: number, period: string, body: unknown): Promise<{ data: Json; created: boolean }> {
    const data = await this.validatedCheck(period, body);
    return this.prisma.db.$transaction(async (tx) => {
      const item = await this.lockedItem(tx, user, id);
      if (item.category_id === null) {
        throw validationException({ item: ['Hand tools are inspected per tool kit. This unit has no category and cannot be checked.'] });
      }
      const submission = await this.lockMonth(tx, item.area_id as bigint, period);
      if (submission?.status === SUBMITTED) throw conflict(MONTH_LOCKED);
      if (item.status !== 'Active')
        throw validationException({ item: ['This equipment is inactive. Make it Active before recording a check.'] });
      const category = await tx.shared_equipment_categories.findFirst({ where: { id: item.category_id as bigint, status: 'Active' } });
      if (!category)
        throw validationException({ item: ['The category of this equipment is inactive. Make it Active before recording a check.'] });

      const values = {
        result: data.result,
        note: data.note ?? null,
        checked_on: parseYmd(data.checked_on ?? this.clock.today()),
      };
      // @area-scope-exempt: the unit above was resolved through the area scope
      const existing = await tx.shared_equipment_checks.findFirst({ where: { shared_equipment_id: item.id, period } });
      let saved: Row;
      let created = false;
      if (!existing) {
        saved = await tx.shared_equipment_checks.store({ ...values, shared_equipment_id: item.id, area_id: item.area_id, period });
        created = true;
      } else {
        saved = (await tx.shared_equipment_checks.modify(existing.id, values)) ?? existing;
      }
      if (!submission) await tx.shared_equipment_submissions.store({ area_id: item.area_id, period, status: 'draft' });
      return {
        created,
        data: {
          id: n(saved.id),
          shared_equipment_id: n(saved.shared_equipment_id),
          period: saved.period,
          result: saved.result,
          result_label: resultLabel(saved.result as string),
          note: saved.note ?? null,
          checked_on: ymd(saved.checked_on),
          updated_at: iso(saved.updated_at),
        },
      };
    });
  }

  async clearCheck(user: AreaUser, id: number, period: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const item = await this.lockedItem(tx, user, id);
      const submission = await this.lockMonth(tx, item.area_id as bigint, period);
      if (submission?.status === SUBMITTED) throw conflict(MONTH_LOCKED);
      // @area-scope-exempt: the unit above was resolved through the area scope
      const row = await tx.shared_equipment_checks.findFirst({ where: { shared_equipment_id: item.id, period } });
      if (!row) throw modelNotFound('SharedEquipmentCheck');
      await tx.shared_equipment_checks.trash(row.id);
    });
  }
}
