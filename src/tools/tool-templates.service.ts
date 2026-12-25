import { Injectable } from '@nestjs/common';
import { toBigIntId } from '../common/http/numeric-id.pipe';
import { paginate, type Paginated } from '../common/pagination/paginator';
import { check, type Spec } from '../common/validation/rules';
import { validationException } from '../common/validation/validation-factory';
import { Prisma } from '../generated/prisma/client';
import { iso } from '../master/master.casts';
import { asInput } from '../master/master.rules';
import { PrismaService } from '../prisma/prisma.service';
import { escapeLike } from '../ppe/ppe-stock.logic';
import { keyedArray } from '../ppe/ppe.rules';
import { ClockService } from '../common/clock/clock.service';
import { TEMPLATE_MAX_ITEMS } from './tools.constants';
import { listInput, modelNotFound, n, uniqueCiScoped, type Json, type Row } from './tools.support';

/** Tool templates (Laravel `ToolTemplateController` + `ToolTemplateService`): global masters a tool kit inspection copies. */
@Injectable()
export class ToolTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  async list(raw: Record<string, unknown>, path: string): Promise<Paginated<Json>> {
    const { filter, page, perPage, query } = await listInput(raw, {
      filter: ['sometimes', keyedArray],
      'filter.search': ['nullable', 'string', 'max:255'],
      per_page: ['sometimes', 'integer', 'between:1,100'],
      page: ['sometimes', 'integer', 'min:1'],
    });
    const search =
      typeof filter.search === 'string' && filter.search !== ''
        ? Prisma.sql`AND "name" ILIKE ${`%${escapeLike(filter.search)}%`}`
        : Prisma.empty;
    const [{ total }] = await this.prisma.$queryRaw<
      { total: bigint }[]
    >`SELECT COUNT(*) AS total FROM tool_templates WHERE deleted_at IS NULL ${search}`;
    const ids = (
      await this.prisma.$queryRaw<{ id: bigint }[]>`SELECT id FROM tool_templates WHERE deleted_at IS NULL ${search}
        ORDER BY lower(name), id LIMIT ${perPage} OFFSET ${(page - 1) * perPage}`
    ).map((r) => r.id);
    const rows = ids.length === 0 ? [] : await this.prisma.db.tool_templates.findMany({ where: { id: { in: ids } } });
    const byId = new Map(rows.map((r) => [String(r.id), r]));
    const ordered = ids.map((id) => byId.get(String(id))).filter((r): r is NonNullable<typeof r> => r !== undefined);
    const counts = await this.counts(ids);
    return paginate({
      items: ordered.map((r) => this.json(r, counts.get(String(r.id)) ?? 0, null)),
      total: n(total),
      page,
      perPage,
      path,
      query,
    });
  }

  private async counts(ids: bigint[]): Promise<Map<string, number>> {
    if (ids.length === 0) return new Map();
    const groups = await this.prisma.db.tool_template_items.groupBy({
      by: ['tool_template_id'],
      where: { tool_template_id: { in: ids } },
      _count: { _all: true },
    });
    return new Map(groups.map((g) => [String(g.tool_template_id), g._count._all]));
  }

  private json(row: Row, itemsCount: number, items: Row[] | null): Json {
    return {
      id: n(row.id),
      name: row.name,
      notes: row.notes ?? null,
      items_count: itemsCount,
      ...(items === null
        ? {}
        : {
            items: items.map((i) => ({
              id: n(i.id),
              tool_id: i.tool_id === null ? null : n(i.tool_id),
              name: i.name,
              quantity: i.quantity,
              sort_order: i.sort_order,
            })),
          }),
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
  }

  async find(id: number | bigint): Promise<Json> {
    const key = toBigIntId(id);
    const row = key === null ? null : await this.prisma.db.tool_templates.findFirst({ where: { id: key } });
    if (!row) throw modelNotFound('ToolTemplate', id);
    const items = await this.prisma.db.tool_template_items.findMany({
      where: { tool_template_id: row.id },
      orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
    });
    return this.json(row, items.length, items);
  }

  private async validated(body: unknown, create: boolean, ignoreId: number | null): Promise<Row> {
    const input = asInput(body);
    if (Array.isArray(input.items)) input.items = [...(input.items as unknown[])];
    const spec: Spec = {
      name: ['required', 'string', 'max:150', uniqueCiScoped(this.prisma, 'tool_templates', 'name', ignoreId)],
      notes: ['nullable', 'string', 'max:1000'],
      items: [create ? 'required' : 'sometimes', 'array', 'min:1', `max:${TEMPLATE_MAX_ITEMS}`],
      'items.*.name': ['required', 'string', 'max:150'],
      'items.*.quantity': ['required', 'integer', 'min:1', 'max:1000'],
    };
    const errors = await check(input, spec);
    if (Object.keys(errors).length > 0) throw validationException(errors);
    return input;
  }

  async create(body: unknown): Promise<Json> {
    return this.save(null, await this.validated(body, true, null));
  }

  async update(id: number, body: unknown): Promise<Json> {
    return this.save(id, await this.validated(body, false, id));
  }

  private async save(id: number | null, data: Row): Promise<Json> {
    const savedId = await this.prisma.db.$transaction(async (tx) => {
      const attributes = { name: data.name, notes: data.notes ?? null };
      let templateId: bigint;
      if (id === null) {
        templateId = (await tx.tool_templates.store(attributes)).id as bigint;
      } else {
        const key = toBigIntId(id);
        if (key === null) throw modelNotFound('ToolTemplate', id);
        await tx.$queryRaw`SELECT id FROM tool_templates WHERE id = ${key} AND deleted_at IS NULL FOR UPDATE`;
        const row = await tx.tool_templates.findFirst({ where: { id: key } });
        if (!row) throw modelNotFound('ToolTemplate', id);
        await tx.tool_templates.modify(key, attributes);
        templateId = key;
      }
      if (data.items !== undefined && data.items !== null) {
        // replace-all: the old rows are soft deleted in bulk (no per-row model events, like Eloquent's query delete)
        const now = this.clock.nowSeconds();
        await tx.$executeRaw`UPDATE tool_template_items SET deleted_at = ${now}, updated_at = ${now} WHERE tool_template_id = ${templateId} AND deleted_at IS NULL`;
        const catalog = new Map<string, bigint>();
        for (const tool of await tx.tools.findMany({ select: { id: true, name: true } })) catalog.set(tool.name.toLowerCase(), tool.id);
        let position = 0;
        for (const item of data.items as Row[]) {
          position += 1;
          await tx.tool_template_items.store({
            tool_template_id: templateId,
            name: item.name,
            quantity: Number(item.quantity),
            sort_order: position,
            tool_id: catalog.get((item.name as string).toLowerCase()) ?? null,
          });
        }
      }
      return templateId;
    });
    return this.find(savedId);
  }

  async destroy(id: number): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const key = toBigIntId(id);
      if (key === null) throw modelNotFound('ToolTemplate', id);
      await tx.$queryRaw`SELECT id FROM tool_templates WHERE id = ${key} AND deleted_at IS NULL FOR UPDATE`;
      const row = await tx.tool_templates.findFirst({ where: { id: key } });
      if (!row) throw modelNotFound('ToolTemplate', id);
      await tx.tool_templates.trash(key);
    });
  }
}
