/**
 * @area-scope-exempt: a category is a GLOBAL master; `units_count` counts the (non-deleted) units of every area, like Laravel's withCount('units')
 */
import { HttpException, Injectable, Logger } from '@nestjs/common';
import type { AreaUser } from '../areas/area-access.service';
import { ROLE_OWNER } from '../auth/permissions';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { check, inList, type Rule, type Spec } from '../common/validation/rules';
import { uniqueViolationErrors } from '../common/filters/unique-violation';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso } from '../master/master.casts';
import { asInput } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { escapeLike } from '../ppe/ppe-stock.logic';
import { keyedArray } from '../ppe/ppe.rules';
import { HARD_DELETE_NOT_ALLOWED, STATUSES, STILL_REFERENCED } from './tools.constants';
import { abort, isForeignKeyViolation, listInput, modelNotFound, n, type Json, type Row } from './tools.support';

/** What differs between the two category masters (tool categories, shared equipment categories). */
export interface CategoryConfig {
  /** The category table, also the Prisma delegate name. */
  table: 'tool_categories' | 'shared_equipment_categories';
  /** Eloquent class name (activity_log.subject_type). */
  subject: 'ToolCategory' | 'SharedEquipmentCategory';
  /** The table whose rows belong to a category, and the column that points back. */
  owned: { table: 'tools' | 'shared_equipment'; fk: 'tool_category_id' | 'category_id'; plural: string; singular: string };
}

type Delegate = {
  findFirst(args: { where: Row; select?: Row }): Promise<Row | null>;
  findMany(args: { where: Row; select?: Row }): Promise<Row[]>;
  count(args: { where: Row }): Promise<number>;
  groupBy(args: Row): Promise<Row[]>;
  store(data: Row): Promise<Row>;
  modify(id: number | bigint, data: Row, options?: { trashed?: boolean }): Promise<Row | null>;
  trash(id: number | bigint): Promise<Row | null>;
  restore(id: number | bigint): Promise<Row | null>;
  forceDelete(id: number | bigint, reason?: string): Promise<void>;
};

const SORTS = ['name', '-name', 'sort_order', '-sort_order', 'updated_at', '-updated_at'];
const TRASHED_MODES = ['only', 'with'] as const;

/**
 * Laravel `CategoryMasterService` + `CategoryMasterController`: a category master with name, notes, Active|Inactive status and sort
 * order, whose rows own "units" (shared equipment units, tools). Global, so no area scope; only the deleted view is owner only.
 * A category with non-deleted units cannot be deleted (422).
 */
@Injectable()
export class CategoryMasterService {
  private readonly logger = new Logger('CategoryMaster');

  constructor(
    protected readonly prisma: PrismaService,
    private readonly config: CategoryConfig,
  ) {}

  private get categories(): Delegate {
    return (this.prisma.db as unknown as Record<string, Delegate>)[this.config.table];
  }

  private get owned(): Delegate {
    return (this.prisma.db as unknown as Record<string, Delegate>)[this.config.owned.table];
  }

  private notFound(id: unknown) {
    return modelNotFound(this.config.subject, id);
  }

  private isOwner = (user: AreaUser): boolean => user.role === ROLE_OWNER;

  // ---------- validation (SharedEquipmentCategoryRequest / ToolCategoryRequest) ----------

  private uniqueName(ignoreId: number | null): Rule {
    const table = Prisma.raw(`"${this.config.table}"`);
    return async (value, ctx) => {
      if (typeof value !== 'string' || value === '') return null;
      const rows = await this.prisma.$queryRaw<
        unknown[]
      >`SELECT 1 FROM ${table} WHERE lower("name") = lower(${value}) AND "deleted_at" IS NULL
        ${ignoreId === null ? Prisma.empty : Prisma.sql`AND "id" <> ${BigInt(ignoreId)}`} LIMIT 1`;
      return rows.length > 0 ? ctx.message('unique', 'Already exists') : null;
    };
  }

  private async validated(body: unknown, ignoreId: number | null): Promise<Row> {
    const input = asInput(body);
    const spec: Spec = {
      name: ['required', 'string', 'max:100', this.uniqueName(ignoreId)],
      notes: ['nullable', 'string', 'max:500'],
      status: ['sometimes', 'string', inList(STATUSES)],
      sort_order: ['sometimes', 'integer', 'min:0', 'max:100000'],
    };
    const errors = await check(input, spec);
    if (Object.keys(errors).length > 0) throw validationException(errors);
    return input;
  }

  // ---------- list ----------

  async list(user: AreaUser, raw: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const { filter, sort, page, perPage, query } = await listInput(raw, {
      filter: ['sometimes', keyedArray],
      'filter.search': ['nullable', 'string', 'max:255'],
      'filter.status': ['nullable', inList(STATUSES)],
      'filter.trashed': ['nullable', inList(TRASHED_MODES)],
      sort: ['sometimes', 'string', inList(SORTS)],
      per_page: ['sometimes', 'integer', 'between:1,100'],
      page: ['sometimes', 'integer', 'min:1'],
    });
    const table = Prisma.raw(`"${this.config.table}"`);
    const where: Prisma.Sql[] = [];
    // TrashedView: only the owner may look at deleted records
    const mode = this.isOwner(user) ? filter.trashed : null;
    where.push(
      mode === 'only' ? Prisma.sql`"deleted_at" IS NOT NULL` : mode === 'with' ? Prisma.sql`TRUE` : Prisma.sql`"deleted_at" IS NULL`,
    );
    if (typeof filter.status === 'string') where.push(Prisma.sql`"status" = ${filter.status}`);
    if (typeof filter.search === 'string' && filter.search !== '') where.push(Prisma.sql`"name" ILIKE ${`%${escapeLike(filter.search)}%`}`);
    const column = sort.replace(/^-/, '');
    const dir = sort.startsWith('-') ? Prisma.sql`DESC` : Prisma.sql`ASC`;
    const order =
      column === 'name'
        ? Prisma.sql`lower("name") ${dir}`
        : column === 'sort_order'
          ? Prisma.sql`"sort_order" ${dir}`
          : column === 'updated_at'
            ? Prisma.sql`"updated_at" ${dir}`
            : Prisma.sql`"sort_order" ASC, lower("name") ASC`;
    const condition = Prisma.join(where, ' AND ');
    const [{ total }] = await this.prisma.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) AS total FROM ${table} WHERE ${condition}`;
    const ids = (
      await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT "id" FROM ${table} WHERE ${condition}
        ORDER BY ${order}, "id" ASC LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`
    ).map((r) => r.id);
    const rows = ids.length === 0 ? [] : await this.categories.findMany({ where: { id: { in: ids }, ...WITH_TRASHED } });
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const ordered = ids.map((id) => byId.get(String(id))).filter((r): r is Row => r !== undefined);
    return paginate({ items: await this.present(ordered), total: n(total), page, perPage, path, query });
  }

  /** `withCount('units')`: non-deleted rows of the owned table, one grouped query. */
  private async present(rows: Row[]): Promise<Json[]> {
    const counts = new Map<string, number>();
    if (rows.length > 0) {
      const groups = await this.owned.groupBy({
        by: [this.config.owned.fk],
        where: { [this.config.owned.fk]: { in: rows.map((r) => r.id) } },
        _count: { _all: true },
      });
      for (const g of groups) counts.set(String(g[this.config.owned.fk]), n((g._count as { _all: number })._all));
    }
    return rows.map((r) => ({
      id: n(r.id),
      name: r.name,
      notes: r.notes,
      status: r.status,
      sort_order: r.sort_order,
      units_count: counts.get(String(r.id)) ?? 0,
      created_at: iso(r.created_at),
      updated_at: iso(r.updated_at),
      deleted_at: iso(r.deleted_at),
      deletion_reason: r.deletion_reason,
    }));
  }

  // ---------- read / write ----------

  /** `find`: the owner may open a deleted one (trashed view), anyone else gets 404. */
  private async findRow(user: AreaUser, id: number | bigint, db: Pick<Delegate, 'findFirst'> = this.categories): Promise<Row> {
    const key = toBigIntId(id);
    const row = key === null ? null : await db.findFirst({ where: { id: key, ...(this.isOwner(user) ? WITH_TRASHED : {}) } });
    if (!row) throw this.notFound(id);
    return row;
  }

  async find(user: AreaUser, id: number): Promise<Json> {
    return (await this.present([await this.findRow(user, id)]))[0];
  }

  async create(user: AreaUser, body: unknown): Promise<Json> {
    const input = await this.validated(body, null);
    const id = await this.save(null, input);
    return this.find(user, id);
  }

  async update(user: AreaUser, id: number, body: unknown): Promise<Json> {
    const input = await this.validated(body, id);
    const saved = await this.save(id, input);
    return this.find(user, saved);
  }

  private async save(id: number | null, input: Row): Promise<number> {
    const attributes: Row = {};
    for (const key of ['name', 'notes', 'status', 'sort_order']) {
      if (Object.prototype.hasOwnProperty.call(input, key)) attributes[key] = input[key];
    }
    if (typeof attributes.sort_order === 'string') attributes.sort_order = Number(attributes.sort_order);
    return this.prisma.db.$transaction(async (tx) => {
      const delegate = (tx as unknown as Record<string, Delegate>)[this.config.table];
      if (id === null) {
        const created = await delegate.store({
          ...attributes,
          status: attributes.status ?? 'Active',
          sort_order: attributes.sort_order ?? 0,
        });
        return n(created.id);
      }
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      await tx.$queryRaw`SELECT "id" FROM ${Prisma.raw(`"${this.config.table}"`)} WHERE "id" = ${key} AND "deleted_at" IS NULL FOR UPDATE`;
      const row = await delegate.findFirst({ where: { id: key } });
      if (!row) throw this.notFound(id); // a deleted record cannot be edited (404)
      await delegate.modify(key, attributes);
      return id;
    });
  }

  /** Soft delete; blocked while a non-deleted unit still uses the category. The row is locked, so a unit cannot be added meanwhile. */
  async destroy(id: number): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw this.notFound(id);
      await tx.$queryRaw`SELECT "id" FROM ${Prisma.raw(`"${this.config.table}"`)} WHERE "id" = ${key} AND "deleted_at" IS NULL FOR UPDATE`;
      const delegate = (tx as unknown as Record<string, Delegate>)[this.config.table];
      const row = await delegate.findFirst({ where: { id: key } });
      if (!row) throw this.notFound(id);
      const count = await (tx as unknown as Record<string, Delegate>)[this.config.owned.table].count({
        where: { [this.config.owned.fk]: key },
      });
      if (count > 0) {
        const noun = count === 1 ? this.config.owned.singular : this.config.owned.plural;
        throw validationException({ category: [`This category still has ${count} ${noun}. Move or delete them first.`] });
      }
      await delegate.trash(key);
    });
  }

  async restore(user: AreaUser, id: number): Promise<Json> {
    const row = await this.findRow(user, id);
    if (row.deleted_at !== null) {
      try {
        await this.prisma.db.$transaction(async (tx) => {
          await (tx as unknown as Record<string, Delegate>)[this.config.table].restore(row.id as bigint);
        });
      } catch (error) {
        if (uniqueViolationErrors(error) !== null) {
          throw validationException({ name: ['Another category already uses this name. Rename that one first.'] });
        }
        throw error;
      }
    }
    return this.find(user, id);
  }

  /** Permanently delete an already soft-deleted category. 409 when it is not deleted yet or a deleted unit still refers to it. */
  async forceDestroy(user: AreaUser, id: number, body: unknown): Promise<void> {
    const input = await check(asInput(body), { reason: ['required', 'string', 'min:5', 'max:1000'] });
    if (Object.keys(input).length > 0) throw validationException(input);
    const reason = asInput(body).reason as string;
    const row = await this.findRow(user, id);
    if (row.deleted_at === null) throw abort(409, HARD_DELETE_NOT_ALLOWED);
    try {
      await this.prisma.db.$transaction(async (tx) => {
        await (tx as unknown as Record<string, Delegate>)[this.config.table].forceDelete(row.id as bigint, reason);
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) throw new HttpException({ message: STILL_REFERENCED }, 409);
      throw error;
    }
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: this.config.table, id, reason }));
  }
}
