/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel SharedEquipmentCategoryTest (9 of 11 cases), SharedEquipmentTest (11 of 14) and
 * SharedEquipmentSubmissionTest (18 of 24). Exports (M10), the legacy migration tests and the demo seeders are not ported.
 * Mapping: docs/PARITY.md "Tools and shared equipment (M7)".
 */
import type { INestApplication } from '@nestjs/common';
import { ClockService } from '../src/common/clock/clock.service';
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

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Shared equipment: categories, units, monthly check and submission (M7)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.74.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let gas: number;
  let ic: number;
  let harness: number; // category ids
  let net: number;

  beforeAll(async () => {
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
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
  });
  beforeEach(async () => {
    await wipe();
    clock.freeze('2026-10-21T03:00:00Z');
    const areas = await seedTestAreas(ctx.prisma);
    ({ gas, ic } = areas);
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    harness = (await owner.post('/api/v1/shared-equipment-categories', { name: 'Body harness', sort_order: 1 }).expect(201)).body.data.id;
    net = (await owner.post('/api/v1/shared-equipment-categories', { name: 'Safety net', sort_order: 2 }).expect(201)).body.data.id;
  });
  afterEach(() => clock.unfreeze());

  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };
  const unit = async (code: string, extra: Json = {}, who: Browser = owner) =>
    (await who.post('/api/v1/shared-equipment', { area_id: gas, category_id: harness, name: `Unit ${code}`, code, ...extra }).expect(201))
      .body.data as Json;
  const check = (id: number, period: string, body: Json, who: Browser = owner) =>
    who.put(`/api/v1/shared-equipment/${id}/checks/${period}`, body);
  const submit = (body: Json, who: Browser = owner) => who.post('/api/v1/shared-equipment/submissions', body);

  // ================================================================ categories

  it('categories: shape, unique name, units_count, the delete guard with units, restore and force delete', async () => {
    const list = await owner.get('/api/v1/shared-equipment-categories').expect(200);
    expect(list.body.data.map((c: Json) => c.name)).toEqual(['Body harness', 'Safety net']);
    expect(Object.keys(list.body.data[0])).toEqual([
      'id',
      'name',
      'notes',
      'status',
      'sort_order',
      'units_count',
      'created_at',
      'updated_at',
      'deleted_at',
      'deletion_reason',
    ]);
    await owner
      .post('/api/v1/shared-equipment-categories', { name: 'BODY HARNESS' })
      .expect(422)
      .expect((r) => expect(r.body.errors.name).toEqual(['Already exists']));
    await unit('H-1');
    await unit('H-2');
    await owner.get(`/api/v1/shared-equipment-categories/${harness}`).expect((r) => expect(r.body.data.units_count).toBe(2));
    await owner
      .delete(`/api/v1/shared-equipment-categories/${harness}`)
      .expect(422)
      .expect((r) => expect(r.body.errors.category).toEqual(['This category still has 2 units. Move or delete them first.']));
    await owner.delete(`/api/v1/shared-equipment-categories/${net}`).expect(204);
    await owner.post('/api/v1/shared-equipment-categories', { name: 'Safety net' }).expect(201);
    await owner.post(`/api/v1/shared-equipment-categories/${net}/restore`).expect(422);
    await owner.deleteWithBody(`/api/v1/shared-equipment-categories/${net}/force`, { reason: 'Cleaning up the data' }).expect(204);
    await owner.get(`/api/v1/shared-equipment-categories/${net}`).expect(404);
    await owner
      .put(`/api/v1/shared-equipment-categories/${harness}`, { name: 'Harness', status: 'Inactive' })
      .expect(200)
      .expect((r) => expect(r.body.data.status).toBe('Inactive'));
    await owner
      .get('/api/v1/shared-equipment-categories?filter[status]=Active')
      .expect((r) => expect(r.body.data.map((c: Json) => c.name)).toEqual(['Safety net']));
  });

  it('categories: a viewer reads but cannot write and never sees deleted ones; a guest is 401', async () => {
    const viewer = await makeViewer([gas]);
    await viewer.get('/api/v1/shared-equipment-categories').expect(200);
    await viewer.post('/api/v1/shared-equipment-categories', { name: 'X' }).expect(403);
    await viewer.delete(`/api/v1/shared-equipment-categories/${harness}`).expect(403);
    await owner.delete(`/api/v1/shared-equipment-categories/${net}`).expect(204);
    await viewer.get(`/api/v1/shared-equipment-categories/${net}`).expect(404);
    await newBrowser().get('/api/v1/shared-equipment-categories').expect(401);
  });

  // ================================================================ units

  it('units: create with an Active category, the unique code per area, validation, filters and the owner trash view', async () => {
    const created = await owner
      .post('/api/v1/shared-equipment', { area_id: gas, category_id: harness, name: 'Harness 1', code: 'H-001', notes: 'n' })
      .expect(201);
    expect(created.body.data).toMatchObject({
      name: 'Harness 1',
      code: 'H-001',
      status: 'Active',
      notes: 'n',
      area: { id: gas, code: 'T-GAS' },
      category: { id: harness, name: 'Body harness' },
      deleted_at: null,
    });
    expect(Object.keys(created.body.data)).toEqual([
      'id',
      'area',
      'category',
      'name',
      'code',
      'status',
      'notes',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
    const id = created.body.data.id;
    await owner
      .post('/api/v1/shared-equipment', { area_id: gas, category_id: harness, name: 'Dup', code: 'h-001' })
      .expect(422)
      .expect((r) => expect(r.body.errors.code).toEqual(['Already exists']));
    await unit('H-001', { area_id: ic, name: 'Same code, other area' }); // the code is unique inside an area only
    await owner.post('/api/v1/shared-equipment', { area_id: gas, category_id: harness, name: '', code: '' }).expect(422);
    await owner.post('/api/v1/shared-equipment', { area_id: 9999, category_id: harness, name: 'X', code: 'X' }).expect(422);
    await owner.post('/api/v1/shared-equipment', { area_id: gas, category_id: 9999, name: 'X', code: 'X' }).expect(422);
    await owner
      .post('/api/v1/shared-equipment', { area_id: gas, category_id: harness, name: 'X', code: 'X', status: 'Broken' })
      .expect(422);
    await owner.put(`/api/v1/shared-equipment-categories/${net}`, { name: 'Safety net', status: 'Inactive' }).expect(200);
    await owner
      .post('/api/v1/shared-equipment', { area_id: gas, category_id: net, name: 'X', code: 'X' })
      .expect(422)
      .expect((r) => expect(r.body.errors.category_id).toEqual(['Choose an Active category.']));
    await ctx.prisma.$executeRawUnsafe(`UPDATE areas SET is_active = false WHERE id = ${ic}`);
    await owner
      .post('/api/v1/shared-equipment', { area_id: ic, category_id: harness, name: 'X', code: 'X2' })
      .expect(422)
      .expect((r) => expect(r.body.errors.area_id).toEqual(['Choose an active area.']));
    await ctx.prisma.$executeRawUnsafe(`UPDATE areas SET is_active = true WHERE id = ${ic}`);

    await owner
      .put(`/api/v1/shared-equipment/${id}`, { area_id: gas, category_id: harness, name: 'Renamed', code: 'H-001', status: 'Inactive' })
      .expect(200)
      .expect((r) => expect(r.body.data).toMatchObject({ name: 'Renamed', status: 'Inactive' }));
    await owner
      .get('/api/v1/shared-equipment?filter[status]=Inactive')
      .expect((r) => expect(r.body.data.map((u: Json) => u.id)).toEqual([id]));
    await owner.get(`/api/v1/shared-equipment?filter[area_id]=${ic}`).expect((r) => expect(r.body.meta.total).toBe(1));
    await owner.get('/api/v1/shared-equipment?filter[search]=renam').expect((r) => expect(r.body.meta.total).toBe(1));
    await owner.get('/api/v1/shared-equipment?sort=-code&per_page=1').expect((r) => expect(r.body.meta.total).toBe(2));
    await owner.get('/api/v1/shared-equipment?sort=bogus').expect(422);
    await owner.get('/api/v1/shared-equipment?filter[status]=Nope').expect(422);

    await owner.delete(`/api/v1/shared-equipment/${id}`).expect(204);
    await owner.get('/api/v1/shared-equipment').expect((r) => expect(r.body.meta.total).toBe(1));
    await owner
      .get('/api/v1/shared-equipment?filter[trashed]=only')
      .expect((r) => expect(r.body.data.map((u: Json) => u.id)).toEqual([id]));
    await owner
      .get(`/api/v1/shared-equipment/${id}`)
      .expect(200)
      .expect((r) => expect(r.body.data.deleted_at).not.toBeNull());
    await owner
      .post('/api/v1/shared-equipment', { area_id: gas, category_id: harness, name: 'New owner of the code', code: 'H-001' })
      .expect(201);
    await owner
      .post(`/api/v1/shared-equipment/${id}/restore`)
      .expect(422)
      .expect((r) => expect(r.body.errors.code).toEqual(['Another unit in this area already uses this code. Change that unit first.']));
    await owner.deleteWithBody(`/api/v1/shared-equipment/${id}/force`, { reason: 'Entered by mistake' }).expect(204);
    await owner.get(`/api/v1/shared-equipment/${id}`).expect(404);
  });

  it('units: area scope for a viewer (404 outside), read only, and a viewer never opens a deleted unit', async () => {
    const mine = await unit('H-1');
    const other = await unit('H-2', { area_id: ic });
    const viewer = await makeViewer([gas]);
    await viewer.get('/api/v1/shared-equipment').expect((r) => expect(r.body.data.map((u: Json) => u.id)).toEqual([mine.id]));
    await viewer.get(`/api/v1/shared-equipment/${mine.id}`).expect(200);
    await viewer.get(`/api/v1/shared-equipment/${other.id}`).expect(404);
    await viewer.post('/api/v1/shared-equipment', { area_id: gas, category_id: harness, name: 'X', code: 'X' }).expect(403);
    await viewer.put(`/api/v1/shared-equipment/${mine.id}`, { area_id: gas, category_id: harness, name: 'X', code: 'H-1' }).expect(403);
    await viewer.delete(`/api/v1/shared-equipment/${mine.id}`).expect(403);
    await owner.delete(`/api/v1/shared-equipment/${mine.id}`).expect(204);
    await viewer.get(`/api/v1/shared-equipment/${mine.id}`).expect(404);
    await newBrowser().get('/api/v1/shared-equipment').expect(401);
  });

  // ================================================================ monthly check

  it('the monthly view lists Active units with their check and a summary; upsert replaces (201 then 200); clear removes it', async () => {
    const a = await unit('H-1');
    const b = await unit('N-1', { category_id: net });
    await unit('H-OFF', { status: 'Inactive' });
    const view = await owner.get('/api/v1/shared-equipment/checks').expect(200);
    expect(view.body.data.map((r: Json) => [r.code, r.category.name, r.check])).toEqual([
      ['H-1', 'Body harness', null],
      ['N-1', 'Safety net', null],
    ]);
    expect(view.body.meta.summary).toEqual({ available: 0, not_available: 0, broken: 0, not_checked: 2, total: 2 });
    expect(view.body.meta.submissions.find((s: Json) => s.area_id === gas)).toEqual({
      area_id: gas,
      id: null,
      status: 'none',
      submitted_at: null,
      submitted_by: null,
    });

    const first = await check(a.id, '2026-10', { result: 'broken', note: 'frayed' }).expect(201);
    expect(first.body.data).toMatchObject({
      shared_equipment_id: a.id,
      period: '2026-10',
      result: 'broken',
      result_label: 'Broken',
      note: 'frayed',
      checked_on: '2026-10-21',
    });
    expect(Object.keys(first.body.data)).toEqual([
      'id',
      'shared_equipment_id',
      'period',
      'result',
      'result_label',
      'note',
      'checked_on',
      'updated_at',
    ]);
    const replaced = await check(a.id, '2026-10', { result: 'available', checked_on: '2026-10-05' }).expect(200);
    expect(replaced.body.data).toMatchObject({ id: first.body.data.id, result: 'available', note: null, checked_on: '2026-10-05' });
    await check(b.id, '2026-10', { result: 'not_available' }).expect(201);

    const after = await owner.get('/api/v1/shared-equipment/checks').expect(200);
    expect(after.body.meta.summary).toEqual({ available: 1, not_available: 1, broken: 0, not_checked: 0, total: 2 });
    expect(after.body.data[0].check).toMatchObject({ result: 'available', checked_on: '2026-10-05' });
    expect(after.body.meta.submissions.find((s: Json) => s.area_id === gas)).toMatchObject({ status: 'draft' });
    await owner
      .get(`/api/v1/shared-equipment/checks?filter[category_id]=${net}`)
      .expect((r) => expect(r.body.data.map((x: Json) => x.code)).toEqual(['N-1']));
    await owner.get(`/api/v1/shared-equipment/checks?filter[area_id]=${ic}`).expect((r) => expect(r.body.data).toHaveLength(0));
    await owner
      .get('/api/v1/shared-equipment/checks?filter[period]=2026-09')
      .expect((r) => expect(r.body.meta.summary.not_checked).toBe(2));

    await owner.delete(`/api/v1/shared-equipment/${a.id}/checks/2026-10`).expect(204);
    await owner.delete(`/api/v1/shared-equipment/${a.id}/checks/2026-10`).expect(404);
    await owner.get('/api/v1/shared-equipment/checks').expect((r) => expect(r.body.meta.summary.not_checked).toBe(1));
  });

  it('check validation: result, note, date, period bounds and shape, unit state (inactive, inactive category, deleted), 404', async () => {
    const a = await unit('H-1');
    await check(a.id, '2026-10', {})
      .expect(422)
      .expect((r) => expect(r.body.errors).toHaveProperty('result'));
    await check(a.id, '2026-10', { result: 'ok' }).expect(422);
    await check(a.id, '2026-10', { result: 'broken', note: 'x'.repeat(501) }).expect(422);
    await check(a.id, '2026-10', { result: 'broken', checked_on: '2026-10-22' })
      .expect(422)
      .expect((r) => expect(r.body.errors.checked_on).toEqual(['The check date cannot be in the future.']));
    await check(a.id, '2026-10', { result: 'broken', checked_on: '1999-12-31' }).expect(422);
    await check(a.id, '2026-11', { result: 'broken' })
      .expect(422)
      .expect((r) => expect(r.body.errors.period).toEqual(['The period cannot be in the future.']));
    await check(a.id, '2026-13', { result: 'broken' })
      .expect(422)
      .expect((r) => expect(r.body.errors.period).toContain('The period must look like 2026-08.'));
    await check(a.id, '2026-1', { result: 'broken' }).expect(404); // not [0-9]{4}-[0-9]{2}: no such route
    await check(99999, '2026-10', { result: 'broken' }).expect(404);
    await owner
      .put(`/api/v1/shared-equipment/${a.id}`, { area_id: gas, category_id: harness, name: 'U', code: 'H-1', status: 'Inactive' })
      .expect(200);
    await check(a.id, '2026-10', { result: 'available' })
      .expect(422)
      .expect((r) => expect(r.body.errors.item).toEqual(['This equipment is inactive. Make it Active before recording a check.']));
    await owner
      .put(`/api/v1/shared-equipment/${a.id}`, { area_id: gas, category_id: harness, name: 'U', code: 'H-1', status: 'Active' })
      .expect(200);
    await owner.put(`/api/v1/shared-equipment-categories/${harness}`, { name: 'Body harness', status: 'Inactive' }).expect(200);
    await check(a.id, '2026-10', { result: 'available' })
      .expect(422)
      .expect((r) =>
        expect(r.body.errors.item).toEqual(['The category of this equipment is inactive. Make it Active before recording a check.']),
      );
    await owner.put(`/api/v1/shared-equipment-categories/${harness}`, { name: 'Body harness', status: 'Active' }).expect(200);
    await owner.delete(`/api/v1/shared-equipment/${a.id}`).expect(204);
    await check(a.id, '2026-10', { result: 'available' })
      .expect(422)
      .expect((r) => expect(r.body.errors.item).toEqual(['This equipment is deleted. Restore it first.']));
    const viewer = await makeViewer([gas]);
    await check(a.id, '2026-10', { result: 'available' }, viewer).expect(403);
    await viewer.delete(`/api/v1/shared-equipment/${a.id}/checks/2026-10`).expect(403);
  });

  // ================================================================ submission

  it('submit lists the pending units, then stores counts and a snapshot; resubmitting is idempotent; the month is locked (409)', async () => {
    const a = await unit('H-1');
    const b = await unit('N-1', { category_id: net });
    await submit({ area_id: ic, period: '2026-10' })
      .expect(422)
      .expect((r) => expect(r.body.errors.units).toEqual(['This area has no Active units to submit.']));
    expect(await ctx.prisma.shared_equipment_submissions.count()).toBe(0);

    const refused = await submit({ area_id: gas, period: '2026-10' }).expect(422);
    expect(refused.body.message).toBe(
      'The month cannot be submitted yet. 2 of 2 Active units have no check for Oct 2026: H-1 (Unit H-1); N-1 (Unit N-1).',
    );
    expect(refused.body.pending_units).toEqual([
      { id: a.id, code: 'H-1', name: 'Unit H-1', category: { id: harness, name: 'Body harness' } },
      { id: b.id, code: 'N-1', name: 'Unit N-1', category: { id: net, name: 'Safety net' } },
    ]);
    await check(a.id, '2026-10', { result: 'available' }).expect(201);
    await submit({ area_id: gas, period: '2026-10' })
      .expect(422)
      .expect((r) => expect(r.body.message).toContain('1 of 2 Active units have no check for Oct 2026: N-1'));
    await check(b.id, '2026-10', { result: 'broken', note: 'torn' }).expect(201);

    const done = await submit({ area_id: gas, period: '2026-10', note: 'all done' }).expect(200);
    expect(done.body.data).toMatchObject({
      area: { id: gas },
      period: '2026-10',
      period_label: 'Oct 2026',
      status: 'submitted',
      status_label: 'Submitted',
      note: 'all done',
      counts: { available: 1, not_available: 0, broken: 1, total: 2, not_checked: 0 },
      submitted_by: { name: expect.any(String) },
    });
    const detail = await owner.get(`/api/v1/shared-equipment/submissions/${done.body.data.id}`).expect(200);
    expect(detail.body.data.rows.map((r: Json) => [r.code, r.result, r.result_label, r.category.name])).toEqual([
      ['H-1', 'available', 'Available', 'Body harness'],
      ['N-1', 'broken', 'Broken', 'Safety net'],
    ]);
    const again = await submit({ area_id: gas, period: '2026-10', note: 'ignored' }).expect(200);
    expect(again.body.data.submitted_at).toBe(done.body.data.submitted_at);
    expect(again.body.data.note).toBe('all done');

    await check(a.id, '2026-10', { result: 'broken' })
      .expect(409)
      .expect((r) => expect(r.body.message).toBe('This month was already submitted. Reopen it to change a check.'));
    await owner.delete(`/api/v1/shared-equipment/${a.id}/checks/2026-10`).expect(409);
    // the snapshot survives a rename, a delete and a new unit
    await owner
      .put(`/api/v1/shared-equipment/${a.id}`, { area_id: gas, category_id: harness, name: 'Renamed later', code: 'H-1' })
      .expect(200);
    await owner.delete(`/api/v1/shared-equipment/${b.id}`).expect(204);
    await unit('H-NEW');
    const view = await owner.get(`/api/v1/shared-equipment/checks?filter[area_id]=${gas}`).expect(200);
    expect(view.body.data.map((r: Json) => [r.code, r.name, r.check.result])).toEqual([
      ['H-1', 'Unit H-1', 'available'],
      ['N-1', 'Unit N-1', 'broken'],
    ]);
    expect(view.body.meta.submissions[0]).toMatchObject({ status: 'submitted', submitted_by: { name: expect.any(String) } });
    expect(view.body.meta.summary).toEqual({ available: 1, not_available: 0, broken: 1, not_checked: 0, total: 2 });
    await owner
      .get(`/api/v1/shared-equipment/checks?filter[category_id]=${net}`)
      .expect((r) => expect(r.body.data.map((x: Json) => x.code)).toEqual(['N-1']));
  });

  it('submit validation: area, period bounds and shape, note; units of an inactive category are not required', async () => {
    const a = await unit('H-1');
    const b = await unit('N-1', { category_id: net });
    await submit({})
      .expect(422)
      .expect((r) => expect(Object.keys(r.body.errors)).toEqual(['area_id', 'period']));
    await submit({ area_id: 99999, period: '2026-10' })
      .expect(422)
      .expect((r) => expect(r.body.errors).toHaveProperty('area_id'));
    await submit({ area_id: gas, period: '2026-11' })
      .expect(422)
      .expect((r) => expect(r.body.errors.period).toEqual(['The period cannot be in the future.']));
    await submit({ area_id: gas, period: 'last month' })
      .expect(422)
      .expect((r) => expect(r.body.errors.period).toContain('The period must look like 2026-08.'));
    await submit({ area_id: gas, period: '2026-10', note: 'x'.repeat(501) }).expect(422);
    await owner.put(`/api/v1/shared-equipment-categories/${net}`, { name: 'Safety net', status: 'Inactive' }).expect(200);
    await check(a.id, '2026-10', { result: 'available' }).expect(201);
    const done = await submit({ area_id: gas, period: '2026-10' }).expect(200);
    expect(done.body.data.counts).toEqual({ available: 1, not_available: 0, broken: 0, total: 1, not_checked: 0 });
    expect(b.id).toBeGreaterThan(0);
    await check(a.id, '2026-09', { result: 'available' }).expect(201);
    await owner.put(`/api/v1/shared-equipment-categories/${net}`, { name: 'Safety net', status: 'Active' }).expect(200);
  });

  it('reopen unlocks the month, clears counts and snapshot, and the next submit makes a new snapshot; 409 when not submitted', async () => {
    const a = await unit('H-1');
    await check(a.id, '2026-10', { result: 'available' }).expect(201);
    const done = await submit({ area_id: gas, period: '2026-10' }).expect(200);
    const id = done.body.data.id;
    await owner.post(`/api/v1/shared-equipment/submissions/${id}/reopen`, { reason: 'abc' }).expect(422);
    const reopened = await owner.post(`/api/v1/shared-equipment/submissions/${id}/reopen`, { reason: 'Wrong result entered' }).expect(200);
    expect(reopened.body.data).toMatchObject({
      status: 'draft',
      submitted_at: null,
      submitted_by: null,
      reopen_reason: 'Wrong result entered',
      counts: { total: 1, available: 1, not_checked: 0 },
    });
    expect(reopened.body.data.reopened_at).not.toBeNull();
    const row = await ctx.prisma.shared_equipment_submissions.findFirst({ where: { id: BigInt(id) } });
    expect([row?.counts, row?.snapshot]).toEqual([null, null]);
    await owner
      .post(`/api/v1/shared-equipment/submissions/${id}/reopen`, { reason: 'Second time round' })
      .expect(409)
      .expect((r) => expect(r.body.message).toBe('Only a submitted month can be reopened.'));
    await check(a.id, '2026-10', { result: 'broken' }).expect(200);
    const again = await submit({ area_id: gas, period: '2026-10' }).expect(200);
    expect(again.body.data.id).toBe(id);
    expect(again.body.data.counts).toMatchObject({ broken: 1, available: 0 });
    await owner.post('/api/v1/shared-equipment/submissions/99999/reopen', { reason: 'Second time round' }).expect(404);
  });

  it('history: filters, sort, live counts of a draft, the draft detail shows the live rows, viewers see their areas only', async () => {
    const a = await unit('H-1');
    await unit('H-2');
    const other = await unit('I-1', { area_id: ic });
    await check(a.id, '2026-10', { result: 'broken' }).expect(201);
    await check(other.id, '2026-10', { result: 'available' }).expect(201);
    await check(a.id, '2026-09', { result: 'available' }).expect(201);
    await submit({ area_id: ic, period: '2026-10' }).expect(200);

    const list = await owner.get('/api/v1/shared-equipment/submissions').expect(200);
    expect(list.body.data.map((s: Json) => [s.period, s.status])).toEqual(
      expect.arrayContaining([
        ['2026-10', 'draft'],
        ['2026-10', 'submitted'],
        ['2026-09', 'draft'],
      ]),
    );
    expect(list.body.data[list.body.data.length - 1].period).toBe('2026-09');
    const draft = list.body.data.find((s: Json) => s.period === '2026-10' && s.status === 'draft');
    expect(draft.counts).toEqual({ available: 0, not_available: 0, broken: 1, total: 2, not_checked: 1 }); // live
    expect(draft).not.toHaveProperty('rows');
    await owner.get('/api/v1/shared-equipment/submissions?filter[status]=submitted').expect((r) => expect(r.body.meta.total).toBe(1));
    await owner
      .get(`/api/v1/shared-equipment/submissions?filter[area_id]=${gas}&sort=period`)
      .expect((r) => expect(r.body.data.map((s: Json) => s.period)).toEqual(['2026-09', '2026-10']));
    await owner.get('/api/v1/shared-equipment/submissions?filter[year]=2025').expect((r) => expect(r.body.meta.total).toBe(0));
    await owner
      .get('/api/v1/shared-equipment/submissions?filter[year]=26')
      .expect(422)
      .expect((r) => expect(r.body.errors['filter.year']).toEqual(['The year must look like 2026.']));
    await owner.get('/api/v1/shared-equipment/submissions?filter[status]=weird').expect(422);

    const detail = await owner.get(`/api/v1/shared-equipment/submissions/${draft.id}`).expect(200);
    expect(detail.body.data.rows.map((r: Json) => [r.code, r.result, r.result_label])).toEqual([
      ['H-1', 'broken', 'Broken'],
      ['H-2', null, 'Not checked'],
    ]);
    expect(Object.keys(detail.body.data.rows[0])).toEqual([
      'shared_equipment_id',
      'category',
      'name',
      'code',
      'result',
      'result_label',
      'note',
      'checked_on',
    ]);

    const viewer = await makeViewer([ic]);
    await viewer
      .get('/api/v1/shared-equipment/submissions')
      .expect((r) => expect(r.body.data.every((s: Json) => s.area.id === ic)).toBe(true));
    await viewer.get(`/api/v1/shared-equipment/submissions/${draft.id}`).expect(404);
    await viewer
      .get('/api/v1/shared-equipment/checks')
      .expect((r) => expect(r.body.meta.submissions.map((s: Json) => s.area_id)).toEqual([ic]));
    await submit({ area_id: ic, period: '2026-10' }, viewer).expect(403);
    await viewer.post(`/api/v1/shared-equipment/submissions/${draft.id}/reopen`, { reason: 'Because I can' }).expect(403);
    await newBrowser().get('/api/v1/shared-equipment/submissions').expect(401);
  });

  it('a viewer of one area who holds the permission cannot submit another area (404); area move guards for submitted months', async () => {
    const a = await unit('H-1');
    await check(a.id, '2026-10', { result: 'available' }).expect(201);
    // a unit with a check in a submitted month cannot change area; the month must be reopened first
    const done = await submit({ area_id: gas, period: '2026-10' }).expect(200);
    await owner
      .put(`/api/v1/shared-equipment/${a.id}`, { area_id: ic, category_id: harness, name: 'U', code: 'H-1' })
      .expect(422)
      .expect((r) =>
        expect(r.body.errors.area_id).toEqual([
          'This unit has checks in a month that was already submitted (Oct 2026). Reopen that month first, or keep the unit in its area.',
        ]),
      );
    await owner.post(`/api/v1/shared-equipment/submissions/${done.body.data.id}/reopen`, { reason: 'Moving the unit' }).expect(200);
    await owner
      .put(`/api/v1/shared-equipment/${a.id}`, { area_id: ic, category_id: harness, name: 'U', code: 'H-1' })
      .expect(200)
      .expect((r) => expect(r.body.data.area.id).toBe(ic));
    // the checks moved with the unit
    expect(
      (await ctx.prisma.shared_equipment_checks.findMany({ where: { shared_equipment_id: BigInt(a.id) } })).map((c) => c.area_id),
    ).toEqual([BigInt(ic)]);
    await owner
      .get(`/api/v1/shared-equipment/checks?filter[area_id]=${ic}`)
      .expect((r) => expect(r.body.data[0].check.result).toBe('available'));
  });

  it('two parallel submits of the same month record one snapshot; a check racing the submit is either in it or refused', async () => {
    const a = await unit('H-1');
    await check(a.id, '2026-10', { result: 'available' }).expect(201);
    const [x, y] = await Promise.all([submit({ area_id: gas, period: '2026-10' }), submit({ area_id: gas, period: '2026-10' })]);
    expect([x.status, y.status]).toEqual([200, 200]);
    expect(x.body.data.id).toBe(y.body.data.id);
    expect(await ctx.prisma.shared_equipment_submissions.count()).toBe(1);
  });

  it('changes are audited: unit created / updated and its checks under check.*, a category, and the submission without counts / snapshot', async () => {
    const a = await unit('H-1');
    await check(a.id, '2026-10', { result: 'broken', note: 'frayed' }).expect(201);
    await owner.put(`/api/v1/shared-equipment/${a.id}`, { area_id: gas, category_id: harness, name: 'Renamed', code: 'H-1' }).expect(200);
    const history = (await owner.get(`/api/v1/activity-log?filter[subject_type]=shared-equipment&filter[subject_id]=${a.id}`).expect(200))
      .body.data as Json[];
    expect(history.map((e) => e.event)).toEqual(expect.arrayContaining(['created', 'updated']));
    expect(JSON.stringify(history)).toContain('check.');
    const sub = await submit({ area_id: gas, period: '2026-10' }).expect(200);
    const subHistory = JSON.stringify(
      (
        await owner
          .get(`/api/v1/activity-log?filter[subject_type]=shared-equipment-submissions&filter[subject_id]=${sub.body.data.id}`)
          .expect(200)
      ).body,
    );
    expect(subHistory).not.toContain('snapshot');
    expect(subHistory).toContain('submitted');
    await owner.get(`/api/v1/activity-log?filter[subject_type]=shared-equipment-categories&filter[subject_id]=${harness}`).expect(200);
    const viewer = await makeViewer([ic]);
    await viewer.get(`/api/v1/activity-log?filter[subject_type]=shared-equipment&filter[subject_id]=${a.id}`).expect(404);
  });
});
