import { ROLE_OWNER } from '../auth/permissions';
import { Injectable } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { InventoryFilters } from './ppe-inventory.request';
import { escapeLike } from './ppe-stock.logic';
import { STOCK_LOCK_KEY } from './ppe.constants';

type Db = Pick<Prisma.TransactionClient, '$queryRaw'>;
/** A transaction client of the extended client (what `PpeStockService.write` hands its callback). */
export type Tx = Omit<PrismaService['db'], '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'>;

export interface StockRow {
  ppe_item_id: number;
  name: string;
  unit: string;
  is_active: boolean;
  item_deleted_at: string | null;
  size: string;
  ppe_category_id: number;
  category: string;
  category_order: number;
  received: number;
  issued: number;
  balance: number;
  minimum: number;
  status: string;
}
export interface LedgerRow {
  id: number;
  type: string;
  date: string;
  area_id: number;
  ppe_item_id: number;
  size: string;
  qty: number;
  who: string | null;
  worker_id: number | null;
  reference: string | null;
  note: string | null;
  deleted_at: string | null;
  name: string;
  unit: string;
  area: string;
}
export interface StockSummary {
  active_types: number;
  total_balance: number;
  below_minimum: number;
  out_of_stock: number;
}

const num = (value: unknown): number => Number(value);
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
/** A `timestamp` column the way PDO hands it to PHP ("2026-10-21 03:00:00"). */
const stamp = (value: unknown): string | null => (value instanceof Date ? value.toISOString().slice(0, 19).replace('T', ' ') : null);
const day = (value: unknown): string => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value));
const set = (value: unknown): boolean => value !== undefined && value !== null; // PHP isset()

/**
 * PPE stock arithmetic (Laravel `PpeStockService`). The balance is NEVER stored: it is `received (not deleted) - issued`
 * per area / item / size, computed by one set-based aggregate. Balance-changing writes (receipts, issues) run in `write()`:
 * one transaction holding a global transaction-level advisory lock, so two parallel Outs cannot both see the same balance.
 * (`pg_advisory_xact_lock` is released at COMMIT / ROLLBACK, so it is safe behind PgBouncer in transaction mode.)
 * An Out above the balance is allowed only with a written reason (see PpeIssueService); that is the only way a balance goes negative.
 */
@Injectable()
export class PpeStockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
  ) {}

  /** `PpeStockService::write`: serialise balance-changing writes across receipts and issues. */
  write<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STOCK_LOCK_KEY}::bigint)`;
        return work(tx);
      },
      { timeout: 30_000, maxWait: 15_000 },
    );
  }

  /** `[scope SQL]` for the movements: the viewer's areas AND the optional `area_id` filter. */
  private scopeSql(ids: bigint[] | null, areaFilter: bigint | null | undefined): Prisma.Sql {
    const clauses: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (ids !== null) clauses.push(ids.length > 0 ? Prisma.sql`area_id IN (${Prisma.join(ids)})` : Prisma.sql`FALSE`);
    if (areaFilter !== undefined) clauses.push(areaFilter === null ? Prisma.sql`FALSE` : Prisma.sql`area_id = ${areaFilter}`);
    return Prisma.join(clauses, ' AND ');
  }

  /**
   * The stock card query as `[SELECT ... FROM (...) AS stock WHERE ...]`: one row per item / size (the item's configured sizes,
   * the empty size and every historical size that has transactions). A user without areas, or filtering by an area they do not
   * have, gets no rows (the variants alone would list every active item with zeros).
   */
  private async stockSql(user: AreaUser, filters: InventoryFilters): Promise<Prisma.Sql> {
    const scope = await this.areas.visibleTo(user);
    const ids = 'area_id' in scope ? scope.area_id.in : null;
    const areaFilter = set(filters.area_id) ? toBigIntId(filters.area_id) : undefined;
    const movementScope = this.scopeSql(ids, areaFilter);
    const deny = ids !== null && (ids.length === 0 || (areaFilter !== undefined && (areaFilter === null || !ids.includes(areaFilter))));

    const outer: Prisma.Sql[] = [deny ? Prisma.sql`FALSE` : Prisma.sql`TRUE`];
    if (set(filters.ppe_item_id)) outer.push(this.idEquals('ppe_item_id', filters.ppe_item_id));
    if (set(filters.ppe_category_id)) outer.push(this.idEquals('ppe_category_id', filters.ppe_category_id));
    if (set(filters.status)) outer.push(Prisma.sql`status = ${filters.status}`);
    if (Object.prototype.hasOwnProperty.call(filters, 'size')) outer.push(Prisma.sql`size = ${filters.size ?? ''}`);
    if (set(filters.search) && filters.search !== '')
      outer.push(Prisma.sql`name ILIKE ${`%${escapeLike((filters.search as string).trim())}%`}`);

    return Prisma.sql`SELECT * FROM (WITH movements AS (
        SELECT area_id, ppe_item_id, size, qty::bigint AS received, 0::bigint AS issued FROM ppe_receipts WHERE deleted_at IS NULL
        UNION ALL SELECT area_id, ppe_item_id, size, 0::bigint, qty::bigint FROM ppe_issues
      ), totals AS (
        SELECT ppe_item_id, size, SUM(received) AS received, SUM(issued) AS issued
        FROM movements WHERE ${movementScope} GROUP BY ppe_item_id, size
      ), variants AS (
        SELECT p.id AS ppe_item_id, v.size FROM ppe_items p CROSS JOIN LATERAL
          jsonb_array_elements_text(COALESCE(p.sizes::jsonb, '[]'::jsonb) || '[""]'::jsonb) AS v(size)
        UNION SELECT ppe_item_id, size FROM totals
      ) SELECT p.id AS ppe_item_id, p.name, p.unit, p.is_active, p.deleted_at AS item_deleted_at, v.size,
        c.id AS ppe_category_id, c.name AS category, c.sort_order AS category_order,
        COALESCE(t.received, 0)::bigint AS received, COALESCE(t.issued, 0)::bigint AS issued,
        (COALESCE(t.received, 0) - COALESCE(t.issued, 0))::bigint AS balance, COALESCE(p.min_stock, 0) AS minimum,
        CASE WHEN COALESCE(t.received, 0) - COALESCE(t.issued, 0) <= 0 THEN 'Out of stock'
          WHEN COALESCE(t.received, 0) - COALESCE(t.issued, 0) < COALESCE(p.min_stock, 0) THEN 'Below minimum' ELSE 'OK' END AS status
        FROM variants v JOIN ppe_items p ON p.id = v.ppe_item_id JOIN ppe_categories c ON c.id = p.ppe_category_id
        LEFT JOIN totals t ON t.ppe_item_id = v.ppe_item_id AND t.size = v.size
        WHERE ((p.deleted_at IS NULL AND p.is_active) OR t.received IS NOT NULL OR t.issued IS NOT NULL)
        AND (v.size <> '' OR jsonb_array_length(COALESCE(p.sizes::jsonb, '[]'::jsonb)) = 0 OR t.received IS NOT NULL OR t.issued IS NOT NULL)
      ) AS stock WHERE ${Prisma.join(outer, ' AND ')}`;
  }

  /** `col = <id>`; an id beyond bigint matches nothing. */
  private idEquals(column: 'ppe_item_id' | 'ppe_category_id', value: unknown): Prisma.Sql {
    const key = toBigIntId(value);
    return key === null ? Prisma.sql`FALSE` : Prisma.sql`${Prisma.raw(column)} = ${key}`;
  }

  /** One page of the stock cards, ordered category, name, size. */
  async rows(db: Db, user: AreaUser, filters: InventoryFilters, page?: { limit: number; offset: number }): Promise<StockRow[]> {
    const source = await this.stockSql(user, filters);
    const paging = page ? Prisma.sql`LIMIT ${page.limit} OFFSET ${page.offset}` : Prisma.empty;
    const rows = await db.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`SELECT * FROM (${source}) AS s ORDER BY category_order, name, size ${paging}`,
    );
    return rows.map((r) => ({
      ppe_item_id: num(r.ppe_item_id),
      name: r.name as string,
      unit: r.unit as string,
      is_active: r.is_active as boolean,
      item_deleted_at: stamp(r.item_deleted_at),
      size: r.size as string,
      ppe_category_id: num(r.ppe_category_id),
      category: r.category as string,
      category_order: num(r.category_order),
      received: num(r.received),
      issued: num(r.issued),
      balance: num(r.balance),
      minimum: num(r.minimum),
      status: r.status as string,
    }));
  }

  async count(db: Db, user: AreaUser, filters: InventoryFilters): Promise<number> {
    const source = await this.stockSql(user, filters);
    const [row] = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS n FROM (${source}) AS s`);
    return num(row.n);
  }

  /** `PpeStockService::summary`: only the `area_id` filter counts (the tiles ignore the table's drill-down). */
  async summary(db: Db, user: AreaUser, filters: InventoryFilters): Promise<StockSummary> {
    const source = await this.stockSql(user, set(filters.area_id) ? { area_id: filters.area_id } : {});
    const [row] = await db.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`SELECT COUNT(DISTINCT ppe_item_id) FILTER (WHERE is_active AND item_deleted_at IS NULL) AS active_types,
        COALESCE(SUM(balance), 0) AS total_balance,
        COUNT(*) FILTER (WHERE status = 'Below minimum' AND is_active AND item_deleted_at IS NULL) AS below_minimum,
        COUNT(*) FILTER (WHERE status = 'Out of stock' AND is_active AND item_deleted_at IS NULL) AS out_of_stock
        FROM (${source}) AS s`,
    );
    return {
      active_types: num(row.active_types),
      total_balance: num(row.total_balance),
      below_minimum: num(row.below_minimum),
      out_of_stock: num(row.out_of_stock),
    };
  }

  /** Dashboard (M9): display names ("Name (size)") of the first active, undeleted cards with this status, ordered by name then size. */
  async exampleNames(db: Db, user: AreaUser, areaId: string | undefined, status: string, limit: number): Promise<string[]> {
    const source = await this.stockSql(user, set(areaId) ? { area_id: areaId, status } : { status });
    const rows = await db.$queryRaw<{ name: string; size: string | null }[]>(
      Prisma.sql`SELECT name, size FROM (${source}) AS s WHERE is_active AND item_deleted_at IS NULL ORDER BY name, size LIMIT ${limit}`,
    );
    return rows.map((r) => ((r.size ?? '') === '' ? r.name : `${r.name} (${r.size})`));
  }

  /** `PpeIssueService::balance`: the balance of one area / item / size card (0 when there is no card). */
  async balance(db: Db, user: AreaUser, areaId: bigint, itemId: bigint, size: string): Promise<number> {
    const rows = await this.rows(db, user, { area_id: String(areaId), ppe_item_id: String(itemId), size });
    return rows[0]?.balance ?? 0;
  }

  // ---------- ledger ----------

  /**
   * `PpeStockService::ledgerQuery` filters as one SQL fragment. Out rows remain issued even when their worker resigns, is deleted
   * or the issue is soft-deleted; `trashed=only` shows the deleted receipts (and no Out).
   */
  private async ledgerSql(user: AreaUser, f: InventoryFilters): Promise<Prisma.Sql> {
    const trashedOnly = f.trashed === 'only' && user.role === ROLE_OWNER; // deleted receipts: Super Admin only
    const scope = await this.areas.visibleTo(user);
    const ids = 'area_id' in scope ? scope.area_id.in : null;
    const where: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (ids !== null) where.push(ids.length > 0 ? Prisma.sql`m.area_id IN (${Prisma.join(ids)})` : Prisma.sql`FALSE`);
    for (const [column, value] of [
      ['area_id', f.area_id],
      ['ppe_item_id', f.ppe_item_id],
      ['worker_id', f.worker_id],
    ] as const) {
      if (!set(value)) continue;
      const key = toBigIntId(value);
      where.push(key === null ? Prisma.sql`FALSE` : Prisma.sql`${Prisma.raw(`m.${column}`)} = ${key}`);
    }
    if (set(f.type)) where.push(Prisma.sql`m.type = ${f.type}`);
    if (Object.prototype.hasOwnProperty.call(f, 'size')) where.push(Prisma.sql`m.size = ${f.size ?? ''}`);
    if (set(f.date_from) && f.date_from !== '') where.push(Prisma.sql`m.date >= ${f.date_from}::date`);
    if (set(f.date_to) && f.date_to !== '') where.push(Prisma.sql`m.date <= ${f.date_to}::date`);
    if (set(f.search) && f.search !== '') {
      const like = `%${escapeLike((f.search as string).trim())}%`;
      where.push(Prisma.sql`(p.name ILIKE ${like} OR m.who ILIKE ${like} OR m.reference ILIKE ${like} OR m.note ILIKE ${like})`);
    }
    const receipts = Prisma.sql`SELECT r.id, 'In' AS type, r.date, r.area_id, r.ppe_item_id, r.size, r.qty,
      r.received_by AS who, NULL::bigint AS worker_id, NULL::varchar AS reference, NULL::text AS note, r.deleted_at
      FROM ppe_receipts r WHERE ${trashedOnly ? Prisma.sql`r.deleted_at IS NOT NULL` : Prisma.sql`r.deleted_at IS NULL`}`;
    const issues = Prisma.sql`SELECT r.id, 'Out' AS type, r.date, r.area_id, r.ppe_item_id, r.size, r.qty,
      w.name AS who, r.worker_id, r.reason AS reference, r.note, NULL::timestamp AS deleted_at
      FROM ppe_issues r LEFT JOIN workers w ON w.id = r.worker_id ${trashedOnly ? Prisma.sql`WHERE FALSE` : Prisma.empty}`;
    return Prisma.sql`FROM (${receipts} UNION ALL ${issues}) AS m JOIN ppe_items p ON p.id = m.ppe_item_id
      JOIN areas a ON a.id = m.area_id WHERE ${Prisma.join(where, ' AND ')}`;
  }

  async ledgerRows(db: Db, user: AreaUser, filters: InventoryFilters, page: { limit: number; offset: number }): Promise<LedgerRow[]> {
    const from = await this.ledgerSql(user, filters);
    const rows = await db.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`SELECT m.*, p.name, p.unit, a.name AS area ${from}
        ORDER BY m.date DESC, m.id DESC, m.type ASC LIMIT ${page.limit} OFFSET ${page.offset}`,
    );
    return rows.map((r) => ({
      id: num(r.id),
      type: r.type as string,
      date: day(r.date),
      area_id: num(r.area_id),
      ppe_item_id: num(r.ppe_item_id),
      size: r.size as string,
      qty: num(r.qty),
      who: (r.who as string | null) ?? null,
      worker_id: numOrNull(r.worker_id),
      reference: (r.reference as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      deleted_at: stamp(r.deleted_at),
      name: r.name as string,
      unit: r.unit as string,
      area: r.area as string,
    }));
  }

  async ledgerCount(db: Db, user: AreaUser, filters: InventoryFilters): Promise<number> {
    const from = await this.ledgerSql(user, filters);
    const [row] = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS n ${from}`);
    return num(row.n);
  }
}
