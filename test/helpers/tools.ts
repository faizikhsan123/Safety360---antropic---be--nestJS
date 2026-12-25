import type { PrismaService } from '../../src/prisma/prisma.service';

/** Masters the tool tests need: a category, three tools, the "Standard personal kit" template, workers of two areas. */
export interface ToolWorld {
  gas: number;
  ic: number;
  category: number;
  tool: { gloves: number; harness: number; retired: number };
  template: number;
  position: number;
  /** gas: a, b (Active), c (Resigned 2026-06-30); ic: d (Active) */
  worker: { a: number; b: number; c: number; d: number };
}

const day = (value: string) => new Date(`${value}T00:00:00Z`);
const id = (row: Record<string, unknown>) => Number(row.id);

export async function seedToolWorld(prisma: PrismaService, areas: { gas: number; ic: number }): Promise<ToolWorld> {
  const category = id(await prisma.db.tool_categories.store({ name: 'Hand tools', status: 'Active', sort_order: 1 }));
  const tool = async (name: string, min: number, status = 'Active') =>
    id(
      await prisma.db.tools.store({
        name,
        code: name.toUpperCase().slice(0, 4),
        unit: 'pcs',
        min_stock: min,
        status,
        tool_category_id: BigInt(category),
      }),
    );
  const tools = { gloves: await tool('Gloves', 5), harness: await tool('Harness', 0), retired: await tool('Old wrench', 0, 'Inactive') };
  const template = id(await prisma.db.tool_templates.store({ name: 'Standard personal kit', notes: null }));
  const items: [string, number][] = [
    ['Gloves', 1],
    ['Harness', 1],
    ['Torch', 2],
  ];
  let sort = 0;
  for (const [name, quantity] of items) {
    sort += 1;
    await prisma.db.tool_template_items.store({ tool_template_id: BigInt(template), name, quantity, sort_order: sort });
  }
  const position = id(
    await prisma.db.positions.store({ name: 'Tech', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' }),
  );
  const mk = async (uid: string, area: number, status: string, join: string, end: string | null) =>
    id(
      await prisma.db.workers.store({
        uid,
        name: `Worker ${uid}`,
        short_name: uid,
        gender: 'M',
        domicile_ring: 'Ring 1',
        address: 'Gresik',
        area_id: BigInt(area),
        position_id: BigInt(position),
        join_date: day(join),
        status,
        ...(end ? { end_date: day(end) } : {}),
      }),
    );
  const worker = {
    a: await mk('VTS-A', areas.gas, 'Active', '2025-01-01', null),
    b: await mk('VTS-B', areas.gas, 'Active', '2025-01-01', null),
    c: await mk('VTS-C', areas.gas, 'Resigned', '2025-01-01', '2026-06-30'),
    d: await mk('VTS-D', areas.ic, 'Active', '2025-01-01', null),
  };
  return { ...areas, category, tool: tools, template, position, worker };
}
