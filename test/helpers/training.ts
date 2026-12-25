import { TNA_TRAININGS } from '../fixtures/tna-matrix';
import { expiryFor } from '../../src/master/master.defs';
import { TRAINING_GROUP } from '../../src/master/master-options';
import { resolveRequired } from '../../src/training/training-requirement.logic';
import type { PrismaService } from '../../src/prisma/prisma.service';

export const day = (value: string): Date => new Date(`${value}T00:00:00Z`);

/** `YYYY-MM-DD` + n days. */
export const plusDays = (value: string, n: number): string => new Date(day(value).getTime() + n * 86_400_000).toISOString().slice(0, 10);

/** Carbon `addMonthsNoOverflow` (n may be negative): the same calendar day, clamped to the month end. */
export function plusMonths(value: string, n: number): string {
  const [y, m, d] = value.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/** The six positions of StandaloneMasterSeeder, in id order. Returns name -> id. */
export async function seedPositions(prisma: PrismaService): Promise<Record<string, bigint>> {
  const rows: [string, string, string, string][] = [
    ['Supervisor', 'Supervisor', 'SPV', 'Management Level'],
    ['Safety Officer', 'Safety Officer', 'Safety Officer', 'Skilled Labor'],
    ['Crew Leader', 'Crew Leader', 'Crew Leader', 'Skilled Labor'],
    ['Senior Technician', 'Technician', 'Tech', 'Skilled Labor'],
    ['Technician', 'Technician', 'Tech', 'Skilled Labor'],
    ['Helper', 'Technician', 'Tech', 'Helper'],
  ];
  const out: Record<string, bigint> = {};
  for (const [name, stat_group, tna_group, shr_group] of rows) {
    out[name] = (await prisma.db.positions.store({ name, stat_group, tna_group, shr_group })).id as bigint;
  }
  return out;
}

/** TnaTrainingSeeder: the 24 trainings of the TNA catalog (36 months) and the position requirements ("M"). Returns code|name -> id. */
export async function seedTnaCatalog(prisma: PrismaService, positions: Record<string, bigint>): Promise<Record<string, bigint>> {
  const out: Record<string, bigint> = {};
  for (const [code, name, group, sort_order, requiredBy] of TNA_TRAININGS) {
    const training = await prisma.db.trainings.store({ code, name, group, sort_order, validity_months: 36 });
    out[code ?? name] = training.id as bigint;
    for (const position of requiredBy) {
      await prisma.db.training_requirements.store({ training_id: training.id, position_id: positions[position], is_required: true });
    }
  }
  return out;
}

/** RelatedPeopleSeeder: uid, name, position, area, join date, end date */
const PEOPLE: [string, string, string, 'gas' | 'ic', string, string | null][] = [
  ['VTS-0141', 'Ashabul Kahfi', 'Supervisor', 'gas', '2024-09-25', null],
  ['VTS-0152', 'Meidika Ilhami', 'Crew Leader', 'gas', '2024-10-01', null],
  ['VTS-0233', 'Faiz', 'Safety Officer', 'gas', '2025-08-04', null],
  ['VTS-0198', 'Daffa', 'Technician', 'gas', '2025-02-10', null],
  ['VTS-0247', 'Chaeri', 'Technician', 'gas', '2026-07-04', null],
  ['VTS-0255', 'Shania', 'Technician', 'gas', '2026-07-04', null],
  ['VTS-0260', 'Cevin', 'Technician', 'gas', '2026-07-10', null],
  ['VTS-0120', 'Rama', 'Technician', 'gas', '2024-09-25', '2026-06-30'],
  ['VTS-0125', 'Rhido', 'Technician', 'gas', '2024-09-25', '2026-06-30'],
  ['VTS-0131', 'Cia', 'Technician', 'gas', '2025-01-06', '2026-06-30'],
  ['VTS-0301', 'Bagus Prasetyo', 'Supervisor', 'ic', '2025-03-01', null],
  ['VTS-0302', 'Rizky Ananda', 'Crew Leader', 'ic', '2025-03-01', null],
  ['VTS-0305', 'Dimas Saputra', 'Technician', 'ic', '2025-04-14', null],
  ['VTS-0306', 'Wahyu Hidayat', 'Technician', 'ic', '2025-04-14', null],
  ['VTS-0311', 'Nadia Putri', 'Technician', 'ic', '2025-09-01', null],
];

/** A worker row (all required columns). */
export async function makeWorker(
  prisma: PrismaService,
  w: { uid: string; name: string; position: bigint; area: number; join?: string; end?: string | null; status?: string },
): Promise<number> {
  const row = await prisma.db.workers.store({
    uid: w.uid,
    name: w.name,
    short_name: w.name.split(' ')[0],
    gender: 'M',
    domicile_ring: 'Ring 1',
    address: 'Gresik',
    area_id: BigInt(w.area),
    position_id: w.position,
    join_date: day(w.join ?? '2024-01-01'),
    induction_date: day(w.join ?? '2024-01-02'),
    status: w.status ?? (w.end ? 'Resigned' : 'Active'),
    ...(w.end ? { end_date: day(w.end) } : {}),
  });
  return Number(row.id);
}

/** RelatedPeopleSeeder + the prototype exception of RelatedEquipmentPpeSeeder (Dimas also needs GHS014). Returns uid -> id. */
export async function seedDemoPeople(
  prisma: PrismaService,
  areas: { gas: number; ic: number },
  positions: Record<string, bigint>,
  trainings: Record<string, bigint>,
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [uid, name, position, area, join, end] of PEOPLE) {
    out[uid] = await makeWorker(prisma, { uid, name, position: positions[position], area: areas[area], join, end });
  }
  await prisma.db.training_requirements.store({ worker_id: BigInt(out['VTS-0305']), training_id: trainings.GHS014, is_required: true });
  return out;
}

/**
 * TrainingRecordSeeder (K134): for every demo worker (uid VTS-..., ordered by uid) and every training the worker REQUIRES, one record
 * from the fixed rule slot = (worker no. * 5 + training no. * 3) mod 11, with "today" = AS_OF. Returns the number of rows per kind.
 */
export const AS_OF = '2026-10-21';
export async function seedDemoRecords(
  prisma: PrismaService,
  asOf: string = AS_OF,
): Promise<{ total: number; pass: number; scheduled: number; waiting: number }> {
  const rank = new Map<string, number>(TRAINING_GROUP.map((title, i) => [title, i]));
  const trainings = (await prisma.db.trainings.findMany()).sort(
    (a, b) => (rank.get(a.group) ?? 99) - (rank.get(b.group) ?? 99) || a.sort_order - b.sort_order || Number(a.id - b.id),
  );
  const order = new Map(trainings.map((t, i) => [Number(t.id), i]));
  const workers = (await prisma.db.workers.findMany({ where: { uid: { startsWith: 'VTS-' } } })).sort((a, b) => (a.uid < b.uid ? -1 : 1));
  const counts = { total: 0, pass: 0, scheduled: 0, waiting: 0 };

  for (const [w, worker] of workers.entries()) {
    const positionRules = (
      await prisma.db.training_requirements.findMany({
        where: { position_id: worker.position_id, is_required: true },
        orderBy: { training_id: 'asc' },
      })
    ).map((r) => r.training_id);
    const overrides = new Map(
      (await prisma.db.training_requirements.findMany({ where: { worker_id: worker.id }, orderBy: { id: 'asc' } })).map((r) => [
        Number(r.training_id),
        r.is_required,
      ]),
    );
    const required = resolveRequired(positionRules, overrides)
      .filter((id) => order.has(id))
      .sort((a, b) => (order.get(a) as number) - (order.get(b) as number));

    for (const [i, trainingId] of required.entries()) {
      const training = trainings[order.get(trainingId) as number];
      const slot = (w * 5 + i * 3) % 11;
      const months = training.validity_months;
      let date: string | null = null;
      let scheduled: string | null = null;
      let status = 'done';
      if (slot <= 5) date = plusDays(asOf, -(20 + ((w * 37 + i * 53) % 300)));
      else if (slot === 6) date = months ? plusDays(plusMonths(asOf, -months), 15) : plusDays(asOf, -60);
      else if (slot === 7) date = months ? plusDays(plusMonths(asOf, -months), -40) : plusDays(asOf, -90);
      else if (slot === 8) {
        status = 'scheduled';
        scheduled = plusDays(asOf, 20 + ((w + i) % 30));
      } else if (slot === 9) status = 'waiting';
      else continue;

      const done = status === 'done';
      const expiry = done && date ? expiryFor(date, months) : null;
      await prisma.db.training_records.store({
        worker_id: worker.id,
        training_id: training.id,
        status,
        date: date ? day(date) : null,
        scheduled_date: scheduled ? day(scheduled) : null,
        result: done ? 'pass' : null,
        expiry_date: expiry ? day(expiry) : null,
        provider:
          status === 'waiting'
            ? null
            : training.group === 'Statutory Training'
              ? 'Ministry of Manpower / ESDM'
              : training.group === 'Internal Contractors'
                ? 'External provider'
                : 'PTFI Training Center',
      });
      counts.total++;
      if (done) counts.pass++;
      else if (status === 'scheduled') counts.scheduled++;
      else counts.waiting++;
    }
  }
  return counts;
}
