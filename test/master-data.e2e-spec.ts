/**
 * Port (by intent) of Laravel MasterDataCrudTest: the same CRUD checks for every standalone master table (one data
 * table, no copy-paste), plus the family specifics (contracts, workers, equipment, ppe items, criteria, workers/available),
 * the area-scope / permission checks of ViewerAccessTest and the IDOR / mass-assignment checks of the generic controller.
 */
import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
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

type Make = (i: number) => Record<string, unknown>;
interface Entity {
  slug: string;
  table: string;
  unique: string;
  required: string[];
  invalid: Record<string, unknown>;
  make: Make;
}
const pad = (i: number) => String(i).padStart(3, '0');

const ENTITIES: Entity[] = [
  {
    slug: 'areas',
    table: 'areas',
    unique: 'code',
    required: ['code', 'name'],
    invalid: { is_active: 'maybe' },
    make: (i) => ({ code: `AREA${pad(i)}`, name: `Area name ${pad(i)}`, is_active: true }),
  },
  {
    slug: 'positions',
    table: 'positions',
    unique: 'name',
    required: ['name', 'stat_group', 'tna_group', 'shr_group'],
    invalid: { stat_group: 'Manager' },
    make: (i) => ({ name: `Position ${pad(i)}`, stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' }),
  },
  {
    slug: 'plant-areas',
    table: 'plant_areas',
    unique: 'name',
    required: ['name'],
    invalid: { sort_order: 'first' },
    make: (i) => ({ name: `Plant ${pad(i)}`, description: 'Some description', sort_order: i }),
  },
  {
    slug: 'instrument-types',
    table: 'instrument_types',
    unique: 'name',
    required: ['name'],
    invalid: { name: 'x'.repeat(256) },
    make: (i) => ({ name: `Analyzer ${pad(i)}` }),
  },
  {
    slug: 'activity-categories',
    table: 'activity_categories',
    unique: 'name',
    required: ['name'],
    invalid: { name: 'x'.repeat(256) },
    make: (i) => ({ name: `Category ${pad(i)}` }),
  },
  {
    slug: 'incident-types',
    table: 'incident_types',
    unique: 'name',
    required: ['name'],
    invalid: { counts_as_accident: 'maybe' },
    make: (i) => ({ name: `Incident ${pad(i)}`, counts_as_accident: true, requires_description: false, sort_order: i }),
  },
  {
    slug: 'ppe-categories',
    table: 'ppe_categories',
    unique: 'name',
    required: ['name'],
    invalid: { sort_order: -1 },
    make: (i) => ({ name: `PPE category ${pad(i)}`, sort_order: i }),
  },
  {
    slug: 'trainings',
    table: 'trainings',
    unique: 'name',
    required: ['name', 'group'],
    invalid: { group: 'Online' },
    make: (i) => ({ name: `Training ${pad(i)}`, group: 'Job-Specific Training', validity_months: 12, note: null }),
  },
  {
    slug: 'ppe-check-types',
    table: 'ppe_check_types',
    unique: 'name',
    required: ['name'],
    invalid: { name: 'x'.repeat(256) },
    make: (i) => ({ name: `Check type ${pad(i)}` }),
  },
];

describe('Master data (generic controller)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let ipCounter = 0;
  /** Every browser gets its own client IP so the per-IP login limiter never trips across tests. */
  const newBrowser = () => new Browser(app, `10.20.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let restoreEnv: () => void;
  let owner: Browser;
  let gas: number;
  let ic: number;

  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '100000', TRUST_PROXY_HOPS: '1' });
    ctx = await createTestApp();
    app = ctx.app;
  });
  afterAll(async () => {
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    ({ gas, ic } = await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });

  const db = () =>
    ctx.prisma.db as unknown as Record<
      string,
      { store(d: object): Promise<Record<string, unknown>>; trash(id: unknown): Promise<unknown> }
    >;
  const seedRows = async (e: Entity, count: number) => {
    for (let i = 1; i <= count; i++) await db()[e.table].store(e.make(i));
  };
  const rawRow = async (table: string, id: number) =>
    (await ctx.prisma.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT * FROM "${table}" WHERE id = ${id}`))[0];

  describe.each(ENTITIES)('$slug', (e) => {
    const url = `/api/v1/${e.slug}`;
    beforeEach(async () => {
      if (e.slug === 'areas') await dropTestAreas(ctx.prisma); // the two seeded test areas would skew the counts
    });

    it('lists with the standard paginator shape, default 25, max 100', async () => {
      await seedRows(e, 30);
      const res = await owner.get(`${url}?per_page=10&page=2`).expect(200);
      expect(res.body.data).toHaveLength(10);
      for (const key of ['id', ...Object.keys(e.make(1)), 'created_at', 'updated_at', 'deleted_at'])
        expect(res.body.data[0]).toHaveProperty(key);
      expect(Object.keys(res.body.links)).toEqual(['first', 'last', 'prev', 'next']);
      expect(res.body.meta).toMatchObject({ current_page: 2, last_page: 3, per_page: 10, total: 30, from: 11, to: 20 });
      const all = await owner.get(url).expect(200);
      expect(all.body.data).toHaveLength(25);
      expect(all.body.meta.per_page).toBe(25);
      expect((await owner.get(`${url}?per_page=500`).expect(200)).body.meta.per_page).toBe(100);
    });

    it('search is case-insensitive and contains', async () => {
      await seedRows(e, 30);
      const target = e.make(17)[e.unique] as string;
      const res = await owner.get(`${url}?filter[search]=${encodeURIComponent(target.toLowerCase())}`).expect(200);
      expect(res.body.meta.total).toBe(1);
      expect(res.body.data[0][e.unique]).toBe(target);
      expect((await owner.get(`${url}?filter[search]=no-such-thing`).expect(200)).body.meta.total).toBe(0);
    });

    it('sorts by the unique field, 400 for a sort that is not allowed', async () => {
      await seedRows(e, 3);
      expect((await owner.get(url).expect(200)).body.data[0][e.unique]).toBe(e.make(1)[e.unique]);
      expect((await owner.get(`${url}?sort=-${e.unique}`).expect(200)).body.data[0][e.unique]).toBe(e.make(3)[e.unique]);
      const bad = await owner.get(`${url}?sort=not_a_column`).expect(400);
      expect(bad.body.message).toMatch(
        /^Requested sort\(s\) `not_a_column` is not allowed\. Allowed sort\(s\) are `.*id, created_at, updated_at, deleted_at.*`\.$/,
      );
    });

    it('create trims, returns 201 and the resource', async () => {
      const payload = e.make(1);
      const res = await owner.post(url, { ...payload, [e.unique]: `  ${String(payload[e.unique])}  ` }).expect(201);
      expect(res.body.data).toMatchObject(payload);
      expect(res.body.data.deleted_at).toBeNull();
      expect(await rawRow(e.table, res.body.data.id)).toMatchObject({ [e.unique]: payload[e.unique] });
    });

    it('create requires the required fields (422)', async () => {
      const res = await owner.post(url, {}).expect(422);
      expect(Object.keys(res.body.errors).sort()).toEqual([...e.required].sort());
      expect(res.body.message).toContain('is required');
    });

    it('create rejects an invalid value (422 on that field)', async () => {
      const res = await owner.post(url, { ...e.make(1), ...e.invalid }).expect(422);
      expect(Object.keys(res.body.errors).sort()).toEqual(Object.keys(e.invalid).sort());
    });

    it('a duplicate is "Already exists", ignoring case; a soft-deleted record still blocks the value', async () => {
      const field = e.unique;
      const record = await db()[e.table].store(e.make(1));
      const duplicate = { ...e.make(2), [field]: String(e.make(1)[field]).toLowerCase() };
      const first = await owner.post(url, duplicate).expect(422);
      expect(first.body.message).toBe('Already exists');
      expect(first.body.errors[field]).toEqual(['Already exists']);

      await db()[e.table].trash(record.id);
      expect((await owner.post(url, duplicate).expect(422)).body.errors[field]).toEqual(['Already exists']);

      await (ctx.prisma.db as unknown as Record<string, { restore(id: unknown): Promise<unknown> }>)[e.table].restore(record.id);
      const other = await db()[e.table].store(e.make(3));
      expect((await owner.put(`${url}/${String(other.id)}`, duplicate).expect(422)).body.errors[field]).toEqual(['Already exists']);
    });

    it('update: keeps its own unique value, changes the record, 404 for an unknown id', async () => {
      const record = await db()[e.table].store(e.make(1));
      await owner.put(`${url}/${String(record.id)}`, e.make(1)).expect(200);
      const res = await owner.put(`${url}/${String(record.id)}`, e.make(2)).expect(200);
      expect(res.body.data).toMatchObject({ id: Number(record.id), ...e.make(2) });
      expect(await rawRow(e.table, Number(record.id))).toMatchObject({ [e.unique]: e.make(2)[e.unique] });
      const missing = await owner.put(`${url}/999999`, e.make(5)).expect(404);
      expect(missing.body.message).toMatch(/^No query results for model \[App\\Models\\\w+\] 999999$/);
    });

    it('soft delete, trashed filter, restore', async () => {
      const record = await db()[e.table].store(e.make(1));
      await db()[e.table].store(e.make(2));
      const id = String(record.id);

      await owner.delete(`${url}/${id}`).expect(204);
      expect((await rawRow(e.table, Number(id))).deleted_at).not.toBeNull();
      expect((await owner.get(url)).body.meta.total).toBe(1);
      expect((await owner.get(`${url}?filter[trashed]=with`)).body.meta.total).toBe(2);
      const only = await owner.get(`${url}?filter[trashed]=only`);
      expect(only.body.meta.total).toBe(1);
      expect(only.body.data[0].id).toBe(Number(id));

      // a deleted record is for the Super Admin only: the filter is ignored for anyone else (Viewer, and so Admin: same code path)
      const liveAreas = (await ctx.prisma.areas.findMany({ select: { id: true } })).map((a) => Number(a.id));
      await seedViewer(ctx.prisma, { areaIds: liveAreas });
      const reader = newBrowser();
      await reader.login('viewer@example.test', VIEWER_PASSWORD);
      const plainIds = ((await reader.get(url).expect(200)).body.data as { id: number }[]).map((r) => r.id);
      for (const mode of ['only', 'with']) {
        const ignored = ((await reader.get(`${url}?filter[trashed]=${mode}`).expect(200)).body.data as { id: number }[]).map((r) => r.id);
        expect(ignored).toEqual(plainIds);
        expect(ignored).not.toContain(Number(id));
      }

      // show still returns it; deleting or editing it again is 404
      const shown = await owner.get(`${url}/${id}`).expect(200);
      expect(shown.body.data.deleted_at).not.toBeNull();
      await owner.delete(`${url}/${id}`).expect(404);
      await owner.put(`${url}/${id}`, e.make(1)).expect(404);

      const restored = await owner.post(`${url}/${id}/restore`).expect(200);
      expect(restored.body.data).toMatchObject({ id: Number(id), deleted_at: null });
      expect((await owner.get(url)).body.meta.total).toBe(2);
    });

    it('force delete needs a trashed record and a reason (409 / 422), logs the reason', async () => {
      const logSpy = jest.spyOn(Logger.prototype, 'log');
      const record = await db()[e.table].store(e.make(1));
      const id = String(record.id);
      const conflict = await owner.deleteWithBody(`${url}/${id}/force`, { reason: 'Wrong entry' }).expect(409);
      expect(conflict.body).toEqual({ message: 'Delete the record first; hard delete is only allowed from Deleted data.' });

      await db()[e.table].trash(record.id);
      expect((await owner.deleteWithBody(`${url}/${id}/force`, {}).expect(422)).body.errors).toHaveProperty('reason');
      expect((await owner.deleteWithBody(`${url}/${id}/force`, { reason: 'oops' }).expect(422)).body.errors).toHaveProperty('reason');

      await owner.deleteWithBody(`${url}/${id}/force`, { reason: 'Duplicate entry' }).expect(204);
      expect(await rawRow(e.table, Number(id))).toBeUndefined();
      expect(
        logSpy.mock.calls.some(([m]) => String(m).includes('Master record permanently deleted') && String(m).includes('Duplicate entry')),
      ).toBe(true);
      await owner.deleteWithBody(`${url}/${id}/force`, { reason: 'Duplicate entry' }).expect(404);
      logSpy.mockRestore();
    });
  });

  // ---- specifics of Laravel MasterDataCrudTest ----

  it('area code is stored uppercase without spaces and defaults to active', async () => {
    const res = await owner.post('/api/v1/areas', { code: ' new area ', name: 'New Area' }).expect(201);
    expect(res.body.data).toMatchObject({ code: 'NEWAREA', is_active: true });
    expect((await owner.post('/api/v1/areas', { code: 'bad/code', name: 'Bad' }).expect(422)).body.errors.code).toEqual([
      'Use only letters, numbers, "-" or "_".',
    ]);
  });

  it('a unique index race is reported as "Already exists" on the field (mapping of the index, not the pre-check)', async () => {
    await ctx.prisma.db.areas.store({ code: 'GAS', name: 'Gas Analyzer' });
    await expect(ctx.prisma.db.areas.store({ code: 'gas', name: 'Gas again' })).rejects.toMatchObject({});
    const { uniqueViolationErrors } = await import('../src/common/filters/unique-violation');
    const error = await ctx.prisma.db.areas.store({ code: 'Gas', name: 'again' }).catch((e: unknown) => e);
    expect(uniqueViolationErrors(error)).toEqual({ code: ['Already exists'] });
  });

  it('a training validity can be empty', async () => {
    const res = await owner
      .post('/api/v1/trainings', { name: 'Toolbox basics', group: 'Internal Contractors', validity_months: null })
      .expect(201);
    expect(res.body.data.validity_months).toBeNull();
  });

  it('trainings: code is optional, new trainings go to the end of the catalog, list follows the catalog order', async () => {
    const a = (await owner.post('/api/v1/trainings', { name: 'B job', group: 'Job-Specific Training' }).expect(201)).body.data;
    const b = (await owner.post('/api/v1/trainings', { name: 'A orientation', group: 'Safety Orientation Training' }).expect(201)).body
      .data;
    expect(b.sort_order).toBe(a.sort_order + 1);
    expect(a.group_label).toBe('Job-Specific Training');
    const list = (await owner.get('/api/v1/trainings')).body.data.map((t: { name: string }) => t.name);
    expect(list).toEqual(['A orientation', 'B job']); // group rank first
    const desc = (await owner.get('/api/v1/trainings?sort=-group')).body.data.map((t: { name: string }) => t.name);
    expect(desc).toEqual(['B job', 'A orientation']);
    expect((await owner.get('/api/v1/trainings?filter[group]=Job-Specific%20Training')).body.meta.total).toBe(1);
  });

  it('partial unique index: a training code is free again after the holder is deleted, but blocks while active (Laravel wording)', async () => {
    const first = (await owner.post('/api/v1/trainings', { code: 'GHS001', name: 'Gas one', group: 'Statutory Training' }).expect(201)).body
      .data;
    const dup = await owner.post('/api/v1/trainings', { code: 'ghs001', name: 'Gas two', group: 'Statutory Training' }).expect(422);
    expect(dup.body.errors.code).toEqual(['Already exists']);
    await owner.delete(`/api/v1/trainings/${first.id}`).expect(204);
    const second = await owner.post('/api/v1/trainings', { code: 'GHS001', name: 'Gas two', group: 'Statutory Training' }).expect(201);
    // restoring the old one would now collide on the code
    const restore = await owner.post(`/api/v1/trainings/${first.id}/restore`).expect(422);
    expect(restore.body.errors.code).toEqual(['Another training uses this code. Change its code first.']);
    // a race past the pre-check is mapped from the index to the code field
    const { uniqueViolationErrors } = await import('../src/common/filters/unique-violation');
    const raced = await ctx.prisma.db.trainings
      .store({ code: 'ghs001', name: 'Gas three', group: 'Statutory Training', sort_order: 9 })
      .catch((e: unknown) => e);
    expect(uniqueViolationErrors(raced)).toEqual({ code: ['Already exists'] });
    expect(second.body.data.code).toBe('GHS001');
  });

  it('training validity change recomputes the expiry date of done records (K83)', async () => {
    const t = (await owner.post('/api/v1/trainings', { name: 'Hot Work', group: 'Job-Specific Training', validity_months: 12 }).expect(201))
      .body.data;
    const w = await ctx.prisma.db.positions.store({ name: 'P', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' });
    const worker = await ctx.prisma.db.workers.store({
      uid: 'W1',
      name: 'W',
      short_name: 'W',
      gender: 'M',
      domicile_ring: 'Ring 1',
      address: 'x',
      join_date: new Date('2026-01-01T00:00:00Z'),
      status: 'Active',
      position_id: w.id,
      area_id: BigInt(gas),
    });
    const rec = await ctx.prisma.db.training_records.store({
      worker_id: worker.id,
      training_id: BigInt(t.id),
      status: 'done',
      date: new Date('2026-01-31T00:00:00Z'),
      result: 'pass',
      expiry_date: new Date('2027-01-31T00:00:00Z'),
    });
    await owner.put(`/api/v1/trainings/${t.id}`, { name: 'Hot Work', group: 'Job-Specific Training', validity_months: 1 }).expect(200);
    const after = await rawRow('training_records', Number(rec.id));
    expect((after.expiry_date as Date).toISOString().slice(0, 10)).toBe('2026-02-28'); // 31-Jan + 1 month, no overflow
  });

  // ---- contracts ----

  const contractBody = (over: Record<string, unknown> = {}) => ({
    number: 'C-001',
    description: 'Gas analyzer service',
    client: 'PTFI',
    owner_department: 'Smelter',
    area_id: gas,
    start_date: '2026-01-01',
    end_date: '2026-12-31',
    manpower_plan: 9,
    ...over,
  });

  it('contracts: create / validation / date rules / area reference', async () => {
    const res = await owner.post('/api/v1/contracts', contractBody({ is_iujp_holder: true, crp: 'CRP1' })).expect(201);
    expect(res.body.data).toMatchObject({
      number: 'C-001',
      start_date: '2026-01-01',
      end_date: '2026-12-31',
      manpower_plan: 9,
      is_iujp_holder: true,
      area: { id: gas, name: 'Gas test' },
    });
    const bad = await owner
      .post(
        '/api/v1/contracts',
        contractBody({ number: 'C-002', end_date: '2025-01-01', manpower_plan: -1, area_id: 999999, start_date: '2026-02-30' }),
      )
      .expect(422);
    expect(bad.body.errors.end_date).toEqual(['The end date field must be a date after or equal to start date.']);
    expect(bad.body.errors.start_date).toEqual(['The start date field must match the format Y-m-d.']);
    expect(bad.body.errors.manpower_plan).toEqual(['The manpower plan field must be at least 0.']);
    expect(bad.body.errors.area_id).toEqual(['The selected area id is invalid.']);
    expect(
      (await owner.post('/api/v1/contracts', contractBody({ number: 'x', manpower_plan: 100001 })).expect(422)).body.errors.manpower_plan,
    ).toEqual(['The manpower plan field must not be greater than 100000.']);
  });

  it('contracts: period filter overlaps [start,end]; invalid period is 422', async () => {
    await owner.post('/api/v1/contracts', contractBody()).expect(201);
    await owner.post('/api/v1/contracts', contractBody({ number: 'C-002', start_date: '2027-01-01', end_date: '2027-06-30' })).expect(201);
    expect((await owner.get('/api/v1/contracts?filter[period_from]=2026-06-01&filter[period_to]=2026-06-30')).body.meta.total).toBe(1);
    expect((await owner.get('/api/v1/contracts?filter[period_from]=2026-06-01')).body.meta.total).toBe(2);
    const bad = await owner.get('/api/v1/contracts?filter[period_from]=2026-06-30&filter[period_to]=2026-06-01').expect(422);
    expect(bad.body.errors['filter.period_to']).toEqual([
      'The filter.period to field must be a date after or equal to filter.period from.',
    ]);
    expect((await owner.get('/api/v1/contracts?filter[period_from]=June').expect(422)).body.errors['filter.period_from']).toEqual([
      'The filter.period from field must match the format Y-m-d.',
    ]);
    expect((await owner.get('/api/v1/contracts?include=area')).status).toBe(200);
    const inc = await owner.get('/api/v1/contracts?include=nope').expect(400);
    expect(inc.body.message).toBe('Requested include(s) `nope` are not allowed. Allowed include(s) are `area, areaCount, areaExists`.');
  });

  it('contracts: an unchanged historical area is kept on update, a new deleted area is refused', async () => {
    const created = (await owner.post('/api/v1/contracts', contractBody()).expect(201)).body.data;
    await ctx.prisma.db.areas.trash(gas);
    await owner.put(`/api/v1/contracts/${created.id}`, contractBody({ description: 'changed' })).expect(200); // same (deleted) area
    const move = await owner.put(`/api/v1/contracts/${created.id}`, contractBody({ area_id: ic })).expect(200);
    expect(move.body.data.area).toEqual({ id: ic, name: 'I&C test' });
    expect((await owner.put(`/api/v1/contracts/${created.id}`, contractBody({ area_id: gas })).expect(422)).body.errors.area_id).toEqual([
      'The selected area id is invalid.',
    ]);
    const shown = await owner.get(`/api/v1/contracts/${created.id}`).expect(200);
    expect(shown.body.data.area.id).toBe(ic);
  });

  // ---- workers ----

  const workerBody = (over: Record<string, unknown> = {}) => ({
    uid: 'VTS-001',
    name: 'Budi Santoso',
    short_name: 'Budi',
    gender: 'M',
    domicile_ring: 'Ring 1',
    address: 'Gresik',
    position_id: 0,
    area_id: gas,
    join_date: '2026-01-01',
    status: 'Active',
    ...over,
  });
  const makePosition = async (name = 'Technician') =>
    Number((await ctx.prisma.db.positions.store({ name, stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' })).id);

  it('workers: create, end-date rules by status, unique uid ignoring case', async () => {
    const position = await makePosition();
    const res = await owner.post('/api/v1/workers', workerBody({ position_id: position })).expect(201);
    expect(res.body.data).toMatchObject({
      uid: 'VTS-001',
      end_date: null,
      induction_date: null,
      area: { id: gas, name: 'Gas test' },
      position: { id: position, name: 'Technician' },
    });
    const resigned = await owner
      .post('/api/v1/workers', workerBody({ uid: 'VTS-002', position_id: position, status: 'Resigned' }))
      .expect(422);
    expect(resigned.body.errors.end_date).toEqual(['The end date field is required unless status is in Active.']);
    const active = await owner
      .post('/api/v1/workers', workerBody({ uid: 'VTS-003', position_id: position, end_date: '2026-05-01' }))
      .expect(422);
    expect(active.body.errors.end_date).toEqual(['The end date field is prohibited when status is Active.']);
    const before = await owner
      .post('/api/v1/workers', workerBody({ uid: 'VTS-004', position_id: position, status: 'Inactive', end_date: '2025-12-31' }))
      .expect(422);
    expect(before.body.errors.end_date).toEqual(['The end date field must be a date after or equal to join date.']);
    await owner
      .post('/api/v1/workers', workerBody({ uid: 'VTS-005', position_id: position, status: 'Resigned', end_date: '2026-05-01' }))
      .expect(201);
    expect(
      (await owner.post('/api/v1/workers', workerBody({ uid: 'vts-001', position_id: position })).expect(422)).body.errors.uid,
    ).toEqual(['Already exists']);
    const invalid = await owner
      .post('/api/v1/workers', workerBody({ uid: 'V9', position_id: position, gender: 'X', domicile_ring: 'Ring 9', status: 'Gone' }))
      .expect(422);
    expect(Object.keys(invalid.body.errors).sort()).toEqual(['domicile_ring', 'end_date', 'gender', 'status'].sort());
    expect(invalid.body.errors.gender).toEqual(['The selected gender is invalid.']);
  });

  it('workers/available: active, joined, optional area, paged by name; filter by area; position filter', async () => {
    const position = await makePosition();
    await owner.post('/api/v1/workers', workerBody({ uid: 'A', name: 'Zed', position_id: position })).expect(201);
    await owner.post('/api/v1/workers', workerBody({ uid: 'B', name: 'Amy', position_id: position, area_id: ic })).expect(201);
    await owner
      .post('/api/v1/workers', workerBody({ uid: 'C', name: 'Future', position_id: position, join_date: '2999-01-01' }))
      .expect(201);
    await owner
      .post('/api/v1/workers', workerBody({ uid: 'D', name: 'Gone', position_id: position, status: 'Inactive', end_date: '2026-02-01' }))
      .expect(201);
    const all = await owner.get('/api/v1/workers/available').expect(200);
    expect(all.body.data.map((w: { name: string }) => w.name)).toEqual(['Amy', 'Zed']);
    expect(all.body.meta.per_page).toBe(25);
    expect((await owner.get(`/api/v1/workers/available?area_id=${gas}`)).body.data.map((w: { name: string }) => w.name)).toEqual(['Zed']);
    expect((await owner.get('/api/v1/workers/available?area_id=abc').expect(422)).body.errors.area_id).toEqual([
      'The area id field must be an integer.',
    ]);
    expect((await owner.get('/api/v1/workers/available?per_page=0')).body.meta.per_page).toBe(1);
    expect((await owner.get('/api/v1/workers/available?per_page=999')).body.meta.per_page).toBe(100);
    expect((await owner.get(`/api/v1/workers?filter[position_id]=${position}&filter[status]=Active`)).body.meta.total).toBe(3);
    expect((await owner.get(`/api/v1/workers?filter[area_id]=${ic}`)).body.data.map((w: { uid: string }) => w.uid)).toEqual(['B']);
    await owner.get('/api/v1/workers/not-a-number').expect(404);
  });

  // ---- equipment ----

  const equipmentBody = (over: Record<string, unknown> = {}) => ({
    tag: '4221-AIT-0121',
    component_name: 'O2 analyzer',
    location: 'Acid plant',
    status: 'Active',
    area_id: 0,
    instrument_type_id: 0,
    plant_area_id: 0,
    ...over,
  });
  const equipmentRefs = async () => {
    const type = await ctx.prisma.db.instrument_types.store({ name: 'Analyzer' });
    const plant = await ctx.prisma.db.plant_areas.store({ name: 'Acid' });
    return { instrument_type_id: Number(type.id), plant_area_id: Number(plant.id) };
  };

  it('equipment: GAS tags are normalised and must match the pattern; other areas are free text', async () => {
    const refs = await equipmentRefs();
    await ctx.prisma.areas.updateMany({ where: { code: 'T-GAS' }, data: { code: 'GAS' } });
    try {
      const ok = await owner.post('/api/v1/equipment', equipmentBody({ ...refs, area_id: gas, tag: ' 4221-ait00121 ' })).expect(201);
      expect(ok.body.data).toMatchObject({
        tag: '4221-AIT-0121',
        activity_count: 0,
        photos_count: 0,
        area: { id: gas, code: 'GAS' },
        instrument_type: { name: 'Analyzer' },
        plant_area: { name: 'Acid' },
      });
      const bad = await owner.post('/api/v1/equipment', equipmentBody({ ...refs, area_id: gas, tag: '3380 at 1' })).expect(422);
      expect(bad.body.errors.tag).toEqual(['Tag format must be NNNN-AIT-NNNN']);
      expect(
        (await owner.post('/api/v1/equipment', equipmentBody({ ...refs, area_id: gas, tag: '4221-ait-121' })).expect(422)).body.errors.tag,
      ).toEqual(['Already exists']);
      const free = await owner.post('/api/v1/equipment', equipmentBody({ ...refs, area_id: ic, tag: 'ER free text 1' })).expect(201);
      expect(free.body.data.tag).toBe('ER free text 1');
      expect(
        (await owner.post('/api/v1/equipment', equipmentBody({ ...refs, area_id: ic, tag: 'x'.repeat(51) })).expect(422)).body.errors.tag,
      ).toHaveLength(1);
    } finally {
      await ctx.prisma.areas.updateMany({ where: { code: 'GAS' }, data: { code: 'T-GAS' } });
    }
  });

  it('equipment: needs an active area (new assignment); photo and activity counts', async () => {
    const refs = await equipmentRefs();
    await ctx.prisma.areas.updateMany({ where: { code: 'T-IC' }, data: { is_active: false } });
    const res = await owner.post('/api/v1/equipment', equipmentBody({ ...refs, area_id: ic, tag: 'E1' })).expect(422);
    expect(res.body.errors.area_id).toEqual(['Choose an active area.']);
    await ctx.prisma.areas.updateMany({ where: { code: 'T-IC' }, data: { is_active: true } });
    const created = (await owner.post('/api/v1/equipment', equipmentBody({ ...refs, area_id: ic, tag: 'E1' })).expect(201)).body.data;
    await ctx.prisma.areas.updateMany({ where: { code: 'T-IC' }, data: { is_active: false } });
    await owner.put(`/api/v1/equipment/${created.id}`, equipmentBody({ ...refs, area_id: ic, tag: 'E1', location: 'moved' })).expect(200); // unchanged area is kept
    await ctx.prisma
      .$executeRaw`INSERT INTO attachments (attachable_type, attachable_id, disk, path, file_name, mime, size, kind, created_at, updated_at)
      VALUES ('App\\Models\\Equipment', ${BigInt(created.id)}, 'local', 'p', 'f.jpg', 'image/jpeg', 1, 'photo', now(), now())`;
    expect((await owner.get(`/api/v1/equipment/${created.id}`)).body.data.photos_count).toBe(1);
    await ctx.prisma.areas.updateMany({ where: { code: 'T-IC' }, data: { is_active: true } });
  });

  // ---- ppe items / check types / criteria ----

  it('ppe-items: sizes are trimmed, deduplicated ignoring case, present; category reference', async () => {
    const category = Number((await ctx.prisma.db.ppe_categories.store({ name: 'Head' })).id);
    const body = (over: Record<string, unknown> = {}) => ({
      name: 'Helmet',
      unit: 'pcs',
      sizes: [' S ', 'M', ''],
      ppe_category_id: category,
      ...over,
    });
    const res = await owner.post('/api/v1/ppe-items', body()).expect(201);
    expect(res.body.data).toMatchObject({
      sizes: ['S', 'M'],
      min_stock: null,
      is_active: true,
      ppe_category: { id: category, name: 'Head' },
      ppe_check_type: null,
    });
    const none = await owner.post('/api/v1/ppe-items', body({ name: 'Gloves', sizes: null })).expect(201);
    expect(none.body.data.sizes).toEqual([]);
    const missing = await owner.post('/api/v1/ppe-items', { name: 'X', unit: 'pcs', ppe_category_id: category }).expect(422);
    expect(missing.body.errors.sizes).toEqual(['The sizes field must be present.']);
    const dup = await owner.post('/api/v1/ppe-items', body({ name: 'Boots', sizes: ['L', 'l'] })).expect(422);
    expect(dup.body.errors['sizes.1']).toEqual(['The sizes.1 field has a duplicate value.']);
    expect(
      (
        await owner
          .post('/api/v1/ppe-items', body({ name: 'Z', ppe_category_id: 999999, ppe_check_type_id: 999999, min_stock: -1 }))
          .expect(422)
      ).body.errors,
    ).toMatchObject({
      ppe_category_id: ['The selected ppe category id is invalid.'],
      ppe_check_type_id: ['The selected ppe check type id is invalid.'],
      min_stock: ['The min stock field must be at least 0.'],
    });
    expect((await owner.get('/api/v1/ppe-items?filter[is_active]=true')).body.meta.total).toBe(2);
    expect((await owner.get(`/api/v1/ppe-items?filter[ppe_category_id]=${category}&filter[search]=helm`)).body.meta.total).toBe(1);
  });

  it('ppe-check-types: counts, criteria replace (trim, drop blanks, idempotent, soft delete the old ones)', async () => {
    const type = (await owner.post('/api/v1/ppe-check-types', { name: 'Helmet' }).expect(201)).body.data;
    expect(type).toMatchObject({ criteria_count: 0, ppe_items_count: 0 });
    expect((await owner.get(`/api/v1/ppe-check-types/${type.id}/criteria`)).body).toEqual({ data: [] });
    const put = await owner.put(`/api/v1/ppe-check-types/${type.id}/criteria`, { lines: [' No cracks ', '', 'Strap ok'] }).expect(200);
    expect(put.body.data.map((c: { text: string; sort_order: number }) => [c.text, c.sort_order])).toEqual([
      ['No cracks', 1],
      ['Strap ok', 2],
    ]);
    expect(put.body.data[0]).toEqual({ id: expect.any(Number), text: 'No cracks', sort_order: 1 });
    const again = await owner.put(`/api/v1/ppe-check-types/${type.id}/criteria`, { lines: ['No cracks', 'Strap ok'] }).expect(200);
    expect(again.body.data.map((c: { id: number }) => c.id)).toEqual(put.body.data.map((c: { id: number }) => c.id));
    const replaced = await owner.put(`/api/v1/ppe-check-types/${type.id}/criteria`, { lines: ['Only one'] }).expect(200);
    expect(replaced.body.data).toHaveLength(1);
    const rows = await ctx.prisma.$queryRaw<
      { deleted_at: Date | null }[]
    >`SELECT deleted_at FROM ppe_criteria WHERE ppe_check_type_id = ${BigInt(type.id)}`;
    expect(rows.filter((r) => r.deleted_at !== null)).toHaveLength(2);
    expect((await owner.get(`/api/v1/ppe-check-types/${type.id}`)).body.data.criteria_count).toBe(1);
    const empty = await owner.put(`/api/v1/ppe-check-types/${type.id}/criteria`, { lines: ['   ', ''] }).expect(422);
    expect(empty.body.errors.lines).toEqual(['Enter at least one criterion.']);
    expect(
      (await owner.put(`/api/v1/ppe-check-types/${type.id}/criteria`, { lines: ['x'.repeat(501)] }).expect(422)).body.errors['lines.0'],
    ).toBeDefined();
    await owner.get('/api/v1/ppe-check-types/999999/criteria').expect(404);
    await owner.put('/api/v1/ppe-check-types/999999/criteria', { lines: ['a'] }).expect(404);
    await owner.delete(`/api/v1/ppe-check-types/${type.id}`).expect(204);
    expect((await owner.get(`/api/v1/ppe-check-types/${type.id}/criteria`)).status).toBe(200); // deleted types stay readable
    await owner.put(`/api/v1/ppe-check-types/${type.id}/criteria`, { lines: ['a'] }).expect(404);
  });

  it('force delete of a record that is still referenced is 409 and keeps the row and its reason untouched', async () => {
    const category = Number((await ctx.prisma.db.ppe_categories.store({ name: 'Head' })).id);
    await owner.post('/api/v1/ppe-items', { name: 'Helmet', unit: 'pcs', sizes: [], ppe_category_id: category }).expect(201);
    await owner.delete(`/api/v1/ppe-categories/${category}`).expect(204);
    const res = await owner.deleteWithBody(`/api/v1/ppe-categories/${category}/force`, { reason: 'Cleaning up' }).expect(409);
    expect(res.body).toEqual({ message: 'This record is still referenced. Keep it in Deleted data to preserve history.' });
    const row = (
      await ctx.prisma.$queryRaw<
        { deletion_reason: string | null }[]
      >`SELECT deletion_reason FROM ppe_categories WHERE id = ${BigInt(category)}`
    )[0];
    expect(row.deletion_reason).toBeNull(); // the whole transaction was rolled back
  });

  // ---- authorization, area scope, mass assignment ----

  describe('viewer', () => {
    let viewer: Browser;
    beforeEach(async () => {
      await seedViewer(ctx.prisma, { areaIds: [gas] });
      viewer = newBrowser();
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    });

    it('may read masters but every write is 403 (before validation)', async () => {
      const position = await makePosition();
      expect((await viewer.get('/api/v1/positions')).status).toBe(200);
      expect((await viewer.post('/api/v1/positions', {})).status).toBe(403);
      expect((await viewer.put(`/api/v1/positions/${position}`, {})).status).toBe(403);
      expect((await viewer.delete(`/api/v1/positions/${position}`)).status).toBe(403);
      expect((await viewer.post(`/api/v1/positions/${position}/restore`)).status).toBe(403);
      expect((await viewer.deleteWithBody(`/api/v1/positions/${position}/force`, { reason: 'long enough' })).status).toBe(403);
      expect((await viewer.put(`/api/v1/ppe-check-types/${position}/criteria`, { lines: ['x'] })).status).toBe(403);
      expect((await viewer.get('/api/v1/workers/available')).status).toBe(200);
      expect((await viewer.get('/api/v1/settings')).status).toBe(200);
      expect((await viewer.put('/api/v1/settings', { max_hours_per_day: 8, tbm_repeat_days: 30 })).status).toBe(403);
      expect(await ctx.prisma.positions.count()).toBe(1);
    });

    it('sees only the records of their areas (list, show, filter cannot widen) and other areas are 404, not 403', async () => {
      const position = await makePosition();
      const gasWorker = (await owner.post('/api/v1/workers', workerBody({ uid: 'G1', position_id: position, area_id: gas })).expect(201))
        .body.data;
      const icWorker = (await owner.post('/api/v1/workers', workerBody({ uid: 'I1', position_id: position, area_id: ic })).expect(201)).body
        .data;
      const icContract = (await owner.post('/api/v1/contracts', contractBody({ area_id: ic })).expect(201)).body.data;
      const list = await viewer.get('/api/v1/workers').expect(200);
      expect(list.body.data.map((w: { uid: string }) => w.uid)).toEqual(['G1']);
      expect((await viewer.get(`/api/v1/workers?filter[area_id]=${ic}`)).body.meta.total).toBe(0);
      expect((await viewer.get(`/api/v1/workers?filter[area_id]=${ic},${gas}`)).body.meta.total).toBe(1);
      expect((await viewer.get(`/api/v1/workers/${gasWorker.id}`)).status).toBe(200);
      const hidden = await viewer.get(`/api/v1/workers/${icWorker.id}`).expect(404);
      expect(hidden.body.message).toBe(`No query results for model [App\\Models\\Worker] ${icWorker.id}`);
      expect((await viewer.get(`/api/v1/contracts/${icContract.id}`)).status).toBe(404);
      expect((await viewer.get('/api/v1/contracts')).body.meta.total).toBe(0);
      expect((await viewer.get('/api/v1/workers/available')).body.data.map((w: { uid: string }) => w.uid)).toEqual(['G1']);
      expect((await viewer.get(`/api/v1/workers/available?area_id=${ic}`)).body.meta.total).toBe(0);
      // global masters are visible to every viewer
      expect((await viewer.get('/api/v1/positions')).body.meta.total).toBe(1);
    });

    it('a viewer with no area sees no workers / contracts / equipment', async () => {
      await resetAuthState(ctx.prisma);
      ({ gas, ic } = await seedTestAreas(ctx.prisma));
      await seedOwner(ctx.prisma);
      await seedViewer(ctx.prisma, { areaIds: [] });
      const lonely = newBrowser();
      await lonely.login('viewer@example.test', VIEWER_PASSWORD);
      expect((await lonely.get('/api/v1/workers')).body.meta.total).toBe(0);
      expect((await lonely.get('/api/v1/equipment')).body.meta.total).toBe(0);
    });
  });

  it('mass assignment: unknown / protected keys in the body never reach the database', async () => {
    const res = await owner
      .post('/api/v1/instrument-types', {
        name: 'Safe',
        id: 777,
        created_by: 99,
        updated_by: 99,
        deleted_at: '2020-01-01',
        deletion_reason: 'x',
        created_at: '2000-01-01T00:00:00Z',
        is_admin: true,
      })
      .expect(201);
    expect(res.body.data.id).not.toBe(777);
    expect(res.body.data).toMatchObject({ deleted_at: null });
    const row = await rawRow('instrument_types', res.body.data.id);
    expect(row.deleted_at).toBeNull();
    expect(row.deletion_reason).toBeNull();
    expect(Number(row.created_by)).not.toBe(99);
    expect((row.created_at as Date).getUTCFullYear()).toBeGreaterThan(2020);
    const upd = await owner
      .put(`/api/v1/instrument-types/${res.body.data.id}`, { name: 'Safe 2', id: 5, deleted_at: '2020-01-01', created_by: 3 })
      .expect(200);
    expect(upd.body.data).toMatchObject({ id: res.body.data.id, name: 'Safe 2', deleted_at: null });
    expect(Number((await rawRow('instrument_types', res.body.data.id)).created_by)).not.toBe(3);
  });

  it('IDOR / odd ids: non-numeric and huge ids are 404; SQL-ish values stay data', async () => {
    await owner.get('/api/v1/positions/abc').expect(404);
    await owner.get('/api/v1/positions/99999999999999999999').expect(404);
    await owner.get('/api/v1/positions?filter[search]=%27%3B%20DROP%20TABLE%20positions%3B--').expect(200);
    await owner.get('/api/v1/positions?filter[search]=50%25').expect(200);
    await owner.get('/api/v1/positions?filter[nope]=1').expect(400);
    expect((await owner.get('/api/v1/positions')).status).toBe(200);
  });

  it('search treats % and _ literally', async () => {
    await ctx.prisma.db.positions.store({ name: '100% Safe', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Helper' });
    await ctx.prisma.db.positions.store({ name: 'Plain', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Helper' });
    expect((await owner.get('/api/v1/positions?filter[search]=%25')).body.meta.total).toBe(1);
    expect((await owner.get('/api/v1/positions?filter[search]=_')).body.meta.total).toBe(0);
  });
});
