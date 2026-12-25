import type { PrismaService } from '../../src/prisma/prisma.service';

/** Masters the technical-activity tests need: plant areas, categories, tags and technicians of two areas. */
export interface TechWorld {
  gas: number;
  ic: number;
  plant: { acid: number; hot: number; utility: number; er: number };
  cat: { pm: number; troubleshooting: number };
  tag: Record<string, number>;
  worker: Record<string, number>;
  type: number;
}

const day = (value: string) => new Date(`${value}T00:00:00Z`);

/** [tag, area, plant] */
const TAGS: [string, 'gas' | 'ic', 'acid' | 'hot' | 'utility' | 'er'][] = [
  ['3800-AIT-0001', 'gas', 'acid'],
  ['4823-AIT-2001', 'gas', 'hot'],
  ['4221-AIT-0101', 'gas', 'acid'],
  ['4221-AIT-0102', 'gas', 'acid'],
  ['4221-AIT-0103', 'gas', 'acid'],
  ['4221-AIT-0115', 'gas', 'acid'],
  ['4221-AIT-0117', 'gas', 'acid'],
  ['4891-AIT-0107', 'gas', 'utility'],
  ['4610-AIT-0101', 'ic', 'er'],
];

/** uid, area, status, join date, end date */
const WORKERS: [string, 'gas' | 'ic', string, string, string | null][] = [
  ['VTS-0198', 'gas', 'Active', '2025-01-01', null],
  ['VTS-0152', 'gas', 'Active', '2025-01-01', null],
  ['VTS-0141', 'gas', 'Active', '2025-01-01', null],
  ['VTS-0120', 'gas', 'Resigned', '2025-01-01', '2026-06-30'],
  ['VTS-0247', 'gas', 'Active', '2026-07-03', null],
  ['VTS-0305', 'ic', 'Active', '2025-01-01', null],
];

export async function seedTechWorld(prisma: PrismaService, areas: { gas: number; ic: number }): Promise<TechWorld> {
  const id = (row: Record<string, unknown>) => Number(row.id);
  const type = await prisma.db.instrument_types.store({ name: 'Analyzer' });
  const plant = {
    acid: id(await prisma.db.plant_areas.store({ name: 'Acid', sort_order: 1 })),
    hot: id(await prisma.db.plant_areas.store({ name: 'Hot Metal', sort_order: 2 })),
    utility: id(await prisma.db.plant_areas.store({ name: 'Utility', sort_order: 3 })),
    er: id(await prisma.db.plant_areas.store({ name: 'ER', sort_order: 4 })),
  };
  const cat = {
    pm: id(await prisma.db.activity_categories.store({ name: 'Preventive Maintenance' })),
    troubleshooting: id(await prisma.db.activity_categories.store({ name: 'Troubleshooting' })),
  };
  const tag: Record<string, number> = {};
  for (const [name, area, where] of TAGS) {
    tag[name] = id(
      await prisma.db.equipment.store({
        tag: name,
        component_name: `Analyzer ${name}`,
        location: 'Shelter',
        status: 'Active',
        area_id: BigInt(areas[area]),
        instrument_type_id: type.id,
        plant_area_id: BigInt(plant[where]),
      }),
    );
  }
  const position = await prisma.db.positions.store({
    name: 'Tech',
    stat_group: 'Technician',
    tna_group: 'Tech',
    shr_group: 'Skilled Labor',
  });
  const worker: Record<string, number> = {};
  for (const [uid, area, status, join, end] of WORKERS) {
    worker[uid] = id(
      await prisma.db.workers.store({
        uid,
        name: `Worker ${uid}`,
        short_name: uid,
        gender: 'M',
        domicile_ring: 'Ring 1',
        address: 'Gresik',
        area_id: BigInt(areas[area]),
        position_id: position.id as bigint,
        join_date: day(join),
        status,
        ...(end ? { end_date: day(end) } : {}),
      }),
    );
  }
  return { ...areas, plant, cat, tag, worker, type: Number(type.id) };
}

/** A published checklist template of an area (an inspection needs one). */
export async function seedTemplate(prisma: PrismaService, areaId: number): Promise<bigint> {
  const row = await prisma.checklist_templates.create({
    data: { name: 'Daily', version: 1, status: 'Published', area_id: BigInt(areaId), created_at: new Date(), updated_at: new Date() },
  });
  return row.id;
}

export async function seedInspection(
  prisma: PrismaService,
  areaId: number,
  templateId: bigint,
  date: string,
  status = 'Submitted',
  extra: Record<string, unknown> = {},
): Promise<number> {
  const row = await prisma.inspections.create({
    data: {
      date: day(date),
      area_id: BigInt(areaId),
      location: 'Plant',
      checklist_template_id: templateId,
      template_version: 1,
      status,
      created_at: new Date(),
      updated_at: new Date(),
      ...extra,
    },
  });
  return Number(row.id);
}
