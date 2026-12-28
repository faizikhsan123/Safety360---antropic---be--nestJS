/**
 * Port (by intent) of Laravel TechActivityTest (+ the Notif / Result cases, the inspection link case of WorkInspectionTest, the tag
 * history / PMI coverage parts). Excel / PDF exports are M10. Mapping: docs/PARITY.md "Technical activity (M4)".
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClockService } from '../src/common/clock/clock.service';
import { TechAnalyticsService } from '../src/tech-activities/tech-analytics.service';
import {
  Browser,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  VIEWER_PASSWORD,
  createTestApp,
  dropTestAreas,
  resetAuthState,
  resetMasterState,
  seedOwner,
  seedTestAreas,
  seedViewer,
  withEnv,
  type TestContext,
} from './helpers/app';
import { seedInspection, seedTechWorld, seedTemplate, type TechWorld } from './helpers/tech';

const URL = '/api/v1/tech-activities';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

/** The parts of a response the tests read (the body is `any`). */
type Created = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Technical activity (M4)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.40.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: TechWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-tech-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
    });
    ctx = await createTestApp();
    app = ctx.app;
    clock = app.get(ClockService);
  });

  const wipe = async () => {
    await ctx.prisma.$executeRawUnsafe('TRUNCATE tech_activities, inspections, checklist_templates RESTART IDENTITY CASCADE');
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:%'`);
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
  };
  afterAll(async () => {
    clock.unfreeze();
    await wipe();
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await wipe();
    clock.freeze('2026-10-21T03:00:00Z'); // 2026-10-21 10:00 in Asia/Jakarta
    const areas = await seedTestAreas(ctx.prisma);
    w = await seedTechWorld(ctx.prisma, areas);
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const body = (extra: Record<string, unknown> = {}) => ({
    date: '2026-08-12',
    area_id: w.gas,
    issue: 'PMI',
    action: 'Perform Calibration',
    activity_category_id: w.cat.pm,
    maintenance_class: 'PM',
    priority: 'Medium',
    duration_hours: 1.5,
    manpower: 3,
    status: 'Done',
    equipment_ids: [w.tag['3800-AIT-0001']],
    worker_ids: [w.worker['VTS-0198'], w.worker['VTS-0152']],
    ...extra,
  });
  const create = async (extra: Record<string, unknown> = {}, who: Browser = owner) =>
    (await who.post(URL, body(extra)).expect(201)).body.data as Created;
  const ids = async (query: string, who: Browser = owner): Promise<number[]> =>
    ((await who.get(URL + query).expect(200)).body.data as { id: number }[]).map((r) => r.id);
  const icBody = (extra: Record<string, unknown> = {}) =>
    body({ area_id: w.ic, equipment_ids: [w.tag['4610-AIT-0101']], worker_ids: [w.worker['VTS-0305']], ...extra });
  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };
  const history = async (id: number) =>
    (await owner.get(`/api/v1/activity-log?filter[subject_type]=tech-activities&filter[subject_id]=${id}`).expect(200)).body.data as {
      event: string;
      changes: { field: string; old: unknown; new: unknown }[];
    }[];
  const fields = (rows: Awaited<ReturnType<typeof history>>) => rows.flatMap((h) => h.changes.map((c) => c.field));

  // ---------------------------------------------------------------- TechActivityTest

  it('tag date bounds match the history summary, the list and the PMI coverage (cancelled counts in the summary, not in the coverage)', async () => {
    await create({ date: '2026-08-10' });
    const middle = await create({ date: '2026-08-12', status: 'Cancelled' });
    await create({ date: '2026-08-14' });
    const tag = w.tag['3800-AIT-0001'];
    const bounds = '&filter[date_from]=2026-08-12&filter[date_to]=2026-08-12';
    const summary = `/api/v1/equipment/${tag}/activity-summary`;

    const one = (await owner.get(`${summary}?${bounds.slice(1)}`).expect(200)).body.data;
    expect(one).toEqual({
      id: tag,
      tag: '3800-AIT-0001',
      component_name: 'Analyzer 3800-AIT-0001',
      activity_count: 1,
      first_date: '2026-08-12',
      last_date: '2026-08-12',
    });
    expect((await owner.get(`${summary}?filter[date_to]=2026-08-12`).expect(200)).body.data.activity_count).toBe(2);
    expect((await owner.get(`${summary}?filter[date_from]=2026-08-14`).expect(200)).body.data.activity_count).toBe(1);
    expect((await owner.get(`${summary}?filter[date_from]=2026-08-14&filter[date_to]=2026-08-10`).expect(422)).body.errors).toHaveProperty([
      'filter.date_to',
    ]);
    const none = (await owner.get(`${summary}?filter[date_from]=2030-01-01`).expect(200)).body.data;
    expect(none).toMatchObject({ activity_count: 0, first_date: null, last_date: null });

    expect(await ids(`?filter[equipment_id]=${tag}${bounds}`)).toEqual([middle.id]);
    const coverage = (await owner.get('/api/v1/pmi-coverage?filter[year]=2026').expect(200)).body.data;
    expect(coverage.year).toBe(2026);
    const row = coverage.equipment.find((e: { id: number }) => e.id === tag);
    expect(row.counts).toHaveLength(12);
    expect(row.counts[7]).toBe(2); // the cancelled one is not coverage (K88)
    expect(row).toMatchObject({ tag: '3800-AIT-0001', area_id: w.gas });

    const viewer = await makeViewer([w.ic]);
    await viewer.get(`${summary}?${bounds.slice(1)}`).expect(404);
    expect((await viewer.get(`${URL}?filter[equipment_id]=${tag}${bounds}`).expect(200)).body.meta.total).toBe(0);
    // coverage of the viewer lists only the tags of their area
    const own = (await viewer.get('/api/v1/pmi-coverage?filter[year]=2026').expect(200)).body.data.equipment as { area_id: number }[];
    expect(own.length).toBe(1);
    expect(own.every((e) => e.area_id === w.ic)).toBe(true);
  });

  it('PMI coverage validates its filters and tag history needs an existing, visible tag (404 before 422)', async () => {
    for (const q of ['', '?filter[year]=1999', '?filter[year]=2101', '?filter[year]=abc', '?filter[year]=2026&filter[area_id]=x']) {
      await owner.get(`/api/v1/pmi-coverage${q}`).expect(422);
    }
    const byArea = (await owner.get(`/api/v1/pmi-coverage?filter[year]=2026&filter[area_id]=${w.ic}`).expect(200)).body.data.equipment;
    expect(byArea.map((e: { tag: string }) => e.tag)).toEqual(['4610-AIT-0101']);
    const byType = (await owner.get(`/api/v1/pmi-coverage?filter[year]=2026&filter[instrument_type_id]=999999`).expect(200)).body.data
      .equipment;
    expect(byType).toEqual([]);
    await owner.get('/api/v1/equipment/999999/activity-summary?filter[date_from]=bad').expect(404);
    await owner.get(`/api/v1/equipment/${w.tag['3800-AIT-0001']}/activity-summary?filter[date_from]=bad`).expect(422);
    await owner.get('/api/v1/equipment/abc/activity-summary').expect(404);
  });

  it('retired permit routes stay unavailable', async () => {
    await owner.get('/api/v1/mo-ptw').expect(404);
    await owner.post('/api/v1/mo-ptw', {}).expect(404);
    const res = await owner.get('/api/v1/activity-log?filter[subject_type]=mo-ptw&filter[subject_id]=1').expect(422);
    expect(res.body.errors).toHaveProperty(['filter.subject_type']);
  });

  it('a retained technician cannot move before their join date', async () => {
    const created = await create();
    await ctx.prisma.db.workers.modify(w.worker['VTS-0198'], {
      join_date: new Date('2026-08-10T00:00:00Z'),
      status: 'Resigned',
      end_date: new Date('2026-10-01T00:00:00Z'),
    });
    const res = await owner.put(`${URL}/${created.id}`, body({ date: '2026-08-09' })).expect(422);
    expect(res.body.errors.worker_ids[0]).toMatch(/joined after the activity date/);
  });

  it('the removed permit payload is rejected and nothing is written', async () => {
    const res = await owner.post(URL, body({ mo_ptw: { ptw_number: '987' } })).expect(422);
    expect(res.body.errors).toHaveProperty('mo_ptw');
    expect(await ctx.prisma.tech_activities.count()).toBe(0);
  });

  it('owner creates an activity: number, work hours computed (never stored), plant area default from the first tag', async () => {
    const data = await create();
    expect(data.number).toBe('ACT-2026-00001');
    expect(data.date).toBe('2026-08-12');
    expect(data.area).toEqual({ id: w.gas, code: 'T-GAS', name: 'Gas test' });
    expect(data.plant_area).toEqual({ id: w.plant.acid, name: 'Acid' }); // BR-19: from the first tag
    expect(data).toMatchObject({
      maintenance_class: 'PM',
      duration_hours: 1.5,
      manpower: 3,
      work_hours: 4.5,
      photos_count: 0,
      notif: null,
      result: null,
    });
    expect(data.equipment[0]).toEqual({
      id: w.tag['3800-AIT-0001'],
      tag: '3800-AIT-0001',
      component_name: 'Analyzer 3800-AIT-0001',
      plant_area_id: w.plant.acid,
    });
    expect(data.crew.map((c: { uid: string }) => c.uid)).toEqual(['VTS-0198', 'VTS-0152']); // picked order
    expect(data.activity_category.name).toBe('Preventive Maintenance');
    expect(data.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000000Z$/);
    expect(data.deleted_at).toBeNull();
    // key order of the resource (the frontend and the golden diff rely on it)
    expect(Object.keys(data)).toEqual([
      'id', 'number', 'date', 'area', 'plant_area', 'plant_note', 'issue', 'notif', 'action', 'result', 'activity_category',
      'maintenance_class', 'priority', 'duration_hours', 'manpower', 'work_hours', 'status', 'notes', 'equipment', 'crew',
      'photos_count', 'created_at', 'updated_at', 'deleted_at',
    ]); // prettier-ignore
    const columns = await ctx.prisma.$queryRaw<
      { column_name: string }[]
    >`SELECT column_name FROM information_schema.columns WHERE table_name = 'tech_activities'`;
    expect(columns.map((c) => c.column_name)).not.toContain('work_hours');

    expect((await create()).number).toBe('ACT-2026-00002'); // the same year
    expect((await create({ date: '2025-12-31' })).number).toBe('ACT-2025-00001'); // another year

    // explicit plant area wins; the first tag decides the default
    expect((await create({ plant_area_id: w.plant.utility })).plant_area.name).toBe('Utility');
    const second = await create({ plant_area_id: null, equipment_ids: [w.tag['4823-AIT-2001'], w.tag['3800-AIT-0001']] });
    expect(second.plant_area.id).toBe(w.plant.hot);
    expect((await owner.get(`${URL}/${data.id}`).expect(200)).body.data).toMatchObject({ number: 'ACT-2026-00001', work_hours: 4.5 });

    // blame + audit row with the picked tags / crew inside the "created" entry
    const row = (
      await ctx.prisma.$queryRaw<{ created_by: bigint | null }[]>`SELECT created_by FROM tech_activities WHERE id = ${BigInt(data.id)}`
    )[0];
    expect(row.created_by).not.toBeNull();
    const created = (await history(data.id)).find((h) => h.event === 'created')!;
    expect(created.changes.find((c) => c.field === 'equipment')!.new).toBe('3800-AIT-0001');
    expect(created.changes.find((c) => c.field === 'crew')!.new).toBe('Worker VTS-0198, Worker VTS-0152');
    expect(created.changes.find((c) => c.field === 'duration_hours')!.new).toBe('1.5');
  });

  it('update keeps the number, syncs tags and crew in order and writes them to the change history', async () => {
    const data = await create();
    const updated = (
      await owner
        .put(
          `${URL}/${data.id}`,
          body({
            date: '2025-11-03',
            manpower: 1,
            duration_hours: 6,
            equipment_ids: [w.tag['4221-AIT-0102'], w.tag['4221-AIT-0101']],
            worker_ids: [w.worker['VTS-0141']],
          }),
        )
        .expect(200)
    ).body.data;
    expect(updated.number).toBe('ACT-2026-00001');
    expect(updated.equipment.map((e: { tag: string }) => e.tag)).toEqual(['4221-AIT-0102', '4221-AIT-0101']); // order kept
    expect(updated.crew.map((c: { uid: string }) => c.uid)).toEqual(['VTS-0141']);
    expect(updated.work_hours).toBe(6);
    const rows = await history(data.id);
    expect(fields(rows)).toEqual(expect.arrayContaining(['equipment', 'crew', 'manpower', 'date']));
    const changed = rows.find((h) => h.event === 'updated' && h.changes.some((c) => c.field === 'equipment'))!;
    expect(changed.changes.find((c) => c.field === 'equipment')).toEqual({
      field: 'equipment',
      old: '3800-AIT-0001',
      new: '4221-AIT-0102, 4221-AIT-0101',
    });
    // only the order changed: still an "equipment" entry
    await owner
      .put(
        `${URL}/${data.id}`,
        body({
          date: '2025-11-03',
          manpower: 1,
          duration_hours: 6,
          equipment_ids: [w.tag['4221-AIT-0101'], w.tag['4221-AIT-0102']],
          worker_ids: [w.worker['VTS-0141']],
        }),
      )
      .expect(200);
    expect((await history(data.id)).filter((h) => h.changes.some((c) => c.field === 'equipment')).length).toBe(3); // created + 2 changes
    // saving the same values again writes no entry
    const before = (await history(data.id)).length;
    await owner
      .put(
        `${URL}/${data.id}`,
        body({
          date: '2025-11-03',
          manpower: 1,
          duration_hours: 6,
          equipment_ids: [w.tag['4221-AIT-0101'], w.tag['4221-AIT-0102']],
          worker_ids: [w.worker['VTS-0141']],
        }),
      )
      .expect(200);
    expect((await history(data.id)).length).toBe(before);
  });

  it('validation rules (required, steps, ranges, future dates, area of tags / technicians, active ones only)', async () => {
    const empty = (await owner.post(URL, {}).expect(422)).body.errors;
    for (const f of [
      'date',
      'area_id',
      'issue',
      'action',
      'activity_category_id',
      'maintenance_class',
      'priority',
      'duration_hours',
      'manpower',
      'status',
      'equipment_ids',
      'worker_ids',
    ]) {
      expect(empty).toHaveProperty(f);
    }
    const err = async (extra: Record<string, unknown>) =>
      (await owner.post(URL, body(extra)).expect(422)).body.errors as Record<string, string[]>;
    expect(await err({ duration_hours: 0.25 })).toHaveProperty('duration_hours');
    expect(await err({ duration_hours: 24.5 })).toHaveProperty('duration_hours');
    expect((await err({ duration_hours: 1.3 })).duration_hours[0]).toMatch(/steps of 0\.5/);
    expect(await err({ duration_hours: 'abc' })).toHaveProperty('duration_hours');
    expect(await err({ manpower: 0 })).toHaveProperty('manpower');
    expect(await err({ priority: 'Critical' })).toHaveProperty('priority');
    expect(await err({ status: 'Closed' })).toHaveProperty('status');
    expect((await err({ maintenance_class: 'XM' })).maintenance_class).toEqual(['Choose PM or CM.']);
    expect((await err({ equipment_ids: [] })).equipment_ids).toEqual(['Pick at least one equipment tag.']);
    expect((await err({ worker_ids: [] })).worker_ids).toEqual(['Pick at least one technician.']);
    expect(await err({ equipment_ids: [w.tag['3800-AIT-0001'], w.tag['3800-AIT-0001']] })).toHaveProperty(['equipment_ids.1']);
    expect(await err({ date: '2026-02-31' })).toHaveProperty('date');

    // a future date only when Planned
    expect((await err({ date: '2026-10-22' })).date[0]).toMatch(/cannot be in the future/);
    await owner.post(URL, body({ date: '2026-10-22', status: 'Planned' })).expect(201);
    await owner.post(URL, body({ date: '2026-10-21' })).expect(201); // today (Jakarta) is fine

    // tags and technicians of the activity's area only
    expect(await err({ equipment_ids: [w.tag['4610-AIT-0101']] })).toHaveProperty('equipment_ids');
    expect(await err({ worker_ids: [w.worker['VTS-0305']] })).toHaveProperty('worker_ids');
    expect(await err({ equipment_ids: [999999] })).toHaveProperty('equipment_ids');
    expect(await err({ equipment_ids: ['99999999999999999999'] })).toBeDefined(); // beyond bigint: a 422, never a 500
    // resigned worker, worker who joined after the date
    expect((await err({ worker_ids: [w.worker['VTS-0120']] })).worker_ids[0]).toMatch(/not an active worker/);
    expect((await err({ date: '2026-07-01', worker_ids: [w.worker['VTS-0247']] })).worker_ids[0]).toMatch(/joined after/);
    await owner.post(URL, body({ date: '2026-07-04', worker_ids: [w.worker['VTS-0247']] })).expect(201);

    // a deleted tag cannot be picked; an I&C activity takes I&C tags + technicians and gets that plant area
    await ctx.prisma.db.equipment.trash(w.tag['4221-AIT-0103']);
    expect(await err({ equipment_ids: [w.tag['4221-AIT-0103']] })).toHaveProperty('equipment_ids');
    const ic = (await owner.post(URL, icBody()).expect(201)).body.data;
    expect(ic.plant_area.name).toBe('ER');
    // an unknown / inactive area
    expect(await err({ area_id: 999999 })).toHaveProperty('area_id');
    await ctx.prisma.db.areas.modify(w.ic, { is_active: false });
    expect((await err(icBody())).area_id).toEqual(['Choose an active area.']);
  });

  it('a resigned technician may stay on an old activity', async () => {
    const rama = w.worker['VTS-0120'];
    await ctx.prisma.db.workers.modify(rama, { status: 'Active', end_date: null });
    const data = await create({ date: '2026-05-04', worker_ids: [rama] });
    await ctx.prisma.db.workers.modify(rama, { status: 'Resigned', end_date: new Date('2026-06-30T00:00:00Z') });
    const res = await owner.put(`${URL}/${data.id}`, body({ date: '2026-05-04', worker_ids: [rama], issue: 'Edited' })).expect(200);
    expect(res.body.data.issue).toBe('Edited');
  });

  it('Mark Done keeps attached inactive tags and workers; new ones are still checked (K85)', async () => {
    const tag = w.tag['4221-AIT-0115'];
    const chaeri = w.worker['VTS-0247'];
    const data = await create({ status: 'In Progress', equipment_ids: [tag], worker_ids: [chaeri] });
    await ctx.prisma.db.equipment.modify(tag, { status: 'Dismantled' });
    await ctx.prisma.db.equipment.trash(tag);
    await ctx.prisma.db.workers.modify(chaeri, { status: 'Inactive', end_date: new Date('2026-10-20T00:00:00Z') });

    const full = body({ status: 'Done', equipment_ids: [tag], worker_ids: [chaeri] });
    const done = (await owner.put(`${URL}/${data.id}`, full).expect(200)).body.data;
    expect(done.status).toBe('Done');
    expect(done.equipment[0].tag).toBe('4221-AIT-0115');
    // newly added ones are still checked
    expect(
      (await owner.put(`${URL}/${data.id}`, { ...full, worker_ids: [chaeri, w.worker['VTS-0120']] }).expect(422)).body.errors,
    ).toHaveProperty('worker_ids');
    const created = (await owner.post(URL, full).expect(422)).body.errors;
    expect(created).toHaveProperty('equipment_ids');
    expect(created).toHaveProperty('worker_ids');
    // K85: new equipment must be Active (Standby / Dismantled only when already on the activity)
    const standby = w.tag['4221-AIT-0117'];
    await ctx.prisma.db.equipment.modify(standby, { status: 'Standby' });
    expect((await owner.post(URL, body({ equipment_ids: [standby] })).expect(422)).body.errors.equipment_ids).toEqual([
      '4221-AIT-0117 is not active equipment.',
    ]);
    await owner.put(`${URL}/${data.id}`, { ...full, equipment_ids: [tag, standby] }).expect(422);
    await owner.put(`${URL}/${data.id}`, { ...full, equipment_ids: [tag] }).expect(200);
  });

  it('text, duration and manpower limits; wo_number is no longer accepted', async () => {
    await owner.post(URL, body({ manpower: 50 })).expect(201);
    const err = async (extra: Record<string, unknown>) =>
      (await owner.post(URL, body(extra)).expect(422)).body.errors as Record<string, string[]>;
    expect(await err({ manpower: 51 })).toHaveProperty('manpower');
    expect(await err({ issue: 'x'.repeat(501) })).toHaveProperty('issue');
    expect(await err({ action: 'x'.repeat(2001) })).toHaveProperty('action');
    expect(await err({ notes: 'x'.repeat(2001) })).toHaveProperty('notes');
    expect(await err({ plant_note: 'x'.repeat(256) })).toHaveProperty('plant_note');
    expect(await err({ wo_number: '1'.repeat(51) })).toHaveProperty('wo_number');
    expect(await err({ wo_number: '12' })).toHaveProperty('wo_number');
    await owner
      .post(URL, body({ issue: 'x'.repeat(500), action: 'x'.repeat(2000), notes: 'x'.repeat(2000), plant_note: 'x'.repeat(255) }))
      .expect(201);
    await owner.post(URL, body({ duration_hours: 24 })).expect(201);
    await owner.post(URL, body({ duration_hours: 0.5 })).expect(201);
    await owner.post(URL, body({ duration_hours: '2.5' })).expect(201); // a numeric string from a form
  });

  it('Result is optional, searchable and part of the history', async () => {
    const plain = await create();
    expect(plain.result).toBeNull();
    await owner.post(URL, body({ result: 'x'.repeat(2001) })).expect(422);
    const withResult = await create({ result: 'Reading back within spec after calibration', date: '2026-08-13' });
    expect(withResult.result).toBe('Reading back within spec after calibration');
    expect(await ids('?filter[search]=within spec')).toEqual([withResult.id]);

    expect((await owner.put(`${URL}/${plain.id}`, body({ result: 'Replaced the cell' })).expect(200)).body.data.result).toBe(
      'Replaced the cell',
    );
    expect(fields(await history(plain.id))).toContain('result');
    expect((await owner.put(`${URL}/${plain.id}`, body({ result: null })).expect(200)).body.data.result).toBeNull();
    // omitted: an update leaves the stored text alone
    await owner
      .put(
        `${URL}/${withResult.id}`,
        (() => {
          const b = body({ date: '2026-08-13' });
          return b;
        })(),
      )
      .expect(200);
    expect((await owner.get(`${URL}/${withResult.id}`).expect(200)).body.data.result).toBe('Reading back within spec after calibration');
  });

  it('Notif is optional, validated, sortable (empty last), searchable and audited', async () => {
    const none = await create({ date: '2026-08-10' });
    expect(none).toHaveProperty('notif', null);
    const big = await create({ date: '2026-08-11', notif: '300123456789' }); // numeric string from a form
    expect(big.notif).toBe(300123456789);
    const small = await create({ date: '2026-08-12', notif: 5 });
    expect(small.notif).toBe(5);
    const nullToo = await create({ date: '2026-08-13', notif: null });

    for (const bad of ['12a', '1.5', 1.5, -4, '-4', 0, '0', '1000000000000', 1000000000000, [], ' x', true, { a: 1 }]) {
      const res = await owner.post(URL, body({ notif: bad })).expect(422);
      expect(res.body.errors).toHaveProperty('notif');
    }
    expect((await owner.post(URL, body({ notif: '12a' })).expect(422)).body.errors.notif[0]).toBe(
      'Notif must be a whole number (digits only).',
    );
    expect((await owner.post(URL, body({ notif: '1000000000000' })).expect(422)).body.errors.notif[0]).toBe(
      'Notif can have at most 12 digits.',
    );
    const max = (await owner.post(URL, body({ notif: 999999999999 })).expect(201)).body.data;
    expect(max.notif).toBe(999999999999);

    const nullIds = [none.id, nullToo.id].sort((a, b) => a - b);
    const asc = await ids('?sort=notif');
    expect(asc.slice(0, 3)).toEqual([small.id, big.id, max.id]);
    expect(asc.slice(3).sort((a, b) => a - b)).toEqual(nullIds);
    const desc = await ids('?sort=-notif');
    expect(desc.slice(0, 3)).toEqual([max.id, big.id, small.id]);
    expect(desc.slice(3).sort((a, b) => a - b)).toEqual(nullIds);
    expect(await ids('?filter[search]=300123456')).toEqual([big.id]);
    expect(await ids('?filter[search]=%25')).toEqual([]); // a LIKE wildcard is literal
    expect(await ids('?filter[search]=12a')).toEqual([]);

    expect((await owner.put(`${URL}/${none.id}`, body({ date: '2026-08-10', notif: 77 })).expect(200)).body.data.notif).toBe(77);
    expect(fields(await history(none.id))).toContain('notif');
    expect((await owner.put(`${URL}/${none.id}`, body({ date: '2026-08-10' })).expect(200)).body.data.notif).toBeNull(); // omitted clears it
    await owner.put(`${URL}/${none.id}`, body({ date: '2026-08-10', notif: 'abc' })).expect(422);

    // area scoping is unchanged
    const viewer = await makeViewer([w.ic]);
    expect(await ids('?sort=-notif', viewer)).toEqual([]);
    await viewer.get(`${URL}/${big.id}`).expect(404);
  });

  it('filters, sorts and search; soft delete, restore and permanent delete (numbers are never reused)', async () => {
    const a = await create({ date: '2026-08-03', priority: 'High' });
    const b = await create({
      date: '2026-08-20',
      maintenance_class: 'CM',
      status: 'In Progress',
      issue: 'Negative reading',
      equipment_ids: [w.tag['4891-AIT-0107']],
      worker_ids: [w.worker['VTS-0141']],
    });
    const c = await create({ date: '2026-07-31', status: 'Cancelled' });
    const icRow = (await owner.post(URL, icBody({ date: '2026-08-05' })).expect(201)).body.data;

    expect(await ids('')).toEqual([b.id, icRow.id, a.id, c.id]); // -date, -number
    expect(await ids('?sort=date')).toEqual([c.id, a.id, icRow.id, b.id]);
    expect(await ids(`?filter[area_id]=${w.gas}&filter[period]=2026-08`)).toEqual([b.id, a.id]);
    expect(await ids(`?filter[date_from]=2026-07-01&filter[date_to]=2026-08-04&filter[area_id]=${w.gas}`)).toEqual([a.id, c.id]);
    expect(await ids('?filter[maintenance_class]=CM')).toEqual([b.id]);
    expect(await ids('?filter[status]=not_done')).toEqual([b.id]);
    expect(await ids('?filter[status]=Cancelled')).toEqual([c.id]);
    expect(await ids('?filter[status]=not_cancelled')).toEqual([b.id, icRow.id, a.id]);
    expect(await ids('?filter[status]=Done,Cancelled')).toEqual([icRow.id, a.id, c.id]);
    expect(await ids('?filter[priority]=High')).toEqual([a.id]);
    expect(await ids(`?filter[equipment_id]=${w.tag['4891-AIT-0107']}`)).toEqual([b.id]);
    expect(await ids(`?filter[worker_id]=${w.worker['VTS-0141']}`)).toEqual([b.id]);
    expect(await ids('?filter[search]=negative')).toEqual([b.id]);
    expect(await ids('?filter[search]=4891-AIT')).toEqual([b.id]);
    expect(await ids(`?filter[search]=${b.number}`)).toEqual([b.id]);
    expect(await ids(`?filter[plant_area_id]=${w.plant.er}`)).toEqual([icRow.id]);
    expect(await ids(`?filter[activity_category_id]=${w.cat.troubleshooting}`)).toEqual([]);
    expect(await ids('?filter[search]=')).toEqual([b.id, icRow.id, a.id, c.id]); // an empty filter is ignored
    // plant / category are NOT NULL columns: "missing" matches nothing, "not missing" everything (Laravel parity)
    expect(await ids('?filter[plant_missing]=true')).toEqual([]);
    expect(await ids('?filter[plant_missing]=false')).toHaveLength(4);
    await owner.get(`${URL}?filter[plant_missing][]=true`).expect(422);

    expect((await owner.get(`${URL}?filter[period]=2026-13`).expect(422)).body.errors).toHaveProperty(['filter.period']);
    expect(
      (await owner.get(`${URL}?filter[date_from]=2026-08-10&filter[date_to]=2026-08-01`).expect(422)).body.errors['filter.date_to'],
    ).toEqual(['The end date must be on or after the start date.']);
    await owner.get(`${URL}?filter[maintenance_class]=XX`).expect(422);
    await owner.get(`${URL}?filter[area_id]=1;drop`).expect(422);
    await owner.get(`${URL}?filter=nope`).expect(422);
    const unknown = await owner.get(`${URL}?filter[nope]=1`).expect(400);
    expect(unknown.body.message).toMatch(/^Requested filter\(s\) `nope` are not allowed\./);
    expect((await owner.get(`${URL}?sort=secret`).expect(400)).body.message).toBe(
      'Requested sort(s) `secret` is not allowed. Allowed sort(s) are `date, number, updated_at, created_at, notif`.',
    );
    const page = (await owner.get(`${URL}?per_page=2&page=2`).expect(200)).body;
    expect(page.meta).toMatchObject({ current_page: 2, per_page: 2, total: 4, from: 3, to: 4 });
    expect(page.links.prev).toContain('/api/v1/tech-activities?per_page=2&page=1');

    // soft delete / trashed / restore / force
    await owner.delete(`${URL}/${a.id}`).expect(204);
    expect(await ids('')).not.toContain(a.id);
    expect(await ids('?filter[trashed]=only')).toEqual([a.id]);
    expect(await ids('?filter[trashed]=with')).toContain(a.id);
    const reader = await makeViewer([w.gas, w.ic]);
    expect(await ids('?filter[trashed]=only', reader)).toEqual(await ids('', reader)); // owner only: ignored for anyone else
    expect(await ids('?filter[trashed]=with', reader)).not.toContain(a.id);
    expect((await owner.get(`${URL}/${a.id}`).expect(200)).body.data).toMatchObject({ number: a.number });
    await owner.put(`${URL}/${a.id}`, body()).expect(404);
    await owner.delete(`${URL}/${a.id}`).expect(404);
    const restored = (await owner.post(`${URL}/${a.id}/restore`).expect(200)).body.data;
    expect(restored.deleted_at).toBeNull();
    await owner.deleteWithBody(`${URL}/${a.id}/force`, { reason: 'Entered twice' }).expect(409); // not soft-deleted yet
    await owner.delete(`${URL}/${a.id}`).expect(204);
    await owner.deleteWithBody(`${URL}/${a.id}/force`, {}).expect(422);
    await owner.deleteWithBody(`${URL}/${a.id}/force`, { reason: 'Entered twice' }).expect(204);
    expect(await ctx.prisma.tech_activities.findFirst({ where: { id: BigInt(a.id) } })).toBeNull();
    await owner.get(`${URL}/${a.id}`).expect(404);
    expect((await create()).number).toBe('ACT-2026-00005'); // 4 were created: the number is not reused
    const log = await ctx.prisma.$queryRaw<
      { event: string }[]
    >`SELECT event FROM activity_log WHERE subject_type = 'App\\Models\\TechActivity' AND subject_id = ${BigInt(a.id)} ORDER BY id`;
    expect(log.map((l) => l.event)).toEqual(['created', 'deleted', 'restored', 'deleted', 'updated', 'force_deleted']);
  });

  it('area scoping: a viewer sees only their areas, cannot widen with filters, and is read-only (403 before 422 / 404)', async () => {
    const gasRow = await create();
    const icRow = (await owner.post(URL, icBody()).expect(201)).body.data;

    const viewer = await makeViewer([w.ic]);
    expect(await ids('', viewer)).toEqual([icRow.id]);
    expect(await ids(`?filter[area_id]=${w.gas}`, viewer)).toEqual([]); // cannot widen
    expect(await ids(`?filter[area_id]=${w.gas},${w.ic}`, viewer)).toEqual([icRow.id]);
    expect(await ids(`?filter[equipment_id]=${w.tag['3800-AIT-0001']}`, viewer)).toEqual([]);
    await viewer.get(`${URL}/${gasRow.id}`).expect(404);
    await viewer.get(`${URL}/${icRow.id}`).expect(200);
    await viewer.get(`/api/v1/activity-log?filter[subject_type]=tech-activities&filter[subject_id]=${gasRow.id}`).expect(404);
    await viewer.get(`${URL}/${gasRow.id}/inspection`).expect(404);
    expect((await viewer.get(`${URL}/stats`).expect(200)).body.data.total).toBe(1);
    expect((await viewer.get(`${URL}/stats?filter[area_id]=${w.gas}`).expect(200)).body.data.total).toBe(0);

    await viewer.post(URL, body()).expect(403);
    await viewer.put(`${URL}/${icRow.id}`, body()).expect(403);
    await viewer.delete(`${URL}/${icRow.id}`).expect(403);
    await viewer.post(`${URL}/${icRow.id}/restore`).expect(403);
    await viewer.deleteWithBody(`${URL}/${icRow.id}/force`, { reason: 'Because I can' }).expect(403);
    await viewer.put(`${URL}/${icRow.id}/inspection`, { inspection_id: null }).expect(403);
    expect(await ctx.prisma.tech_activities.count()).toBe(2);
    // the guest gets 401 everywhere
    const guest = newBrowser();
    await guest.get(URL).expect(401);
    await guest.get('/api/v1/analytics/technical?period=2026-08').expect(401);
  });

  it('IDOR on writes: an owner-style id of another area cannot be pulled in through the body of a viewer-scoped record', async () => {
    // the owner may write any area; a record id that does not exist / is malformed is a 404, never a 500
    await owner.put(`${URL}/999999`, body()).expect(404);
    await owner.put(`${URL}/99999999999999999999`, body()).expect(404);
    await owner.get(`${URL}/abc`).expect(404);
    await owner.delete(`${URL}/999999`).expect(404);
    await owner.post(`${URL}/999999/restore`).expect(404);
    await owner.deleteWithBody(`${URL}/999999/force`, { reason: 'does not exist' }).expect(404);
    // a body naming another area's tags for this area is refused
    await owner.post(URL, body({ equipment_ids: [w.tag['4610-AIT-0101']] })).expect(422);
  });

  it('stats endpoint (period, ranges, year to date, areas)', async () => {
    await create({ date: '2026-08-03', duration_hours: 2, manpower: 3, priority: 'High' }); // PM 6
    await create({ date: '2026-08-04', duration_hours: 4, manpower: 5, maintenance_class: 'CM' }); // CM 20
    await create({ date: '2026-08-05', duration_hours: 1, manpower: 1, status: 'Cancelled' }); // not counted
    await create({ date: '2026-08-06', duration_hours: 3, manpower: 2, status: 'In Progress' }); // PM 6
    await create({ date: '2026-03-10', duration_hours: 2, manpower: 2 }); // YTD 4
    await create({ date: '2025-12-10', duration_hours: 10, manpower: 2 }); // last year
    await owner.post(URL, icBody({ date: '2026-08-05' })).expect(201);

    const s = (await owner.get(`${URL}/stats?filter[area_id]=${w.gas}&filter[period]=2026-08`).expect(200)).body.data;
    expect(s).toMatchObject({ total: 3, done: 2, done_pct: 67, cancelled: 1, pm_pct: 67, cm_pct: 33, man_hours: 32, ytd_man_hours: 36 });
    expect(s.pm).toEqual({ count: 2, hours: 5, work_hours: 12 });
    expect(s.cm).toEqual({ count: 1, hours: 4, work_hours: 20 });
    expect(Object.fromEntries(s.by_priority.map((p: { priority: string; count: number }) => [p.priority, p.count]))).toEqual({
      Urgent: 0,
      High: 1,
      Medium: 2,
      Low: 0,
    });
    expect(s.by_status).toEqual([{ status: 'Planned', count: 0 }, { status: 'In Progress', count: 1 }, { status: 'Done', count: 2 }]); // prettier-ignore
    expect(s.by_plant_area[0].plant_area.name).toBe('Acid');
    expect(s.by_category[0].category.name).toBe('Preventive Maintenance');
    expect(Object.keys(s)).toEqual(['total', 'done', 'done_pct', 'cancelled', 'pm', 'cm', 'pm_pct', 'cm_pct', 'man_hours', 'ytd_man_hours', 'by_priority', 'by_status', 'by_plant_area', 'by_category']); // prettier-ignore

    const range = (
      await owner.get(`${URL}/stats?filter[area_id]=${w.gas}&filter[date_from]=2026-08-04&filter[date_to]=2026-08-31`).expect(200)
    ).body.data;
    expect(range.total).toBe(2);
    expect(range.ytd_man_hours).toBe(36);
    const all = (await owner.get(`${URL}/stats?filter[period]=2026-08`).expect(200)).body.data;
    expect(all.total).toBe(4); // the I&C row is in too (owner, no area filter)
    expect((await owner.get(`${URL}/stats?filter[period]=2026`).expect(422)).body.errors).toHaveProperty(['filter.period']);
    // sort is not a stats parameter: ignored, not a 400
    await owner.get(`${URL}/stats?sort=bogus&filter[period]=2026-08`).expect(200);
    await owner.get(`${URL}/stats?filter[nope]=1`).expect(400);
    // no filter: every counted row of every area; YTD runs Jan 1 to today (frozen 2026-10-21): 6 + 20 + 6 + 4 + 4.5 (I&C: 1.5 h x 3 men)
    const none = (await owner.get(`${URL}/stats`).expect(200)).body.data;
    expect(none.total).toBe(6);
    expect(none.ytd_man_hours).toBe(40.5);
  });

  it('photos_count and equipment activity_count follow the activity (attachments of tech-activities, area folder, viewer area)', async () => {
    const data = await create();
    const field = (req: ReturnType<Browser['upload']>) =>
      req.field('attachable_type', 'tech-activities').field('attachable_id', String(data.id)).field('caption', 'Calibration SO2');
    await field(owner.upload('/api/v1/attachments')).attach('file', JPEG, { filename: 'cal.jpg', contentType: 'image/jpeg' }).expect(201);

    expect((await owner.get(`${URL}/${data.id}`).expect(200)).body.data.photos_count).toBe(1);
    const [row] = await ctx.prisma.$queryRaw<{ path: string }[]>`SELECT path FROM attachments`;
    expect(row.path.startsWith('T-GAS/')).toBe(true);
    expect(row.path).toContain('/tech-activities/');
    expect((await owner.get(`/api/v1/equipment/${w.tag['3800-AIT-0001']}`).expect(200)).body.data.activity_count).toBe(1);

    // the list counts the photos in one go; a viewer of the other area cannot even list or add them
    const [first] = (await owner.get(URL).expect(200)).body.data;
    expect(first.photos_count).toBe(1);
    const viewer = await makeViewer([w.ic]);
    await viewer.get(`/api/v1/attachments?filter[attachable_type]=tech-activities&filter[attachable_id]=${data.id}`).expect(404);
    await field(viewer.upload('/api/v1/attachments')).attach('file', JPEG, { filename: 'x.jpg', contentType: 'image/jpeg' }).expect(403);
    // a permanent delete takes the photo with it
    await owner.delete(`${URL}/${data.id}`).expect(204);
    await owner.deleteWithBody(`${URL}/${data.id}/force`, { reason: 'Test clean up' }).expect(204);
    expect(await ctx.prisma.attachments.count()).toBe(0);
  });

  // ---------------------------------------------------------------- inspection link (WorkInspectionTest case)

  it('inspection link: area, date (+-7 days) and status scoped; deleted inspection drops out; unlink; viewer 404', async () => {
    const templateGas = await seedTemplate(ctx.prisma, w.gas);
    const templateIc = await seedTemplate(ctx.prisma, w.ic);
    const near = await seedInspection(ctx.prisma, w.gas, templateGas, '2026-09-01');
    const far = await seedInspection(ctx.prisma, w.gas, templateGas, '2026-08-01');
    const draft = await seedInspection(ctx.prisma, w.gas, templateGas, '2026-09-03', 'Draft');
    const otherArea = await seedInspection(ctx.prisma, w.ic, templateIc, '2026-09-02');
    const activity = await create({ date: '2026-09-08' });
    const url = `${URL}/${activity.id}/inspection`;

    const options = (await owner.get(url).expect(200)).body.data;
    expect(options.linked).toBeNull();
    expect(options.choices).toEqual([{ id: near, number: null, date: '2026-09-01', location: 'Plant', status: 'Submitted' }]);

    for (const bad of [far, draft, otherArea])
      expect((await owner.put(url, { inspection_id: bad }).expect(422)).body.errors.inspection_id).toEqual([
        'Choose a submitted inspection in the same area within seven days.',
      ]);
    await owner.put(url, { inspection_id: 999999 }).expect(422);
    await owner.put(url, { inspection_id: '99999999999999999999' }).expect(422);
    await owner.put(url, { inspection_id: 'abc' }).expect(422);
    await owner.put(url, {}).expect(422); // `present`
    expect((await owner.put(url, {}).expect(422)).body.errors.inspection_id).toEqual(['The inspection id field must be present.']);
    await owner.put(url, { inspection_id: 0 }).expect(422);
    await owner.put(`${URL}/999999/inspection`, { inspection_id: null }).expect(404);

    await owner.put(url, { inspection_id: near }).expect(204);
    expect((await owner.get(url).expect(200)).body.data.linked).toMatchObject({ id: near, status: 'Submitted' });
    expect(fields(await history(activity.id))).toContain('inspection_id');

    // moving the activity out of the 7 day window of the linked inspection unlinks it; staying inside keeps it
    await owner.put(`${URL}/${activity.id}`, body({ date: '2026-09-05' })).expect(200);
    expect((await owner.get(url).expect(200)).body.data.linked).not.toBeNull();
    await owner.put(`${URL}/${activity.id}`, body({ date: '2026-09-20' })).expect(200);
    expect((await owner.get(url).expect(200)).body.data.linked).toBeNull();

    // deleting the inspection hides it from linked; unlink works
    await owner.put(`${URL}/${activity.id}`, body({ date: '2026-09-08' })).expect(200);
    await owner.put(url, { inspection_id: near }).expect(204);
    await ctx.prisma.inspections.update({ where: { id: BigInt(near) }, data: { deleted_at: new Date() } });
    expect((await owner.get(url).expect(200)).body.data.linked).toBeNull();
    await owner.put(url, { inspection_id: null }).expect(204);

    const viewer = await makeViewer([w.ic]);
    await viewer.get(url).expect(404);
  });

  it('inspection endpoints need activity.* and inspection.view (viewer: 403 on PUT, area 404 on GET)', async () => {
    const activity = await create();
    const viewer = await makeViewer([w.gas]);
    await viewer.put(`${URL}/${activity.id}/inspection`, { inspection_id: null }).expect(403);
    expect((await viewer.get(`${URL}/${activity.id}/inspection`).expect(200)).body.data).toEqual({ linked: null, choices: [] });
  });

  // ---------------------------------------------------------------- Nest-specific

  it('a failed write rolls back everything: no activity, no number used, no pivot rows, no cache bump', async () => {
    await create(); // ACT-2026-00001
    const analytics = app.get(TechAnalyticsService);
    const revision = await analytics.revision();
    // a unique violation of the number cannot be provoked by the API; force a failure inside the transaction: a worker deleted
    // between validation and write is simulated by an invalid pivot id through the service (FK violation -> 500, rolled back)
    const tagBefore = await ctx.prisma.tech_activity_equipment.count();
    await ctx.prisma.$executeRawUnsafe('ALTER TABLE tech_activity_crew ADD CONSTRAINT test_no_crew CHECK (worker_id < 0) NOT VALID');
    try {
      await owner.post(URL, body()).expect(500);
    } finally {
      await ctx.prisma.$executeRawUnsafe('ALTER TABLE tech_activity_crew DROP CONSTRAINT test_no_crew');
    }
    expect(await ctx.prisma.tech_activities.count()).toBe(1);
    expect(await ctx.prisma.tech_activity_equipment.count()).toBe(tagBefore);
    expect(await analytics.revision()).toBe(revision);
    expect((await create()).number).toBe('ACT-2026-00002'); // the failed attempt gave its number back
  });

  it('25 parallel creates get 25 different numbers', async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => owner.post(URL, body())));
    expect(results.map((r) => r.status)).toEqual(Array<number>(25).fill(201));
    const numbers = results.map((r) => (r.body as { data: { number: string } }).data.number);
    expect(new Set(numbers).size).toBe(25);
    expect([...numbers].sort()[24]).toBe('ACT-2026-00025');
  });

  it('wrong CSRF writes nothing', async () => {
    const res = await owner.post(URL, body(), false);
    expect(res.status).toBe(419);
    expect(await ctx.prisma.tech_activities.count()).toBe(0);
  });
});
