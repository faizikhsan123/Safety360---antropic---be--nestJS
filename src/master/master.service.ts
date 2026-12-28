import { ForbiddenException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AttachableRegistry } from '../attachments/attachable.registry';
import { AttachmentsService } from '../attachments/attachments.service';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { ClockService } from '../common/clock/clock.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { parseListQuery, type ParsedListQuery } from '../common/query/list-query';
import { ROLE_OWNER } from '../auth/permissions';
import { validate } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED, ONLY_TRASHED } from '../prisma/extensions/model-extension';
import { pickFields } from './master.casts';
import { buildMasterDefs } from './master.defs';
import { assertIdent, assertOrderSql, conflict } from './master.rules';
import type { Delegate, Json, MasterDef, Row, SortSpec, Tables } from './master.types';

const ALWAYS_SORTABLE = ['id', 'created_at', 'updated_at', 'deleted_at'];
const HARD_DELETE_NOT_ALLOWED = 'Delete the record first; hard delete is only allowed from Deleted data.';
const STILL_REFERENCED = 'This record is still referenced. Keep it in Deleted data to preserve history.';

const BOOLEAN_TRUE = new Set(['1', 'true', 't', 'yes', 'on']);
const BOOLEAN_FALSE = new Set(['0', 'false', 'f', 'no', 'off']);

const isForeignKeyViolation = (error: unknown): boolean => {
  if (error === null || typeof error !== 'object') return false;
  const e = error as { code?: unknown; message?: unknown; meta?: unknown };
  return (
    e.code === 'P2003' ||
    (typeof e.message === 'string' && /\b(23503|23001)\b/.test(e.message)) ||
    JSON.stringify(e.meta ?? {}).includes('23503')
  );
};

/** `PHP intval()` of a query value: leading integer, else 0. */
const intval = (value: unknown): number => {
  const m = /^\s*([+-]?\d+)/.exec(typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');
  return m ? Number(m[1]) : 0;
};

/**
 * The generic engine behind the 13 master slugs (port of MasterDataController + MasterDataService). Everything that
 * differs per slug lives in its MasterDef; nothing here reads a request body directly: a write goes
 * `def.request()` (validation, 422) -> `pickFields()` (the def's allow-list of columns) -> the audited `store` / `modify`.
 */
@Injectable()
export class MasterService {
  private readonly logger = new Logger('MasterData');
  private readonly defs: Map<string, MasterDef>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
    private readonly attachments: AttachmentsService,
    private readonly attachmentRegistry: AttachableRegistry,
    clock: ClockService,
  ) {
    this.defs = new Map(buildMasterDefs(prisma, clock).map((def) => [def.slug, def]));
  }

  all(): MasterDef[] {
    return [...this.defs.values()];
  }

  def(slug: string): MasterDef {
    const def = this.defs.get(slug);
    if (!def) throw new Error(`Unknown master slug "${slug}"`);
    return def;
  }

  private tables(client: unknown): Tables {
    return {
      table: (name: string) => (client as Record<string, Delegate>)[name],
      raw: client as Prisma.TransactionClient,
    };
  }

  private notFound(def: MasterDef, id: number): NotFoundException {
    return new NotFoundException(`No query results for model [App\\Models\\${def.subject}] ${id}`);
  }

  /** `MasterDataController::findRecord`: the (area scoped) query, optionally with deleted rows; 404 when missing. */
  async findRecord(def: MasterDef, user: AreaUser, id: number, withTrashed = false): Promise<Row> {
    const key = toBigIntId(id);
    const conditions = { id: key ?? -1n, ...(withTrashed ? WITH_TRASHED : {}) }; // a malformed id matches nothing -> 404
    const row = await this.tables(this.prisma.db)
      .table(def.model)
      // the scope goes in `AND`, so a `deleted_at` key of `conditions` (withTrashed) stays at the top level where the soft-delete
      // extension looks for it; wrapping both in AND would hide deleted rows of area-scoped masters (M2 fix found by the M3 tests)
      .findFirst({ where: def.areaScoped ? { ...conditions, ...(await this.areas.scopedWhere(user, {})) } : conditions });
    if (!row) throw this.notFound(def, id);
    return row;
  }

  private async one(def: MasterDef, row: Row): Promise<Json> {
    return (await def.present([row]))[0];
  }

  // ---------- list ----------

  async list(def: MasterDef, user: AreaUser, query: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const exactNames = Object.keys(def.exactFilters);
    const parsed = parseListQuery(query, {
      allowedIncludes: def.includes,
      allowedFilters: ['search', 'trashed', ...exactNames, ...(def.extraFilters ?? [])],
      allowedSorts: [...def.sortable, ...ALWAYS_SORTABLE, ...(def.extraSorts ?? [])],
    });
    await def.validateList?.(query);

    const where = await this.listWhere(def, user, parsed);
    const delegate = this.tables(this.prisma.db).table(def.model);
    const total = await delegate.count({ where });
    const skip = (parsed.page - 1) * parsed.perPage;

    const sorts: SortSpec[] = parsed.sorts.map((s) => ({ field: s.field, dir: s.direction }));
    let rows: Row[];
    const orderSql = def.customOrder?.(sorts) ?? null;
    if (orderSql !== null) {
      // sorts Prisma cannot express (trainings: TNA group rank): order the matching ids in SQL, then page them
      const matching = await delegate.findMany({ where, select: { id: true } });
      const ids = matching.map((r) => r.id as bigint);
      const ordered =
        ids.length === 0
          ? []
          : (
              await this.prisma.$queryRaw<{ id: bigint }[]>(
                Prisma.sql`SELECT id FROM ${Prisma.raw(`"${assertIdent(def.model)}"`)} WHERE id IN (${Prisma.join(ids)}) ORDER BY ${Prisma.raw(assertOrderSql(orderSql))}`,
              )
            ).map((r) => r.id);
      const pageIds = ordered.slice(skip, skip + parsed.perPage);
      const found = pageIds.length === 0 ? [] : await delegate.findMany({ where: { id: { in: pageIds }, ...WITH_TRASHED } });
      const byId = new Map(found.map((r) => [String(r.id), r]));
      rows = pageIds.map((id) => byId.get(String(id))).filter((r): r is Row => r !== undefined);
    } else {
      const orderBy = [...(sorts.length > 0 ? sorts : def.defaultSort).map((s) => ({ [s.field]: s.dir })), { id: 'asc' }];
      rows = await delegate.findMany({ where, orderBy, skip, take: parsed.perPage });
    }
    return paginate({ items: await def.present(rows), total, page: parsed.page, perPage: parsed.perPage, path, query });
  }

  /** Spatie filters + the area scope, as one Prisma where (the scope cannot be widened by a filter). */
  private async listWhere(def: MasterDef, user: AreaUser, parsed: ParsedListQuery): Promise<Row> {
    // deleted records are for the Super Admin only (a Viewer and an Admin get the plain list, like incidents / TBM)
    const mode = user.role === ROLE_OWNER ? parsed.filters.trashed?.[0] : undefined;
    const and: Row[] = [];
    if (def.areaScoped) and.push(await this.areas.visibleTo(user));

    const term = (parsed.filters.search ?? []).join(',').trim();
    if (term !== '') {
      // LIKE wildcards in the typed text are literal characters
      const literal = term.replace(/[\\%_]/g, (c) => `\\${c}`);
      and.push({ OR: def.searchable.map((column) => ({ [column]: { contains: literal, mode: 'insensitive' } })) });
    }

    for (const [column, type] of Object.entries(def.exactFilters)) {
      const values = (parsed.filters[column] ?? []).filter((v) => v !== '');
      if (values.length === 0) continue;
      if (type === 'id') {
        const ids = values.filter((v) => /^\d{1,18}$/.test(v)).map((v) => BigInt(v));
        and.push({ [column]: { in: ids } });
      } else if (type === 'bool') {
        const flags = values.flatMap((v) =>
          BOOLEAN_TRUE.has(v.toLowerCase()) ? [true] : BOOLEAN_FALSE.has(v.toLowerCase()) ? [false] : [],
        );
        and.push({ OR: flags.map((flag) => ({ [column]: flag })) });
      } else {
        and.push({ [column]: { in: values } });
      }
    }
    const extra = def.extraWhere?.(parsed.filters);
    if (extra && Object.keys(extra).length > 0) and.push(extra);

    // `filter[trashed]=with|only` (AllowedFilter::trashed): the deleted_at key must sit at the top level of the where
    return { ...(mode === 'with' ? WITH_TRASHED : mode === 'only' ? ONLY_TRASHED : {}), ...(and.length > 0 ? { AND: and } : {}) };
  }

  // ---------- read / write ----------

  /**
   * M12: shared master data (a slug whose rows have no `area_id`) is written by the Super Admin only. The route already carries
   * the `owner-only` gate; this is the second line for engines that reuse MasterService with their own definition (tools).
   */
  private assertMayWrite(def: MasterDef, user: AreaUser): void {
    if (!def.areaScoped && user.role !== ROLE_OWNER) throw new ForbiddenException();
  }

  /** M12: an Admin may only put a record into one of the areas assigned to the account (422 on `area_id`, never a silent move). */
  private async assertAreaInScope(def: MasterDef, user: AreaUser, input: Record<string, unknown>): Promise<void> {
    if (!def.areaScoped || user.role === ROLE_OWNER) return;
    const key = toBigIntId(input.area_id);
    if (key === null || !(await this.areas.areaIds(user)).includes(key)) {
      throw validationException({ area_id: ['The selected area id is invalid.'] });
    }
  }

  async show(def: MasterDef, user: AreaUser, id: number): Promise<Json> {
    return this.one(def, await this.findRecord(def, user, id, true));
  }

  async create(def: MasterDef, user: AreaUser, body: unknown): Promise<Json> {
    this.assertMayWrite(def, user);
    const request = await def.request(body, { id: null, existing: null });
    await validate(request.input, request.spec, request.messages);
    await this.assertAreaInScope(def, user, request.input);
    const data = pickFields(def.fields, request.input);
    const created = await this.prisma.db.$transaction(async (tx) => {
      const tables = this.tables(tx);
      await def.beforeCreate?.(data, tables);
      return tables.table(def.model).store(data);
    });
    return this.one(def, await this.findRecord(def, user, Number(created.id)));
  }

  async update(def: MasterDef, user: AreaUser, id: number, body: unknown): Promise<Json> {
    this.assertMayWrite(def, user);
    // the record a validation rule compares with is looked up through the area scope: an Admin gets no hint about another area's row
    const existing = await this.tables(this.prisma.db)
      .table(def.model)
      .findFirst({
        where: def.areaScoped ? { ...(await this.areas.scopedWhere(user, { id: BigInt(id) })) } : { id: BigInt(id) },
      });
    const request = await def.request(body, { id, existing });
    await validate(request.input, request.spec, request.messages);
    await this.assertAreaInScope(def, user, request.input);
    const data = pickFields(def.fields, request.input);
    // Laravel: the FormRequest answers first (422), then the record is looked up through the scoped query (404)
    await this.findRecord(def, user, id);
    await this.prisma.db.$transaction(async (tx) => {
      const tables = this.tables(tx);
      const before = await tables.table(def.model).findFirst({ where: { id: BigInt(id) } });
      if (!before) throw this.notFound(def, id);
      const after = await tables.table(def.model).modify(id, data);
      if (!after) throw this.notFound(def, id);
      await def.afterUpdate?.(before, after, tables);
    });
    return this.one(def, await this.findRecord(def, user, id));
  }

  /** Soft delete; a deleted record cannot be deleted again (404). */
  async destroy(def: MasterDef, user: AreaUser, id: number): Promise<void> {
    this.assertMayWrite(def, user);
    await this.findRecord(def, user, id);
    await this.prisma.db.$transaction((tx) => this.tables(tx).table(def.model).trash(id));
  }

  async restore(def: MasterDef, user: AreaUser, id: number): Promise<Json> {
    if (user.role !== ROLE_OWNER) throw new ForbiddenException(); // M12: restore is Super Admin only
    const row = await this.findRecord(def, user, id, true);
    if (row.deleted_at !== null) {
      await def.beforeRestore?.(row);
      await this.prisma.db.$transaction((tx) => this.tables(tx).table(def.model).restore(id));
    }
    return this.one(def, await this.findRecord(def, user, id, true));
  }

  /**
   * Permanent delete of an already soft-deleted record. Body `{reason}` (ForceDeleteRequest, 422 first); 409 when the
   * record is not deleted yet or still referenced. The reason is saved (and logged) before the row disappears.
   */
  async forceDestroy(def: MasterDef, user: AreaUser, id: number, body: unknown): Promise<void> {
    if (user.role !== ROLE_OWNER) throw new ForbiddenException(); // M12: permanent delete is Super Admin only
    const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    await validate(input, { reason: ['required', 'string', 'min:5', 'max:1000'] });
    const reason = input.reason as string;
    const row = await this.findRecord(def, user, id, true);
    if (row.deleted_at === null) throw new HttpException({ message: HARD_DELETE_NOT_ALLOWED }, 409);

    try {
      await this.prisma.db.$transaction((tx) => this.tables(tx).table(def.model).forceDelete(id, reason));
    } catch (error) {
      if (isForeignKeyViolation(error)) throw conflict(STILL_REFERENCED);
      throw error;
    }
    this.logger.log(JSON.stringify({ message: 'Master record permanently deleted', table: def.model, id, reason }));

    // Polymorphic attachments have no database FK: purge their rows AND files only after the parent delete succeeded
    // (Laravel `attachments()->withTrashed()->each->forceDelete()`). Only record types registered as attachable have any.
    const morphClass = `App\\Models\\${def.subject}`;
    if (this.attachmentRegistry.findByMorph(morphClass)) await this.attachments.purgeFor(morphClass, id);
  }

  // ---------- workers/available ----------

  /** Active workers that have joined (Asia/Jakarta today), optionally of one area; paged, by name. */
  async availableWorkers(user: AreaUser, query: Record<string, unknown>, path: string, today: string): Promise<Paginated<Json>> {
    const def = this.def('workers');
    const perPage = query.per_page === undefined || query.per_page === null ? 25 : Math.min(Math.max(intval(query.per_page), 1), 100);
    const page = Math.max(intval(query.page), 1);
    const and: Row[] = [await this.areas.visibleTo(user), { status: 'Active', join_date: { lte: new Date(`${today}T00:00:00Z`) } }];
    if (query.area_id !== undefined && query.area_id !== null && query.area_id !== '') {
      await validate({ area_id: query.area_id }, { area_id: ['integer'] });
      and.push({ area_id: toBigIntId(intval(query.area_id)) ?? -1n }); // out of range / negative: no such area, empty list
    }
    const where: Row = { AND: and };
    const delegate = this.tables(this.prisma.db).table(def.model);
    const total = await delegate.count({ where });
    const rows = await delegate.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * perPage, take: perPage });
    return paginate({ items: await def.present(rows), total, page, perPage, path, query });
  }
}
