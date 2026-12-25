import type { PrismaService } from '../../src/prisma/prisma.service';

/** People, contracts and incident types for the M8 tests (statistics, TBM, Social & HR). */
export interface PeopleWorld {
  gas: number;
  ic: number;
  position: { tech: number; lead: number; helper: number };
  /** Seven Gas workers who count as manpower in August 2026, one who resigned on 2026-06-30 and one who joins on 2026-09-01. */
  gasWorkers: number[];
  gasResigned: number;
  gasLater: number;
  /** Five I&C workers. */
  icWorkers: number[];
  contract: { gas: number; ic: number };
  type: Record<string, number>;
}

const day = (value: string) => new Date(`${value}T00:00:00Z`);
const id = (row: Record<string, unknown>) => Number(row.id);

/** [name, counts_as_accident, requires_description] */
const TYPES: [string, boolean, boolean][] = [
  ['Fatality', true, false],
  ['Near miss', false, false],
  ['Lost Time Injury', true, false],
  ['Medical Treatment Case', true, false],
  ['First Aid', false, false],
  ['Property Damage', false, false],
  ['Fire', false, false],
  ['Violation against Contractor Workers', false, false],
  ['Other', false, true],
];

export async function seedPeopleWorld(prisma: PrismaService, areas: { gas: number; ic: number }): Promise<PeopleWorld> {
  const position = {
    tech: id(
      await prisma.db.positions.store({ name: 'Technician', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' }),
    ),
    lead: id(
      await prisma.db.positions.store({ name: 'Supervisor', stat_group: 'Supervisor', tna_group: 'SPV', shr_group: 'Management Level' }),
    ),
    helper: id(await prisma.db.positions.store({ name: 'Helper', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Helper' })),
  };
  const worker = async (uid: string, area: number, positionId: number, join: string, extra: Record<string, unknown> = {}) =>
    id(
      await prisma.db.workers.store({
        uid,
        name: `Worker ${uid}`,
        short_name: uid,
        gender: 'M',
        domicile_ring: 'Ring 1',
        address: 'Gresik',
        area_id: BigInt(area),
        position_id: BigInt(positionId),
        join_date: day(join),
        status: 'Active',
        ...extra,
      }),
    );
  const gasWorkers: number[] = [];
  gasWorkers.push(await worker('VTS-0198', areas.gas, position.lead, '2025-01-01'));
  for (let i = 1; i <= 6; i++) gasWorkers.push(await worker(`VTS-01${String(i).padStart(2, '0')}`, areas.gas, position.tech, '2025-01-01'));
  const gasResigned = await worker('VTS-0120', areas.gas, position.tech, '2025-01-01', { status: 'Resigned', end_date: day('2026-06-30') });
  const gasLater = await worker('VTS-0247', areas.gas, position.tech, '2026-09-01');
  const icWorkers: number[] = [];
  for (let i = 1; i <= 5; i++)
    icWorkers.push(await worker(`VTS-03${String(i).padStart(2, '0')}`, areas.ic, i === 1 ? position.lead : position.tech, '2025-01-01'));

  const contract = async (code: string, area: number, plan: number) =>
    id(
      await prisma.db.contracts.store({
        number: `C-${code}`,
        description: `Service ${code}`,
        client: 'PT Client',
        owner_department: 'Smelter',
        start_date: day('2026-01-01'),
        end_date: day('2026-12-31'),
        manpower_plan: plan,
        area_id: BigInt(area),
      }),
    );
  const type: Record<string, number> = {};
  let order = 0;
  for (const [name, accident, describe] of TYPES) {
    type[name] = id(
      await prisma.db.incident_types.store({
        name,
        counts_as_accident: accident,
        requires_description: describe,
        sort_order: (order += 1),
      }),
    );
  }
  return {
    ...areas,
    position,
    gasWorkers,
    gasResigned,
    gasLater,
    icWorkers,
    contract: { gas: await contract('GAS', areas.gas, 9), ic: await contract('IC', areas.ic, 6) },
    type,
  };
}
