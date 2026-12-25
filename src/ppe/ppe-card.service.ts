import { Injectable, NotFoundException } from '@nestjs/common';
import { AreaAccessService, type AreaUser } from '../areas/area-access.service';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { Prisma } from '../generated/prisma/client';
import { iso, ymd } from '../master/master.casts';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { normalizeQuery } from '../training/normalize-query';
import { validate, inList, type Spec } from '../common/validation/rules';
import { escapeLike } from './ppe-stock.logic';
import { keyedArray } from './ppe.rules';

type Row = Record<string, unknown>;
export type Json = Record<string, unknown>;
const n = (value: unknown): number => Number(value);

/** `PpeWorkerCardResource::worker`: the trimmed worker (no address, domicile ring, gender or audit columns: data minimisation). */
function workerJson(
  w: {
    id: bigint;
    uid: string;
    name: string;
    short_name: string;
    join_date: Date;
    status: string;
    end_date: Date | null;
    position_id: bigint;
    area_id: bigint;
    deleted_at: Date | null;
  },
  area: { id: bigint; name: string } | undefined,
  position: { id: bigint; name: string } | undefined,
): Json {
  return {
    id: n(w.id),
    uid: w.uid,
    name: w.name,
    short_name: w.short_name,
    join_date: ymd(w.join_date),
    status: w.status,
    end_date: ymd(w.end_date),
    position_id: n(w.position_id),
    area_id: n(w.area_id),
    deleted_at: iso(w.deleted_at),
    area: area ? { id: n(area.id), name: area.name } : null,
    position: position ? { id: n(position.id), name: position.name } : null,
  };
}

/** PPE distribution list (one row per worker) and a worker's full PPE card (Laravel `PpeCardService`). Area scoped; archived workers stay readable. */
@Injectable()
export class PpeCardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: AreaAccessService,
  ) {}

  /** `PpeDistributionRequest::filters` */
  private async filters(raw: Record<string, unknown>) {
    const query = normalizeQuery(raw) as Row;
    const spec: Spec = {
      filter: ['sometimes', keyedArray],
      'filter.area_id': ['nullable', 'integer', 'min:1'],
      'filter.status': ['nullable', inList(['Active', 'Resigned', 'Inactive', 'all'])],
      'filter.search': ['nullable', 'string', 'max:255'],
      'filter.worker_id': ['nullable', 'integer', 'min:1'],
      page: ['sometimes', 'integer', 'min:1'],
      per_page: ['sometimes', 'integer', 'min:1', 'max:100'],
    };
    await validate(query, spec);
    const filter = (query.filter !== null && typeof query.filter === 'object' ? query.filter : {}) as Row;
    return {
      filter: {
        area_id: filter.area_id as string | null | undefined,
        status: filter.status as string | null | undefined,
        search: filter.search as string | null | undefined,
        worker_id: filter.worker_id as string | null | undefined,
      },
      page: query.page === undefined ? 1 : Number(query.page),
      perPage: query.per_page === undefined ? 25 : Number(query.per_page),
      query,
    };
  }

  /** `workersQuery`: workers (archived included) with their distribution totals; the default status filter is Active. */
  async distribution(user: AreaUser, rawQuery: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const { filter, page, perPage, query } = await this.filters(rawQuery);
    const status = filter.status ?? 'Active';
    const where: Prisma.workersWhereInput[] = [{ ...WITH_TRASHED }, await this.areas.visibleTo(user)];
    if (status !== 'all') where.push(status === 'Active' ? { status, deleted_at: null } : { status });
    const area = filter.area_id == null ? undefined : toBigIntId(filter.area_id);
    if (area === null) where.push({ id: { in: [] } });
    else if (area !== undefined) where.push({ area_id: area });
    const worker = filter.worker_id == null ? undefined : toBigIntId(filter.worker_id);
    if (worker === null) where.push({ id: { in: [] } });
    else if (worker !== undefined) where.push({ id: worker });
    if (filter.search) {
      const like = { contains: escapeLike(filter.search.trim()), mode: 'insensitive' as const };
      where.push({ OR: [{ name: like }, { uid: like }] });
    }
    const condition: Prisma.workersWhereInput = { AND: where };
    // @area-scope-exempt: `condition` ANDs the area scope (areas.visibleTo)
    const total = await this.prisma.db.workers.count({ where: condition });
    const workers = await this.prisma.db.workers.findMany({
      where: condition,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (page - 1) * perPage,
      take: perPage,
    });
    const ids = workers.map((w) => w.id);
    const [issues, na, areas, positions] =
      ids.length === 0
        ? [[], [], [], []]
        : await Promise.all([
            // @area-scope-exempt: aggregate over the issues of workers already resolved through the area scope
            this.prisma.$queryRaw<
              Row[]
            >(Prisma.sql`SELECT worker_id, COUNT(*) AS distributions, COUNT(DISTINCT ppe_item_id) AS items_received, SUM(qty) AS quantity_received, MAX(date)::text AS last_received
        FROM ppe_issues WHERE worker_id = ANY(${ids}::bigint[]) GROUP BY worker_id`),
            this.prisma.db.ppe_not_applicable.groupBy({ by: ['worker_id'], where: { worker_id: { in: ids } }, _count: { _all: true } }),
            this.prisma.db.areas.findMany({
              where: { id: { in: [...new Set(workers.map((w) => w.area_id))] }, ...WITH_TRASHED },
              select: { id: true, name: true },
            }),
            this.prisma.db.positions.findMany({
              where: { id: { in: [...new Set(workers.map((w) => w.position_id))] }, ...WITH_TRASHED },
              select: { id: true, name: true },
            }),
          ]);
    const issueBy = new Map(issues.map((r) => [String(r.worker_id), r]));
    const naBy = new Map((na as { worker_id: bigint; _count: { _all: number } }[]).map((r) => [String(r.worker_id), r._count._all]));
    const areaBy = new Map((areas as { id: bigint; name: string }[]).map((a) => [String(a.id), a]));
    const positionBy = new Map((positions as { id: bigint; name: string }[]).map((p) => [String(p.id), p]));
    const items = workers.map((w) => {
      const i = issueBy.get(String(w.id));
      return {
        ...workerJson(w, areaBy.get(String(w.area_id)), positionBy.get(String(w.position_id))),
        archived: w.deleted_at !== null || w.status !== 'Active',
        distributions: i ? n(i.distributions) : 0,
        items_received: i ? n(i.items_received) : 0,
        quantity_received: i ? n(i.quantity_received) : 0,
        last_received: (i?.last_received as string | undefined) ?? null,
        not_applicable: naBy.get(String(w.id)) ?? 0,
      };
    });
    return paginate({ items, total, page, perPage, path, query });
  }

  /** A single worker's complete card: every issue (deleted ones included), the not-applicable marks and the active PPE types. */
  async card(user: AreaUser, id: number): Promise<Json> {
    const key = toBigIntId(id);
    const worker =
      key === null
        ? null
        : await this.prisma.db.workers.findFirst({ where: { ...WITH_TRASHED, AND: [{ id: key }, await this.areas.visibleTo(user)] } });
    if (!worker) throw new NotFoundException(`No query results for model [App\\Models\\Worker] ${String(id)}`);
    const [area, position] = await Promise.all([
      this.prisma.db.areas.findFirst({ where: { id: worker.area_id, ...WITH_TRASHED }, select: { id: true, name: true } }),
      this.prisma.db.positions.findFirst({ where: { id: worker.position_id, ...WITH_TRASHED }, select: { id: true, name: true } }),
    ]);
    // @area-scope-exempt: the worker above was resolved through the user's areas
    const history = await this.prisma.db.ppe_issues.findMany({
      where: { worker_id: worker.id, ...WITH_TRASHED },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    const na = await this.prisma.db.ppe_not_applicable.findMany({ where: { worker_id: worker.id } });
    const naBy = new Map(na.map((r) => [String(r.ppe_item_id), r]));
    const historicalIds = [...new Set([...history.map((h) => h.ppe_item_id), ...na.map((r) => r.ppe_item_id)])];
    const items = await this.prisma.db.ppe_items.findMany({
      where: { ...WITH_TRASHED, OR: [{ deleted_at: null, is_active: true }, { id: { in: historicalIds } }] },
    });
    const categories = await this.prisma.db.ppe_categories.findMany({
      where: { id: { in: [...new Set(items.map((i) => i.ppe_category_id))] }, ...WITH_TRASHED },
    });
    const categoryBy = new Map(categories.map((c) => [String(c.id), c]));
    const sortKey = (i: (typeof items)[number]) =>
      `${String(categoryBy.get(String(i.ppe_category_id))?.sort_order ?? 999999).padStart(6, '0')}${i.name}`;
    const sorted = [...items].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
    return {
      worker: workerJson(worker, area ?? undefined, position ?? undefined),
      archived: worker.deleted_at !== null || worker.status !== 'Active',
      items: sorted.map((i) => {
        const rows = history.filter((h) => h.ppe_item_id === i.id);
        const entries = rows.map((r) => ({ id: n(r.id), date: ymd(r.date), size: r.size, qty: r.qty, reason: r.reason, note: r.note }));
        const category = categoryBy.get(String(i.ppe_category_id));
        const mark = naBy.get(String(i.id));
        return {
          item: { id: n(i.id), name: i.name, sizes: i.sizes ?? [], unit: i.unit, is_active: i.is_active && i.deleted_at === null },
          category: { id: category ? n(category.id) : null, name: category?.name ?? '(not filled in)' },
          count: entries.length,
          quantity: rows.reduce((sum, r) => sum + r.qty, 0),
          last: entries.length > 0 ? entries[entries.length - 1] : null,
          history: entries,
          not_applicable: mark ? { id: n(mark.id), reason: mark.reason } : null,
        };
      }),
    };
  }
}
