import { ROLE_OWNER } from '../auth/permissions';
import { Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { escapeLike } from '../ppe/ppe-stock.logic';
import type { ToolFilters } from './tool-stock.request';
import { TOOL_STOCK_LOCK_KEY } from './tools.constants';
import { n, nOrNull } from './tools.support';

type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;
/** A transaction client of the extended client (what `ToolStockService.write` hands its callback). */
export type Tx = Omit<PrismaService['db'], '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;

const stamp = (value: unknown): string | null => (value instanceof Date ? value.toISOString().slice(0, 19).replace('T', ' ') : null);
const day = (value: unknown): string => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value));
const set = (value: unknown): boolean => value !== undefined && value !== null;

export interface ToolStockSummary {
  active_tools: number;
  total_balance: number;
  below_minimum: number;
  out_of_stock: number;
}

/**
 * Tool stock arithmetic (Laravel `ToolStockService`). The balance is NEVER stored: it is `received (not deleted) - issued` per
 * area / tool, computed set-based. Balance-changing writes (receipts, issues) run in `write()`: one transaction holding a global
 * transaction-level advisory lock (key 360200), so two parallel Outs cannot both see the same balance. The lock is released at
 * COMMIT / ROLLBACK, so it is safe behind PgBouncer in transaction mode.
 */
@Injectable()
export class ToolStockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
  ) {}

  write<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${TOOL_STOCK_LOCK_KEY}::bigint)`;
        return work(tx);
      },
      { timeout: 30_000, maxWait: 15_000 },
    );
  }

  private scopeSql(ids: bigint[] | null, areaFilter: bigint | null | undefined): Prisma.Sql {
    const clauses: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (ids !== null) clauses.push(ids.length > 0 ? Prisma.sql`area_id IN (${Prisma.join(ids)})` : Prisma.sql`FALSE`);
    if (areaFilter !== undefined) clauses.push(areaFilter === null ? Prisma.sql`FALSE` : Prisma.sql`area_id = ${areaFilter}`);
    return Prisma.join(clauses, ' AND ');
  }

  private idEquals(column: 'tool_id' | 'tool_category_id', value: unknown): Prisma.Sql {
    const key = toBigIntId(value);
    return key === null ? Prisma.sql`FALSE` : Prisma.sql`${Prisma.raw(column)} = ${key}`;
  }

  /** One row per tool with movements in the user's areas (and every Active, not deleted tool, even without movements). */
  private async stockSql(user: AreaUser, filters: ToolFilters): Promise<Prisma.Sql> {
    const scope = await this.areas.visibleTo(user);
    const ids = 'area_id' in scope ? scope.area_id.in : null;
    const areaFilter = set(filters.area_id) ? toBigIntId(filters.area_id) : undefined;
    const movementScope = this.scopeSql(ids, areaFilter);
    const deny = ids !== null && (ids.length === 0 || (areaFilter !== undefined && (areaFilter === null || !ids.includes(areaFilter))));

    const outer: Prisma.Sql[] = [deny ? Prisma.sql`FALSE` : Prisma.sql`TRUE`];
    if (set(filters.tool_id)) outer.push(this.idEquals('tool_id', filters.tool_id));
    if (set(filters.tool_category_id)) outer.push(this.idEquals('tool_category_id', filters.tool_category_id));
    if (set(filters.status)) outer.push(Prisma.sql`status = ${filters.status}`);
    if (set(filters.search) && filters.search !== '') {
      const like = `%${escapeLike((filters.search as string).trim())}%`;
      outer.push(Prisma.sql`(name ILIKE ${like} OR code ILIKE ${like})`);
    }

    return Prisma.sql`SELECT * FROM (WITH movements AS (
        SELECT area_id, tool_id, qty::bigint AS received, 0::bigint AS issued FROM tool_receipts WHERE deleted_at IS NULL
        UNION ALL SELECT area_id, tool_id, 0::bigint, qty::bigint FROM tool_issues
      ), totals AS (
        SELECT tool_id, SUM(received) AS received, SUM(issued) AS issued FROM movements WHERE ${movementScope} GROUP BY tool_id
      ) SELECT p.id AS tool_id, p.name, p.code, p.unit, p.status AS tool_status, p.deleted_at AS tool_deleted_at,
        c.id AS tool_category_id, c.name AS category, c.sort_order AS category_order,
        COALESCE(t.received, 0)::bigint AS received, COALESCE(t.issued, 0)::bigint AS issued,
        (COALESCE(t.received, 0) - COALESCE(t.issued, 0))::bigint AS balance, COALESCE(p.min_stock, 0) AS minimum,
        CASE WHEN COALESCE(t.received, 0) - COALESCE(t.issued, 0) <= 0 THEN 'Out of stock'
          WHEN COALESCE(t.received, 0) - COALESCE(t.issued, 0) < COALESCE(p.min_stock, 0) THEN 'Below minimum' ELSE 'OK' END AS status
        FROM tools p JOIN tool_categories c ON c.id = p.tool_category_id
        LEFT JOIN totals t ON t.tool_id = p.id
        WHERE ((p.deleted_at IS NULL AND p.status = 'Active') OR t.received IS NOT NULL OR t.issued IS NOT NULL)
      ) AS stock WHERE ${Prisma.join(outer, ' AND ')}`;
  }

  async rows(db: Db, user: AreaUser, filters: ToolFilters, page?: { limit: number; offset: number }): Promise<Record<string, unknown>[]> {
    const source = await this.stockSql(user, filters);
    const paging = page ? Prisma.sql`LIMIT ${page.limit} OFFSET ${page.offset}` : Prisma.empty;
    const rows = await db.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`SELECT * FROM (${source}) AS s ORDER BY category_order, name, tool_id ${paging}`,
    );
    return rows.map((r) => ({
      tool_id: n(r.tool_id),
      name: r.name,
      code: r.code ?? null,
      unit: r.unit,
      tool_status: r.tool_status,
      tool_deleted_at: stamp(r.tool_deleted_at),
      tool_category_id: n(r.tool_category_id),
      category: r.category,
      category_order: n(r.category_order),
      received: n(r.received),
      issued: n(r.issued),
      balance: n(r.balance),
      minimum: n(r.minimum),
      status: r.status,
    }));
  }

  async count(db: Db, user: AreaUser, filters: ToolFilters): Promise<number> {
    const source = await this.stockSql(user, filters);
    const [row] = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS n FROM (${source}) AS s`);
    return n(row.n);
  }

  /** Only the `area_id` filter counts (the tiles ignore the table's drill-down). */
  async summary(db: Db, user: AreaUser, filters: ToolFilters): Promise<ToolStockSummary> {
    const source = await this.stockSql(user, set(filters.area_id) ? { area_id: filters.area_id } : {});
    const [row] = await db.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`SELECT COUNT(*) FILTER (WHERE tool_status = 'Active' AND tool_deleted_at IS NULL) AS active_tools,
        COALESCE(SUM(balance), 0) AS total_balance,
        COUNT(*) FILTER (WHERE status = 'Below minimum' AND tool_status = 'Active' AND tool_deleted_at IS NULL) AS below_minimum,
        COUNT(*) FILTER (WHERE status = 'Out of stock' AND tool_status = 'Active' AND tool_deleted_at IS NULL) AS out_of_stock
        FROM (${source}) AS s`,
    );
    return {
      active_tools: n(row.active_tools),
      total_balance: n(row.total_balance),
      below_minimum: n(row.below_minimum),
      out_of_stock: n(row.out_of_stock),
    };
  }

  /** Dashboard (M9): names of the first Active, undeleted tools that are out of stock or below minimum, ordered by name. */
  async exampleNames(db: Db, user: AreaUser, areaId: string | undefined, limit: number): Promise<string[]> {
    const source = await this.stockSql(user, set(areaId) ? { area_id: areaId } : {});
    const rows = await db.$queryRaw<{ name: string }[]>(
      Prisma.sql`SELECT name FROM (${source}) AS s WHERE status IN ('Out of stock', 'Below minimum') AND tool_status = 'Active'
        AND tool_deleted_at IS NULL ORDER BY name LIMIT ${limit}`,
    );
    return rows.map((r) => r.name);
  }

  /** `ToolIssueService::balance`: the balance of one area / tool (0 when there is no card). */
  async balance(db: Db, user: AreaUser, areaId: bigint, toolId: bigint): Promise<number> {
    const rows = await this.rows(db, user, { area_id: String(areaId), tool_id: String(toolId) });
    return rows[0] ? (rows[0].balance as number) : 0;
  }

  // ---------- ledger ----------

  private async ledgerSql(user: AreaUser, f: ToolFilters): Promise<Prisma.Sql> {
    const trashedOnly = f.trashed === 'only' && user.role === ROLE_OWNER; // deleted receipts: Super Admin only
    const scope = await this.areas.visibleTo(user);
    const ids = 'area_id' in scope ? scope.area_id.in : null;
    const where: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (ids !== null) where.push(ids.length > 0 ? Prisma.sql`m.area_id IN (${Prisma.join(ids)})` : Prisma.sql`FALSE`);
    for (const [column, value] of [
      ['area_id', f.area_id],
      ['tool_id', f.tool_id],
      ['worker_id', f.worker_id],
    ] as const) {
      if (!set(value)) continue;
      const key = toBigIntId(value);
      where.push(key === null ? Prisma.sql`FALSE` : Prisma.sql`${Prisma.raw(`m.${column}`)} = ${key}`);
    }
    if (set(f.type)) where.push(Prisma.sql`m.type = ${f.type}`);
    if (set(f.date_from) && f.date_from !== '') where.push(Prisma.sql`m.date >= ${f.date_from}::date`);
    if (set(f.date_to) && f.date_to !== '') where.push(Prisma.sql`m.date <= ${f.date_to}::date`);
    if (set(f.search) && f.search !== '') {
      const like = `%${escapeLike((f.search as string).trim())}%`;
      where.push(Prisma.sql`(p.name ILIKE ${like} OR m.who ILIKE ${like} OR m.reference ILIKE ${like} OR m.note ILIKE ${like})`);
    }
    const receipts = Prisma.sql`SELECT r.id, 'In' AS type, r.date, r.area_id, r.tool_id, r.qty,
      r.received_by AS who, NULL::bigint AS worker_id, NULL::varchar AS reference, r.note AS note, r.deleted_at
      FROM tool_receipts r WHERE ${trashedOnly ? Prisma.sql`r.deleted_at IS NOT NULL` : Prisma.sql`r.deleted_at IS NULL`}`;
    const issues = Prisma.sql`SELECT r.id, 'Out' AS type, r.date, r.area_id, r.tool_id, r.qty,
      w.name AS who, r.worker_id, r.reason AS reference, r.note, NULL::timestamp AS deleted_at
      FROM tool_issues r LEFT JOIN workers w ON w.id = r.worker_id ${trashedOnly ? Prisma.sql`WHERE FALSE` : Prisma.empty}`;
    return Prisma.sql`FROM (${receipts} UNION ALL ${issues}) AS m JOIN tools p ON p.id = m.tool_id
      JOIN areas a ON a.id = m.area_id WHERE ${Prisma.join(where, ' AND ')}`;
  }

  async ledgerRows(
    db: Db,
    user: AreaUser,
    filters: ToolFilters,
    page: { limit: number; offset: number },
  ): Promise<Record<string, unknown>[]> {
    const from = await this.ledgerSql(user, filters);
    const rows = await db.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`SELECT m.*, p.name, p.unit, a.name AS area ${from}
        ORDER BY m.date DESC, m.id DESC, m.type ASC LIMIT ${page.limit} OFFSET ${page.offset}`,
    );
    return rows.map((r) => ({
      id: n(r.id),
      type: r.type,
      date: day(r.date),
      area_id: n(r.area_id),
      tool_id: n(r.tool_id),
      qty: n(r.qty),
      who: (r.who as string | null) ?? null,
      worker_id: nOrNull(r.worker_id),
      reference: (r.reference as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      deleted_at: stamp(r.deleted_at),
      name: r.name,
      unit: r.unit,
      area: r.area,
    }));
  }

  async ledgerCount(db: Db, user: AreaUser, filters: ToolFilters): Promise<number> {
    const from = await this.ledgerSql(user, filters);
    const [row] = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS n ${from}`);
    return n(row.n);
  }
}
