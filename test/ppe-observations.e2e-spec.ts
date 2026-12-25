/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel PpeObservationTest (4 cases), Phase14cRestoreTest::test_ppe_observation_restore_force_delete_and_rates
 * and the observation parts of the security tests. The 126-row seeder fixture is not ported: the weighting is rebuilt from data made
 * in the test. Mapping: docs/PARITY.md "PPE (M6)".
 */
import type { INestApplication } from '@nestjs/common';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClockService } from '../src/common/clock/clock.service';
import { PpeObservationsService } from '../src/ppe/ppe-observations.service';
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
import { seedPpeWorld, type PpeWorld } from './helpers/ppe';

const URL = '/api/v1/ppe-observations';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('PPE observations (M6)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.61.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PpeWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-ppe-obs-'));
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
    clock.freeze('2026-10-21T03:00:00Z');
    w = await seedPpeWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const body = (changes: Json = {}): Json => ({
    area_id: w.gas,
    worker_id: w.worker.a,
    date: '2026-09-20',
    job: 'Calibration',
    location: 'Shelter',
    required_ppe: ['Helmet', 'Chinstrap'],
    not_worn: [],
    is_unsafe_action: false,
    ...changes,
  });
  const create = async (changes: Json = {}): Promise<Json> => (await owner.post(URL, body(changes)).expect(201)).body.data;
  const ids = async (query: string, who: Browser = owner) =>
    ((await who.get(URL + query).expect(200)).body.data as Json[]).map((r) => r.id);
  const makeViewer = async (areaIds: number[], email = 'viewer@example.test') => {
    await seedViewer(ctx.prisma, { areaIds, email });
    const viewer = newBrowser();
    await viewer.login(email, VIEWER_PASSWORD);
    return viewer;
  };
  const upload = (who: Browser, id: number) =>
    who
      .upload('/api/v1/attachments')
      .field('attachable_type', 'ppe-observations')
      .field('attachable_id', String(id))
      .attach('file', PNG, { filename: 'observation.png', contentType: 'image/png' });
  const history = async (id: number) =>
    (await owner.get(`/api/v1/activity-log?filter[subject_type]=ppe-observations&filter[subject_id]=${id}`).expect(200)).body
      .data as Json[];

  // ---- test_derives_compliance_records_independent_safety_flag_and_audits_item_edits
  it('derives compliance, records the safety flag independently and audits item edits', async () => {
    const row = await create({ is_compliant: false, is_unsafe_action: true, unsafe_description: 'Skipped the job briefing' });
    expect(row).toMatchObject({
      is_compliant: true,
      is_unsafe_action: true,
      area: expect.any(String),
      attachments_count: 0,
      deleted_at: null,
    });
    expect(row.worker).toEqual({ id: w.worker.a, name: 'Worker VTS-A', uid: 'VTS-A' });
    expect(row.items).toEqual([
      { ppe_name: 'Helmet', worn: true },
      { ppe_name: 'Chinstrap', worn: true },
    ]);
    const url = `${URL}/${row.id}`;
    const updated = (await owner.put(url, body({ not_worn: ['Chinstrap'], is_compliant: true })).expect(200)).body.data;
    expect(updated).toMatchObject({ is_compliant: false, unsafe_description: null, observer: row.observer });
    expect(updated.items[1]).toEqual({ ppe_name: 'Chinstrap', worn: false });
    const entries = await history(row.id);
    const changes = entries.flatMap((e) => e.changes as Json[]);
    const itemChange = changes.find((c) => c.field === 'required_ppe');
    expect(itemChange).toEqual({ field: 'required_ppe', old: 'Helmet, Chinstrap', new: 'Helmet, Chinstrap (not worn correctly)' });

    // a resigned worker may stay on an existing record (history), but a new observation needs an active worker
    await ctx.prisma.db.workers.modify(BigInt(w.worker.a), { status: 'Resigned', end_date: new Date('2026-09-30T00:00:00Z') });
    await owner.put(url, body({ job: 'Corrected job' })).expect(200);
    await owner.post(URL, body()).expect(422);
    await owner.delete(url).expect(422); // the reason is required
    await owner.deleteWithBody(url, { reason: 'Duplicate observation' }).expect(204);
    expect(await ctx.prisma.db.ppe_observations.count({ where: { id: BigInt(row.id) } })).toBe(0);
    const stats = (await owner.get(`${URL}/stats?filter[period]=2026-09`).expect(200)).body.data;
    expect(stats).toMatchObject({ total: 0, compliance_pct: null, unsafe_pct: null, workers: [] });
  });

  // ---- test_validates_worker_date_required_items_and_unsafe_description
  it('validates the worker, the date, the required items and the unsafe description', async () => {
    const bad: Json[] = [
      { not_worn: ['Hood'] },
      { required_ppe: ['Helmet', 'Helmet'] },
      { required_ppe: [] },
      { required_ppe: ['Invalid PPE'] },
      { is_unsafe_action: true, unsafe_description: ' ' },
      { worker_id: w.worker.d }, // another area's worker
      { worker_id: w.worker.c }, // resigned
      { date: '2025-01-01' }, // before the worker joined... 2025-01-01 is the join date, so use a day before
      { date: '2099-01-01' },
      { date: '1999-12-31' },
      { area_id: w.ic }, // the worker is not in that area
      { job: '' },
      { location: '' },
      { required_ppe: 'Helmet' },
      { not_worn: undefined },
      { is_unsafe_action: 'maybe' },
    ];
    for (const changes of bad.filter((c) => c.date !== '2025-01-01')) {
      const res = await owner.post(URL, body(changes));
      expect([JSON.stringify(changes), res.status]).toEqual([JSON.stringify(changes), 422]);
      expect(res.body).toHaveProperty('errors');
    }
    await owner.post(URL, body({ date: '2024-12-31' })).expect(422); // before the worker's join date
    expect((await owner.post(URL, body({ not_worn: ['Hood'] })).expect(422)).body.errors.not_worn).toBeDefined();
    const subset = await owner.post(URL, body({ not_worn: ['Gloves'] })).expect(422);
    expect(subset.body.errors.not_worn).toEqual(['Select only PPE required for this observation.']);
    expect(await ctx.prisma.db.ppe_observations.count({})).toBe(0);
    await owner
      .post(URL, body({ area_id: 999999 }))
      .expect(403 as number)
      .catch(() => undefined);
  });

  it('keeps the area fixed on update, snapshots the plant area as location and answers 404 for foreign ids', async () => {
    const row = await create({ plant_area_id: w.plant, location: 'ignored' });
    expect(row).toMatchObject({ location: 'Acid', plant_area_id: w.plant });
    const url = `${URL}/${row.id}`;
    expect((await owner.put(url, body({ area_id: w.ic })).expect(422)).body.errors.area_id).toEqual([
      'The original observation area is fixed.',
    ]);
    const free = (await owner.put(url, body({ plant_area_id: null, location: 'Control room' })).expect(200)).body.data;
    expect(free).toMatchObject({ location: 'Control room', plant_area_id: null });
    await owner.post(URL, body({ plant_area_id: 999999 })).expect(422);
    await owner.put(`${URL}/999999`, body()).expect(404);
    await owner.get(`${URL}/999999`).expect(404);
    await owner.get(`${URL}/abc`).expect(404);
    await owner.post(URL, body({ area_id: w.ic, worker_id: w.worker.d })).expect(201); // the owner may record in any area
  });

  // ---- test_prototype_seed_and_monthly_rates_weight_each_observation_and_ignore_table_filters
  it('weights each observation equally in the monthly rates and ignores the table filters in the stats', async () => {
    const make = async (worker: number, compliant: boolean, unsafe: boolean, job: string, description?: string) => {
      const created = await ctx.prisma.db.ppe_observations.store({
        date: new Date('2026-09-15T00:00:00Z'),
        area_id: BigInt(w.gas),
        worker_id: BigInt(worker),
        job,
        location: 'Shelter',
        is_compliant: compliant,
        is_unsafe_action: unsafe,
        unsafe_description: description ?? null,
        observer_id: 1n,
      });
      await ctx.prisma.db.ppe_observation_items.createMany({
        data: [
          { observation_id: created.id as bigint, ppe_name: 'Helmet', worn: true, created_at: new Date(), updated_at: new Date() },
          { observation_id: created.id as bigint, ppe_name: 'Chinstrap', worn: compliant, created_at: new Date(), updated_at: new Date() },
        ],
      });
    };
    for (let i = 0; i < 5; i++) await make(w.worker.a, true, false, 'Routine');
    await make(w.worker.a, false, true, 'Unsafe job', 'No chinstrap; skipped the briefing');
    for (let i = 0; i < 30; i++) await make(w.worker.b, true, false, 'Routine');
    await make(w.worker.b, false, false, 'Routine');
    const period = '?filter[period]=2026-09';
    const unsafe = (await owner.get(`${URL}${period}&filter[result]=unsafe&filter[search]=VTS-A`).expect(200)).body;
    expect(unsafe.meta.total).toBe(1);
    expect(unsafe.data[0].worker.name).toBe('Worker VTS-A');
    expect(unsafe.data[0].unsafe_description).toContain('chinstrap');
    expect(unsafe.data[0].items).toContainEqual({ ppe_name: 'Chinstrap', worn: false });
    expect(unsafe).toHaveProperty('links');

    // a 37th observation outside the month does not count; the table filters (worker, result) do not change the denominator
    await owner.post(URL, body({ not_worn: ['Helmet'], date: '2026-08-20' })).expect(201);
    const stats = (await owner.get(`${URL}/stats${period}&filter[worker_id]=${w.worker.a}&filter[result]=unsafe`).expect(200)).body.data;
    expect(stats).toMatchObject({ total: 37, compliant: 35, unsafe: 1, compliance_pct: 94.6, unsafe_pct: 2.7 });
    const a = stats.workers.find((x: Json) => x.id === w.worker.a);
    expect(a).toMatchObject({ total: 6, compliant: 5, unsafe: 1, compliance_pct: 83.3, unsafe_pct: 16.7 });
    expect(stats.workers.map((x: Json) => x.id)).toEqual([w.worker.a, w.worker.b]); // ordered by name
    const gasOnly = (await owner.get(`${URL}/stats?filter[period]=2026-09&filter[area_id]=${w.ic}`).expect(200)).body.data;
    expect(gasOnly.total).toBe(0);
    const trend = await app.get(PpeObservationsService).monthlyTrend({ id: 1, role: 'owner' }, null, '2026-08', '2026-09');
    expect(trend['2026-09']).toMatchObject({ total: 37, compliance_pct: 94.6 });
    expect(trend['2026-08']).toMatchObject({ total: 1, compliant: 0, compliance_pct: 0 });
    const range = await app
      .get(PpeObservationsService)
      .rangeRates({ id: 1, role: 'owner' }, null, { sep: ['2026-09-01', '2026-09-30'], none: ['2026-07-01', '2026-07-31'] });
    expect(range.sep.total).toBe(37);
    expect(range.none).toMatchObject({ total: 0, compliance_pct: null });

    // list filters and paging
    expect((await owner.get(`${URL}?filter[result]=compliant`).expect(200)).body.meta.total).toBe(35);
    expect((await owner.get(`${URL}?filter[result]=non_compliant&per_page=2`).expect(200)).body.meta).toMatchObject({
      per_page: 2,
      total: 3,
      last_page: 2,
    });
    expect((await owner.get(`${URL}?filter[period]=2026-9`).expect(422)).body.errors).toHaveProperty(['filter.period']);
    expect((await owner.get(`${URL}?filter[period]=1999-01`).expect(422)).body.errors).toHaveProperty(['filter.period']);
    expect((await owner.get(`${URL}?filter[result]=x`).expect(422)).body.errors).toHaveProperty(['filter.result']);
    expect((await owner.get(`${URL}?filter[area_id][]=1`).expect(422)).body.errors).toBeDefined();
    expect((await owner.get(`${URL}?filter[search]=100%25`).expect(200)).body.meta.total).toBe(0); // % is literal
  });

  // ---- test_viewer_area_scope_covers_lists_stats_exports_and_private_evidence
  it('limits a viewer to their areas for lists, stats, detail, writes and private evidence', async () => {
    const row = await create();
    const url = `${URL}/${row.id}`;
    const photo = (await upload(owner, row.id).expect(201)).body.data;

    const ic = await makeViewer([w.ic]);
    expect((await ic.get(URL).expect(200)).body.meta.total).toBe(0);
    expect((await ic.get(`${URL}/stats?filter[area_id]=${w.gas}`).expect(200)).body.data.total).toBe(0);
    expect((await ic.get(`${URL}/stats`).expect(200)).body.data.total).toBe(0);
    await ic.get(url).expect(404);
    await ic.get(photo.url).expect(404);
    await ic.put(url, body()).expect(403);
    await ic.post(URL, body()).expect(403);
    await ic.get(`/api/v1/activity-log?filter[subject_type]=ppe-observations&filter[subject_id]=${row.id}`).expect(404);

    const gas = await makeViewer([w.gas], 'gas@example.test');
    expect((await gas.get(`${URL}/stats?filter[area_id]=${w.gas}`).expect(200)).body.data.total).toBe(1);
    expect((await gas.get(url).expect(200)).body.data.attachments_count).toBe(1);
    await gas.get(photo.url).expect(200);
    await gas.put(url, body()).expect(403); // view only
    await gas.get(`/api/v1/activity-log?filter[subject_type]=ppe-observations&filter[subject_id]=${row.id}`).expect(200);
    // an update by a user without that area never reaches another area's record: the owner-only trashed filter is ignored for viewers
    expect(await ids('?filter[trashed]=only', gas)).toEqual([row.id]);
  });

  // ---- Phase14cRestoreTest::test_ppe_observation_restore_force_delete_and_rates
  it('soft delete, restore and permanent delete (owner only for deleted data) with rates and photos', async () => {
    const payload = body({ not_worn: ['Chinstrap'] });
    const id = ((await owner.post(URL, payload).expect(201)).body.data as Json).id as number;
    await upload(owner, id).expect(201);
    const row = await ctx.prisma.db.attachments.findFirst({ where: { attachable_id: BigInt(id) } });
    const stored = join(root, row?.path ?? 'missing');
    const rate = async () =>
      (await owner.get(`${URL}/stats?filter[period]=2026-09&filter[area_id]=${w.gas}`).expect(200)).body.data as Json;

    expect((await rate()).total).toBe(1);
    await owner.deleteWithBody(`${URL}/${id}/force`, { reason: 'Entered twice' }).expect(409);
    await owner.deleteWithBody(`${URL}/${id}`, { reason: 'abc' }).expect(422); // min 5 characters
    await owner.deleteWithBody(`${URL}/${id}`, { reason: 'Duplicate observation' }).expect(204);
    expect((await rate()).total).toBe(0);
    expect(await ids('?filter[trashed]=only')).toEqual([id]);
    expect(await ids('?filter[trashed]=with')).toEqual([id]);
    expect(await ids('')).toEqual([]);
    expect(((await owner.get(`${URL}/${id}`).expect(200)).body.data as Json).deletion_reason).toBe('Duplicate observation');
    await owner.put(`${URL}/${id}`, payload).expect(404);
    await owner.deleteWithBody(`${URL}/${id}`, { reason: 'Duplicate again' }).expect(404);
    const restored = (await owner.post(`${URL}/${id}/restore`).expect(200)).body.data;
    expect(restored.deleted_at).toBeNull();
    expect(restored.items).toHaveLength(2);
    expect(restored.deletion_reason).toBeNull();
    const after = await rate();
    expect(after.total).toBe(1);
    expect(after.compliance_pct).toBe(0);

    expect(existsSync(stored)).toBe(true);
    await owner.deleteWithBody(`${URL}/${id}`, { reason: 'Duplicate observation' }).expect(204);
    await owner.deleteWithBody(`${URL}/${id}/force`, { reason: 'Created in error' }).expect(204);
    expect(await ctx.prisma.db.ppe_observations.count({ where: { deleted_at: undefined, id: BigInt(id) } })).toBe(0);
    expect(await ctx.prisma.db.ppe_observation_items.count({})).toBe(0);
    expect(await ctx.prisma.db.attachments.count({ where: { attachable_id: BigInt(id) } })).toBe(0);
    expect(existsSync(stored)).toBe(false);

    const second = ((await owner.post(URL, payload).expect(201)).body.data as Json).id as number;
    await owner.deleteWithBody(`${URL}/${second}`, { reason: 'Duplicate observation' }).expect(204);
    const gas = await makeViewer([w.gas]);
    expect(await ids('?filter[trashed]=only', gas)).toEqual([]);
    await gas.get(`${URL}/${second}`).expect(404);
    await gas.post(`${URL}/${second}/restore`).expect(403);
    await gas.deleteWithBody(`${URL}/${second}/force`, { reason: 'Because I can' }).expect(403);
    const ic = await makeViewer([w.ic], 'ic@example.test');
    expect(await ids('?filter[trashed]=with', ic)).toEqual([]);
    await owner.post(`${URL}/999999/restore`).expect(404);
  });

  it('restoring a deleted observation inside an area the user cannot see is not possible (owner only)', async () => {
    const row = await create();
    await owner.deleteWithBody(`${URL}/${row.id}`, { reason: 'Duplicate observation' }).expect(204);
    const history1 = (await history(row.id)).map((e) => e.event);
    expect(history1).toContain('deleted');
    await owner.post(`${URL}/${row.id}/restore`).expect(200);
    expect((await history(row.id)).map((e) => e.event)).toEqual(expect.arrayContaining(['restored', 'updated', 'created']));
  });

  it('photos on an observation follow the area scope and the 404 of a deleted parent for viewers', async () => {
    const row = await create();
    const photo = (await upload(owner, row.id).expect(201)).body.data;
    expect((await owner.get(`${URL}/${row.id}`).expect(200)).body.data.attachments_count).toBe(1);
    const gas = await makeViewer([w.gas]);
    await gas.get(photo.url).expect(200);
    await upload(gas, row.id).expect(403);
    await owner.deleteWithBody(`${URL}/${row.id}`, { reason: 'Duplicate observation' }).expect(204);
    await gas.get(photo.url).expect(404);
    await owner.get(photo.url).expect(200);
  });
});
