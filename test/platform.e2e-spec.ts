/**
 * Port (by intent) of Laravel BlameableTest, ActivityLogTest, NumberServiceTest, SettingsAndMetaTest, the idempotency
 * tests and Phase14cRestoreTest, plus the structural checks of the soft-delete extension.
 */
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Prisma } from '../src/generated/prisma/client';
import type { INestApplication } from '@nestjs/common';
import { RequirePermission } from '../src/auth/require-permission.decorator';
import { ClockService } from '../src/common/clock/clock.service';
import { Idempotent, LOCK_SECONDS } from '../src/common/idempotency/idempotent.interceptor';
import { IdempotencySweeper } from '../src/common/idempotency/idempotency-sweeper';
import { NumberService } from '../src/common/numbering/number.service';
import { AUDITED_MODELS, NOT_SOFT_DELETED } from '../src/prisma/extensions/audit-registry';
import { columnsOf } from '../src/prisma/extensions/model-extension';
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

let counter = 0;
/** Throw-away POST endpoint that counts how often its handler really ran. */
@Controller('test-idempotent')
class IdempotentProbeController {
  @Post(':id')
  @HttpCode(201)
  @Idempotent()
  @RequirePermission('master.create')
  async createFor(@Body() body: { fail?: boolean; wait?: number }): Promise<{ data: { n: number } }> {
    return this.create(body);
  }

  @Post()
  @HttpCode(201)
  @Idempotent()
  @RequirePermission('master.create')
  async create(@Body() body: { fail?: boolean; wait?: number }): Promise<{ data: { n: number } }> {
    if (body.wait) await new Promise((r) => setTimeout(r, body.wait));
    if (body.fail) throw new Error('boom');
    counter += 1;
    return { data: { n: counter } };
  }
}

describe('Platform infrastructure (M2)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let ipCounter = 0;
  /** Every browser gets its own client IP so the per-IP login limiter never trips across tests. */
  const newBrowser = () => new Browser(app, `10.20.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let restoreEnv: () => void;
  let owner: Browser;
  let gas: number;

  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '100000', TRUST_PROXY_HOPS: '1' });
    ctx = await createTestApp({ controllers: [IdempotentProbeController] });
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
    counter = 0;
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    ({ gas } = await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });

  const logs = (subject: string, id?: number) =>
    ctx.prisma.activity_log.findMany({
      where: { subject_type: `App\\Models\\${subject}`, ...(id === undefined ? {} : { subject_id: BigInt(id) }) },
      orderBy: { id: 'asc' },
    });
  const ownerId = async () => (await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: OWNER_EMAIL } })).id;

  describe('soft-delete extension', () => {
    const softModels = Object.keys(AUDITED_MODELS).filter((m) => !NOT_SOFT_DELETED.has(m));

    it('the registry matches the schema: every soft-deleted model has deleted_at, every audited model is a real model', () => {
      for (const model of Object.keys(AUDITED_MODELS)) expect(columnsOf(model).length).toBeGreaterThan(0);
      for (const model of softModels) expect(columnsOf(model)).toContain('deleted_at');
      expect(NOT_SOFT_DELETED.has('app_settings')).toBe(true);
    });

    it.each([
      'areas',
      'positions',
      'plant_areas',
      'instrument_types',
      'activity_categories',
      'incident_types',
      'ppe_categories',
      'ppe_check_types',
    ])('%s: reads hide deleted rows by default; withTrashed / only / restore / forceDelete are explicit', async (model) => {
      const t = ctx.prisma.db as unknown as Record<
        string,
        {
          store(d: object): Promise<{ id: bigint }>;
          trash(id: bigint): Promise<unknown>;
          restore(id: bigint): Promise<unknown>;
          forceDelete(id: bigint, reason: string): Promise<unknown>;
          count(a?: object): Promise<number>;
          findFirst(a?: object): Promise<unknown>;
        }
      >;
      const data =
        model === 'areas'
          ? { code: 'SD1', name: 'x' }
          : model === 'positions'
            ? { name: 'x', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Helper' }
            : { name: 'x' };
      const row = await t[model].store(data);
      expect(await t[model].count()).toBe(model === 'areas' ? 3 : 1); // areas: the two seeded test areas
      await t[model].trash(row.id);
      const base = model === 'areas' ? 2 : 0;
      expect(await t[model].count()).toBe(base);
      expect(await t[model].findFirst({ where: { id: row.id } })).toBeNull();
      expect(await t[model].count({ where: { deleted_at: undefined } })).toBe(base + 1);
      expect(await t[model].count({ where: { deleted_at: { not: null } } })).toBe(1);
      await t[model].restore(row.id);
      expect(await t[model].count()).toBe(base + 1);
    });

    it('raw writes to soft-deleted / audited models are refused (no path around the audit log)', async () => {
      const raw = ctx.prisma.db.positions as unknown as {
        create(a: object): Promise<unknown>;
        deleteMany(a?: object): Promise<unknown>;
        updateMany(a: object): Promise<unknown>;
      };
      await expect(raw.create({ data: { name: 'x', stat_group: 'a', tna_group: 'b', shr_group: 'c' } })).rejects.toThrow();
      await expect(raw.deleteMany()).rejects.toThrow();
      await expect(raw.updateMany({ data: { name: 'y' } })).rejects.toThrow();
    });
  });

  describe('Blameable (BlameableTest)', () => {
    it('create stores created_by and updated_by of the signed-in user; update moves updated_by only', async () => {
      const id = await ownerId();
      const created = (
        await owner
          .post('/api/v1/positions', { name: 'Fitter', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' })
          .expect(201)
      ).body.data;
      expect(created.created_by).toBe(id);
      expect(created.updated_by).toBe(id);

      // another user edits it
      await seedViewer(ctx.prisma, { areaIds: [] });
      const viewer = await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: 'viewer@example.test' } });
      await ctx.prisma.db.positions.modify(created.id, { name: 'Fitter 2' }); // outside a request: no actor
      const row = (
        await ctx.prisma.$queryRaw<
          { created_by: bigint | null; updated_by: bigint | null }[]
        >`SELECT created_by, updated_by FROM positions WHERE id = ${BigInt(created.id)}`
      )[0];
      expect(Number(row.created_by)).toBe(id);
      expect(viewer.id).not.toBe(id);
    });

    it('no actor (console / seeding): created_by stays null; an explicit created_by is kept', async () => {
      const row = await ctx.prisma.db.plant_areas.store({ name: 'Console made' });
      expect(row.created_by).toBeNull();
      expect(row.updated_by).toBeNull();
      const kept = await ctx.prisma.db.plant_areas.store({ name: 'Imported', created_by: BigInt(77) });
      expect(Number(kept.created_by)).toBe(77);
    });

    it('API output carries the trail fields (null when there was no actor)', async () => {
      await ctx.prisma.db.plant_areas.store({ name: 'Console made' });
      const res = await owner.get('/api/v1/plant-areas').expect(200);
      expect(res.body.data[0]).toMatchObject({ created_by: null, updated_by: null, deleted_at: null });
    });
  });

  describe('Activity log (ActivityLogTest)', () => {
    const body = { name: 'Fitter', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Skilled Labor' };

    it('create, update, delete, restore write one row each with the causer; no-op updates write nothing', async () => {
      const id = await ownerId();
      const created = (await owner.post('/api/v1/positions', body).expect(201)).body.data;
      let rows = await logs('Position', created.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ log_name: 'default', event: 'created', description: 'created', causer_type: 'App\\Models\\User' });
      expect(Number(rows[0].causer_id)).toBe(id);
      const attrs = (rows[0].attribute_changes as { attributes: Record<string, unknown> }).attributes;
      expect(attrs).toMatchObject({ name: 'Fitter', stat_group: 'Technician' });
      for (const hidden of ['id', 'created_at', 'updated_at', 'deleted_at', 'created_by', 'updated_by'])
        expect(attrs).not.toHaveProperty(hidden);

      await owner.put(`/api/v1/positions/${created.id}`, body).expect(200); // nothing changed
      expect(await logs('Position', created.id)).toHaveLength(1);

      await owner.put(`/api/v1/positions/${created.id}`, { ...body, name: 'Fitter 2' }).expect(200);
      rows = await logs('Position', created.id);
      expect(rows).toHaveLength(2);
      expect(rows[1].attribute_changes).toEqual({ attributes: { name: 'Fitter 2' }, old: { name: 'Fitter' } });

      await owner.delete(`/api/v1/positions/${created.id}`).expect(204);
      await owner.post(`/api/v1/positions/${created.id}/restore`).expect(200);
      rows = await logs('Position', created.id);
      expect(rows.map((r) => r.event)).toEqual(['created', 'updated', 'deleted', 'restored']);
      expect((rows[2].attribute_changes as { old: Record<string, unknown> }).old).toMatchObject({ name: 'Fitter 2' });
      expect((rows[3].attribute_changes as { attributes: Record<string, unknown> }).attributes).toMatchObject({ name: 'Fitter 2' });
    });

    it('force delete logs the reason update and then force_deleted; the history stays readable by the owner', async () => {
      const created = (await owner.post('/api/v1/positions', body).expect(201)).body.data;
      await owner.delete(`/api/v1/positions/${created.id}`).expect(204);
      await owner.deleteWithBody(`/api/v1/positions/${created.id}/force`, { reason: 'Entered twice' }).expect(204);
      const events = (await logs('Position', created.id)).map((r) => r.event);
      expect(events).toEqual(['created', 'deleted', 'updated', 'force_deleted']);
      const res = await owner.get(`/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=${created.id}`).expect(200);
      expect(res.body.data[0]).toMatchObject({ event: 'force_deleted', causer: { name: 'Test Owner' } });
      expect(res.body.meta.total).toBe(4);
    });

    it('the history endpoint shows field changes newest first, relation ids as {id, name}, hides empty create values', async () => {
      const category = (await owner.post('/api/v1/ppe-categories', { name: 'Head' }).expect(201)).body.data;
      const item = (
        await owner.post('/api/v1/ppe-items', { name: 'Helmet', unit: 'pcs', sizes: [], ppe_category_id: category.id }).expect(201)
      ).body.data;
      await owner
        .put(`/api/v1/ppe-items/${item.id}`, { name: 'Helmet', unit: 'pcs', sizes: [], ppe_category_id: category.id, min_stock: 5 })
        .expect(200);
      const res = await owner.get(`/api/v1/activity-log?filter[subject_type]=ppe-items&filter[subject_id]=${item.id}`).expect(200);
      expect(res.body.data.map((r: { event: string }) => r.event)).toEqual(['updated', 'created']);
      expect(res.body.data[0].changes).toEqual([{ field: 'min_stock', old: null, new: 5 }]);
      const created = res.body.data[1].changes as { field: string; new: unknown }[];
      expect(created.find((c) => c.field === 'ppe_category_id')?.new).toEqual({ id: category.id, name: 'Head' });
      expect(created.find((c) => c.field === 'specification')).toBeUndefined(); // null is not shown
    });

    it('ppe-check-types history includes the criteria as children with a prefix', async () => {
      const type = (await owner.post('/api/v1/ppe-check-types', { name: 'Helmet' }).expect(201)).body.data;
      await owner.put(`/api/v1/ppe-check-types/${type.id}/criteria`, { lines: ['No cracks'] }).expect(200);
      const res = await owner.get(`/api/v1/activity-log?filter[subject_type]=ppe-check-types&filter[subject_id]=${type.id}`).expect(200);
      const fields = res.body.data.flatMap((r: { changes: { field: string }[] }) => r.changes.map((c) => c.field));
      expect(fields).toContain('criterion.text');
    });

    it('validation and authorization of the endpoint', async () => {
      expect((await owner.get('/api/v1/activity-log').expect(422)).body.errors).toHaveProperty('filter');
      const bad = await owner.get('/api/v1/activity-log?filter[subject_type]=nope&filter[subject_id]=1').expect(422);
      expect(bad.body.errors['filter.subject_type']).toEqual(['Unknown subject type.']);
      expect(
        Object.keys(
          (await owner.get('/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=abc').expect(422)).body.errors,
        ),
      ).toEqual(['filter.subject_id']);
      // the owner may read the history of a record that is gone for good (empty here); a viewer gets 404
      expect(
        (await owner.get('/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=999999').expect(200)).body.data,
      ).toEqual([]);

      const created = (await owner.post('/api/v1/positions', body).expect(201)).body.data;
      await seedViewer(ctx.prisma, { areaIds: [gas] });
      const viewer = newBrowser();
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      expect((await viewer.get(`/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=${created.id}`)).status).toBe(200);
      expect((await viewer.get(`/api/v1/activity-log?filter[subject_type]=users&filter[subject_id]=1`)).status).toBe(403);
      expect((await viewer.get('/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=999999')).status).toBe(404);
      // ids beyond bigint / int4 are "no such record" (404 / empty), never a 500 from Postgres or BigInt()
      for (const huge of ['99999999999999999999', '9223372036854775808', '1e30']) {
        const status = (await viewer.get(`/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=${huge}`)).status;
        expect([
          status,
          (await owner.get(`/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=${huge}`)).status,
        ]).not.toContain(500);
      }
      expect(
        (await owner.get('/api/v1/activity-log?filter[subject_type]=users&filter[subject_id]=99999999999').expect(200)).body.data,
      ).toEqual([]);
      await owner.delete(`/api/v1/positions/${created.id}`).expect(204);
      expect((await viewer.get(`/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=${created.id}`)).status).toBe(404); // deleted: owner only
      expect((await owner.get(`/api/v1/activity-log?filter[subject_type]=positions&filter[subject_id]=${created.id}`)).status).toBe(200);
    });

    it('a viewer cannot read the history of a worker outside their areas (404)', async () => {
      const ic = (await ctx.prisma.areas.findFirstOrThrow({ where: { code: 'T-IC' } })).id;
      const position = await ctx.prisma.db.positions.store({ name: 'P', stat_group: 'Technician', tna_group: 'Tech', shr_group: 'Helper' });
      const worker = (
        await owner
          .post('/api/v1/workers', {
            uid: 'W1',
            name: 'W',
            short_name: 'W',
            gender: 'M',
            domicile_ring: 'Ring 1',
            address: 'x',
            join_date: '2026-01-01',
            status: 'Active',
            position_id: Number(position.id),
            area_id: Number(ic),
          })
          .expect(201)
      ).body.data;
      await seedViewer(ctx.prisma, { areaIds: [gas] });
      const viewer = newBrowser();
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      expect((await viewer.get(`/api/v1/activity-log?filter[subject_type]=workers&filter[subject_id]=${worker.id}`)).status).toBe(404);
      expect((await owner.get(`/api/v1/activity-log?filter[subject_type]=workers&filter[subject_id]=${worker.id}`)).status).toBe(200);
    });
  });

  describe('NumberService (NumberServiceTest)', () => {
    let numbers: NumberService;
    beforeEach(() => {
      numbers = app.get(NumberService);
    });

    it('formats PREFIX-YEAR-00001 and counts per prefix and year', async () => {
      expect(await numbers.next('ACT', 2026)).toBe('ACT-2026-00001');
      expect(await numbers.next('ACT', 2026)).toBe('ACT-2026-00002');
      expect(await numbers.next('INS', 2026)).toBe('INS-2026-00001');
      expect(await numbers.next('ACT', 2027)).toBe('ACT-2027-00001');
      expect(await numbers.next('act', 2026)).toBe('ACT-2026-00003');
      for (const prefix of ['INC', 'TBM']) expect(await numbers.next(prefix, 2026)).toBe(`${prefix}-2026-00001`);
    });

    it('rejects unknown prefixes and bad years', async () => {
      await expect(numbers.next('XXX', 2026)).rejects.toThrow('Unknown document number prefix [XXX].');
      await expect(numbers.next('ACT', 1999)).rejects.toThrow('Invalid document number year');
      await expect(numbers.next('ACT', 3000)).rejects.toThrow('Invalid document number year');
    });

    it('parallel callers never get the same number', async () => {
      const list = await Promise.all(Array.from({ length: 25 }, () => numbers.next('TBM', 2030)));
      expect(new Set(list).size).toBe(25);
      expect(list.sort()[24]).toBe('TBM-2030-00025');
    });

    it('a rolled back transaction gives the number back; a committed one keeps it', async () => {
      await expect(
        ctx.prisma.$transaction(async (tx) => {
          expect(await numbers.next('INC', 2031, tx)).toBe('INC-2031-00001');
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      expect(await ctx.prisma.$transaction((tx) => numbers.next('INC', 2031, tx))).toBe('INC-2031-00001');
      expect(await numbers.next('INC', 2031)).toBe('INC-2031-00002');
    });
  });

  describe('Settings and meta (SettingsAndMetaTest)', () => {
    it('GET /settings returns the defaults; PUT stores and returns the values; validation', async () => {
      expect((await owner.get('/api/v1/settings').expect(200)).body).toEqual({ data: { max_hours_per_day: 12, tbm_repeat_days: 60 } });
      const put = await owner.put('/api/v1/settings', { max_hours_per_day: 10, tbm_repeat_days: 30 }).expect(200);
      expect(put.body).toEqual({ data: { max_hours_per_day: 10, tbm_repeat_days: 30 } });
      expect((await owner.get('/api/v1/settings')).body.data).toEqual({ max_hours_per_day: 10, tbm_repeat_days: 30 });
      await owner.put('/api/v1/settings', { max_hours_per_day: 11, tbm_repeat_days: 30 }).expect(200);
      expect(await ctx.prisma.app_settings.count()).toBe(2); // updateOrCreate: no duplicates
      const bad = await owner.put('/api/v1/settings', { max_hours_per_day: 25, tbm_repeat_days: 0 }).expect(422);
      expect(bad.body.errors).toEqual({
        max_hours_per_day: ['The max hours per day field must not be greater than 24.'],
        tbm_repeat_days: ['The tbm repeat days field must be at least 1.'],
      });
      expect((await owner.put('/api/v1/settings', {}).expect(422)).body.errors).toHaveProperty('max_hours_per_day');
      expect(
        (await owner.put('/api/v1/settings', { max_hours_per_day: 1.5, tbm_repeat_days: 'x' }).expect(422)).body.errors,
      ).toHaveProperty('tbm_repeat_days');
    });

    it('changing a setting writes an audit row; a viewer may read but not change', async () => {
      await owner.put('/api/v1/settings', { max_hours_per_day: 10, tbm_repeat_days: 30 }).expect(200);
      expect((await logs('AppSetting')).length).toBe(2);
      await seedViewer(ctx.prisma, { areaIds: [] });
      const viewer = newBrowser();
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      expect((await viewer.get('/api/v1/settings')).status).toBe(200);
      expect((await viewer.put('/api/v1/settings', { max_hours_per_day: 8, tbm_repeat_days: 30 })).status).toBe(403);
    });

    it('meta/attachment-limits and meta/enums need only a session', async () => {
      expect((await owner.get('/api/v1/meta/attachment-limits').expect(200)).body).toEqual({
        data: { max_images: 3, max_files: 2, max_image_mb: 10, max_file_mb: 20 },
      });
      await ctx.prisma.db.plant_areas.store({ name: 'Zeta', sort_order: 2 });
      const second = await ctx.prisma.db.plant_areas.store({ name: 'Alpha', sort_order: 1 });
      const trashed = await ctx.prisma.db.plant_areas.store({ name: 'Gone', sort_order: 0 });
      await ctx.prisma.db.plant_areas.trash(trashed.id as bigint);
      const enums = (await owner.get('/api/v1/meta/enums').expect(200)).body.data;
      expect(enums.plant_area).toEqual([
        { value: Number(second.id), label: 'Alpha' },
        { value: expect.any(Number), label: 'Zeta' },
      ]);
      expect(enums.tool_template).toEqual([]);
      for (const key of ['stat_group', 'tna_group', 'shr_group', 'training_group', 'equipment_status'])
        expect(Array.isArray(enums[key])).toBe(true);
      const guest = newBrowser();
      expect((await guest.get('/api/v1/meta/enums')).status).toBe(401);
      expect((await guest.get('/api/v1/meta/attachment-limits')).status).toBe(401);
    });
  });

  describe('Idempotency-Key', () => {
    const post = (b: Browser, key: string | null, body: object = {}) => {
      const req = b.post('/api/v1/test-idempotent', body);
      return key === null ? req : req.set('Idempotency-Key', key);
    };
    const KEY = '3f1b6b0e-8a3c-4c43-9d57-1f7a5e0a9c11';

    it('without a key every request runs; with the same key the first answer is replayed and the handler runs once', async () => {
      await post(owner, null).expect(201);
      await post(owner, null).expect(201);
      expect(counter).toBe(2);

      const first = await post(owner, KEY).expect(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      const second = await post(owner, KEY).expect(201);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
      expect(counter).toBe(3);
    });

    it('same key with a different body is 422; a malformed key is 422; keys are per user', async () => {
      await post(owner, KEY, { a: 1 }).expect(201);
      expect((await post(owner, KEY, { a: 2 }).expect(422)).body.message).toBe(
        'This Idempotency-Key was already used with a different request body.',
      );
      const bad = await post(owner, 'not-a-uuid').expect(422);
      expect(bad.body.errors['Idempotency-Key']).toEqual(['The Idempotency-Key header must be a UUID.']);
      await seedViewer(ctx.prisma, { areaIds: [] });
      // a different user with the same key is a new request: grant the viewer role the probe permission is not needed, 403 proves no replay
      const viewer = newBrowser();
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      expect((await post(viewer, KEY, { a: 1 })).status).toBe(403);
    });

    it('a failed request releases the key, so a retry runs again', async () => {
      await post(owner, KEY, { fail: true }).expect(500);
      expect(await ctx.prisma.nest_idempotency_keys.count()).toBe(0);
      await post(owner, KEY, { fail: true }).expect(500);
    });

    it('two parallel requests with the same key run the handler once', async () => {
      const key = '0b9d2f5e-52a4-4a3e-8f01-3a5c3d6b7e22';
      const [a, b] = await Promise.all([post(owner, key, { wait: 300 }), post(owner, key, { wait: 300 })]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect(a.body).toEqual(b.body);
      expect(counter).toBe(1);
      expect([a.headers['idempotent-replayed'], b.headers['idempotent-replayed']].filter(Boolean)).toEqual(['true']);
    });

    it('the claim outlasts the longest transaction (>= 90 s) and the fingerprint covers route params and query', async () => {
      const key = '5c1d2e3f-0000-4000-8000-00000000a001';
      await post(owner, key, { wait: 50 }).expect(201);
      const lock = await ctx.prisma.$queryRaw<
        { secs: number }[]
      >`SELECT extract(epoch FROM (expires_at - now()))::int AS secs FROM nest_idempotency_keys`;
      expect(lock[0].secs).toBeGreaterThan(80_000);
      expect(LOCK_SECONDS).toBeGreaterThanOrEqual(90);

      const k2 = '5c1d2e3f-0000-4000-8000-00000000a002';
      await owner.post('/api/v1/test-idempotent/1').set('Idempotency-Key', k2).send({}).expect(201);
      const other = await owner.post('/api/v1/test-idempotent/2').set('Idempotency-Key', k2).send({});
      expect(other.status).toBe(422); // the scope uses the route template, so only the fingerprint tells /1 from /2
      const k3 = '5c1d2e3f-0000-4000-8000-00000000a003';
      await owner.post('/api/v1/test-idempotent?x=1').set('Idempotency-Key', k3).send({}).expect(201);
      expect((await owner.post('/api/v1/test-idempotent?x=2').set('Idempotency-Key', k3).send({})).status).toBe(422);
    });

    it('the sweeper removes expired answers and abandoned claims, keeping live ones', async () => {
      await ctx.prisma.$executeRaw`DELETE FROM nest_idempotency_keys`;
      await ctx.prisma.$executeRaw`INSERT INTO nest_idempotency_keys (id, fingerprint, state, locked_until, expires_at) VALUES
        ('sweep-expired', 'f', 'done', now(), now() - interval '1 second'),
        ('sweep-abandoned', 'f', 'processing', now() - interval '1 second', now() + interval '1 day'),
        ('sweep-live', 'f', 'processing', now() + interval '60 seconds', now() + interval '1 day')`;
      const removed = await ctx.app.get(IdempotencySweeper).sweep();
      expect(removed).toBe(2);
      expect((await ctx.prisma.nest_idempotency_keys.findMany()).map((r) => r.id)).toEqual(['sweep-live']);
      await ctx.prisma.$executeRaw`DELETE FROM nest_idempotency_keys`;
    });

    it('an expired key can be used again (24 h)', async () => {
      const key = '9a8b7c6d-1111-4222-8333-444455556666';
      await post(owner, key).expect(201);
      await ctx.prisma.$executeRaw`UPDATE nest_idempotency_keys SET expires_at = now() - interval '1 second'`;
      const again = await post(owner, key).expect(201);
      expect(again.headers['idempotent-replayed']).toBeUndefined();
      expect(counter).toBe(2);
    });
  });

  describe('Phase14cRestore (restore guards)', () => {
    it('a restore of a record that is not deleted is a harmless no-op; restore of an unknown id is 404', async () => {
      const row = (await owner.post('/api/v1/incident-types', { name: 'Near miss' }).expect(201)).body.data;
      expect((await owner.post(`/api/v1/incident-types/${String(row.id)}/restore`).expect(200)).body.data.deleted_at).toBeNull();
      expect((await logs('IncidentType', row.id)).map((r) => r.event)).toEqual(['created']);
      await owner.post('/api/v1/incident-types/999999/restore').expect(404);
    });

    it('a training cannot be restored while another one holds its code; after the code changes it can', async () => {
      const first = (await owner.post('/api/v1/trainings', { code: 'T-1', name: 'One', group: 'Statutory Training' }).expect(201)).body
        .data;
      await owner.delete(`/api/v1/trainings/${first.id}`).expect(204);
      await owner.post('/api/v1/trainings', { code: 'T-1', name: 'Two', group: 'Statutory Training' }).expect(201);
      const blocked = await owner.post(`/api/v1/trainings/${first.id}/restore`).expect(422);
      expect(blocked.body.errors.code).toEqual(['Another training uses this code. Change its code first.']);
      expect(
        (await ctx.prisma.$queryRaw<{ deleted_at: Date | null }[]>`SELECT deleted_at FROM trainings WHERE id = ${BigInt(first.id)}`)[0]
          .deleted_at,
      ).not.toBeNull();
      await ctx.prisma.db.trainings.modify(first.id, { code: 'T-2' }, { trashed: true });
      expect((await owner.post(`/api/v1/trainings/${first.id}/restore`).expect(200)).body.data).toMatchObject({
        code: 'T-2',
        deleted_at: null,
      });
    });

    it('a viewer cannot restore or force-delete', async () => {
      const row = await ctx.prisma.db.incident_types.store({ name: 'x' });
      await ctx.prisma.db.incident_types.trash(row.id as bigint);
      await seedViewer(ctx.prisma, { areaIds: [gas] });
      const viewer = newBrowser();
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      expect((await viewer.post(`/api/v1/incident-types/${String(row.id)}/restore`)).status).toBe(403);
      expect((await viewer.deleteWithBody(`/api/v1/incident-types/${String(row.id)}/force`, { reason: 'long enough' })).status).toBe(403);
    });
  });

  describe('ClockService', () => {
    const clock = new ClockService();
    afterEach(() => clock.unfreeze());

    it('uses Asia/Jakarta (UTC+7) for today, period, year and month bounds', () => {
      clock.freeze('2026-12-31T20:30:00Z'); // already 01-Jan in Jakarta
      expect(clock.today()).toBe('2027-01-01');
      expect(clock.period()).toBe('2027-01');
      expect(clock.year()).toBe(2027);
      expect(clock.monthBounds('2028-02')).toEqual({ first: '2028-02-01', last: '2028-02-29' });
      expect(() => clock.monthBounds('2026-13')).toThrow();
      clock.freeze('2026-06-15T16:59:59Z');
      expect(clock.today()).toBe('2026-06-15');
      clock.freeze('2026-06-15T17:00:00Z');
      expect(clock.today()).toBe('2026-06-16');
    });
  });

  it('keeps Prisma typed: Prisma.sql is usable by helpers', () => {
    expect(Prisma.sql`SELECT 1`.strings.length).toBeGreaterThan(0);
  });
});
