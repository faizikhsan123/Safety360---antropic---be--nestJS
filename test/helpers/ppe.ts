import type { PrismaService } from '../../src/prisma/prisma.service';

/** Masters the PPE tests need: check types with criteria, items (sized / unsized), workers of two areas, a plant area. */
export interface PpeWorld {
  gas: number;
  ic: number;
  plant: number;
  category: number;
  type: { helmet: number; gloves: number };
  /** criterion ids by check type, in sort order */
  criteria: { helmet: number[]; gloves: number[] };
  item: { helmet: number; gloves: number; retired: number };
  /** gas: a, b (Active), c (Resigned 2026-06-30); ic: d (Active) */
  worker: { a: number; b: number; c: number; d: number };
  position: number;
}

const day = (value: string) => new Date(`${value}T00:00:00Z`);
const id = (row: Record<string, unknown>) => Number(row.id);

export async function seedPpeWorld(prisma: PrismaService, areas: { gas: number; ic: number }): Promise<PpeWorld> {
  const plant = id(await prisma.db.plant_areas.store({ name: 'Acid', sort_order: 1 }));
  const category = id(await prisma.db.ppe_categories.store({ name: 'Head protection', sort_order: 1 }));
  const helmetType = id(await prisma.db.ppe_check_types.store({ name: 'Helmet' }));
  const glovesType = id(await prisma.db.ppe_check_types.store({ name: 'Gloves' }));
  const crit = async (typeId: number, text: string, sort: number) =>
    id(await prisma.db.ppe_criteria.store({ ppe_check_type_id: BigInt(typeId), text, sort_order: sort }));
  const criteria = {
    helmet: [await crit(helmetType, 'Shell intact', 1), await crit(helmetType, 'Strap intact', 2)],
    gloves: [await crit(glovesType, 'No tears', 1)],
  };
  const item = async (name: string, sizes: string[], min: number | null, active = true) =>
    id(
      await prisma.db.ppe_items.store({
        name,
        unit: 'pcs',
        sizes,
        min_stock: min,
        is_active: active,
        ppe_category_id: BigInt(category),
      }),
    );
  const items = {
    helmet: await item('Helmet', ['S', 'M', 'L'], 5),
    gloves: await item('Gloves', [], null),
    retired: await item('Old goggles', [], null, false),
  };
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
  return { ...areas, plant, category, type: { helmet: helmetType, gloves: glovesType }, criteria, item: items, worker, position };
}
