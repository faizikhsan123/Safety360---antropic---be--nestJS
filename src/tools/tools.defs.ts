import { inList } from '../common/validation/rules';
import { iso, num, ymd } from '../master/master.casts';
import { asInput, MasterRules, normaliseIntegers } from '../master/master.rules';
import type { Json, MasterDef, Row } from '../master/master.types';
import type { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { STATUSES } from './tools.constants';

/**
 * The two list / detail engines of M7 that ride on the generic master engine (MasterService) WITHOUT being among its 13 slugs:
 * the tool catalog (global) and the tool receipts (area scoped; their writes are custom because they run under the stock lock).
 */
export function buildToolDefs(prisma: PrismaService): { tools: MasterDef; receipts: MasterDef } {
  const rules = new MasterRules(prisma);
  const table = (name: string) => (prisma.db as unknown as Record<string, { findMany(a: unknown): Promise<Row[]> }>)[name];
  async function related(name: string, ids: unknown[], select: string[]): Promise<Map<number, Row>> {
    const unique = [...new Set(ids.filter((id) => id !== null && id !== undefined).map((id) => BigInt(id as bigint)))];
    if (unique.length === 0) return new Map();
    const rows = await table(name).findMany({
      where: { id: { in: unique }, ...WITH_TRASHED },
      select: Object.fromEntries(select.map((c) => [c, true])),
    });
    return new Map(rows.map((r) => [Number(r.id), r]));
  }
  const pick = (map: Map<number, Row>, id: unknown, cols: string[]): Json | null => {
    const row = id === null || id === undefined ? undefined : map.get(Number(id));
    return row ? Object.fromEntries(cols.map((c) => [c, c === 'id' ? Number(row[c]) : row[c]])) : null;
  };

  const tools: MasterDef = {
    slug: 'tools',
    model: 'tools',
    subject: 'Tool',
    uniqueField: 'name',
    fields: { name: 'string', code: 'string', unit: 'string', tool_category_id: 'id', min_stock: 'int', status: 'string', notes: 'string' },
    searchable: ['name', 'code'],
    sortable: ['name', 'code', 'unit', 'min_stock', 'status'],
    defaultSort: [{ field: 'name', dir: 'asc' }],
    exactFilters: { tool_category_id: 'id', status: 'string' },
    includes: [],
    beforeCreate: (data) => {
      data.status ??= 'Active';
      data.min_stock ??= 0;
      return Promise.resolve();
    },
    request: (body, ctx) => {
      const input = asInput(body);
      normaliseIntegers(input, ['tool_category_id', 'min_stock']);
      if (input.code === '') input.code = null;
      const unchanged = ctx.existing !== null && String(ctx.existing.tool_category_id) === String(input.tool_category_id);
      return {
        input,
        spec: {
          name: ['required', 'string', 'max:150', rules.uniqueCi('tools', 'name', ctx.id, { liveOnly: true })],
          code: ['nullable', 'string', 'max:40', rules.uniqueCi('tools', 'code', ctx.id, { liveOnly: true })],
          unit: ['required', 'string', 'max:30'],
          tool_category_id: [
            'required',
            'integer',
            rules.reference('tool_categories', 'tool_category_id', ctx.existing, input),
            // ToolRequest::after: a new assignment needs an Active category (only reached once the reference exists)
            async (value, c) => {
              if (unchanged || !/^\d{1,18}$/.test(String(value))) return null;
              const category = await prisma.db.tool_categories.findFirst({ where: { id: BigInt(String(value)) } });
              return category && category.status !== 'Active' ? c.message('active', 'Choose an Active category.') : null;
            },
          ],
          min_stock: ['nullable', 'integer', 'min:0', 'max:1000000'],
          status: ['sometimes', 'string', inList(STATUSES)],
          notes: ['nullable', 'string', 'max:1000'],
        },
      };
    },
    present: async (rows) => {
      const categories = await related(
        'tool_categories',
        rows.map((r) => r.tool_category_id),
        ['id', 'name'],
      );
      return rows.map((r) => ({
        id: num(r.id),
        name: r.name,
        code: r.code ?? null,
        unit: r.unit,
        min_stock: r.min_stock,
        status: r.status,
        notes: r.notes ?? null,
        tool_category_id: num(r.tool_category_id),
        category: pick(categories, r.tool_category_id, ['id', 'name']),
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
        deleted_at: iso(r.deleted_at),
      }));
    },
  };

  const receipts: MasterDef = {
    slug: 'tool-receipts',
    model: 'tool_receipts',
    subject: 'ToolReceipt',
    uniqueField: 'id',
    fields: {},
    searchable: ['received_by'],
    sortable: ['date', 'qty'],
    defaultSort: [{ field: 'date', dir: 'desc' }],
    exactFilters: { area_id: 'id', tool_id: 'id' },
    includes: [],
    areaScoped: true,
    request: () => {
      throw new Error('tool receipts are written by ToolReceiptsService');
    },
    present: async (rows) => {
      const [areas, items] = await Promise.all([
        related(
          'areas',
          rows.map((r) => r.area_id),
          ['id', 'name'],
        ),
        related(
          'tools',
          rows.map((r) => r.tool_id),
          ['id', 'name', 'unit'],
        ),
      ]);
      return rows.map((r) => ({
        id: num(r.id),
        date: ymd(r.date),
        area_id: num(r.area_id),
        area: pick(areas, r.area_id, ['id', 'name']),
        tool_id: num(r.tool_id),
        tool: pick(items, r.tool_id, ['id', 'name', 'unit']),
        qty: r.qty,
        received_by: r.received_by,
        received_by_worker_id: num(r.received_by_worker_id),
        supplier: r.supplier ?? null,
        note: r.note ?? null,
        created_at: iso(r.created_at),
        updated_at: iso(r.updated_at),
        deleted_at: iso(r.deleted_at),
      }));
    },
  };
  return { tools, receipts };
}
