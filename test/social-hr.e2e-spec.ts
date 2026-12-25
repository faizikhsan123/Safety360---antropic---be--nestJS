/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel SocialHrTest (Phase 16). The demo seeder is not ported: the August 2026 Gas reference (manpower 7 of 9,
 * plan 1 / 8 / 0, 78 %) is rebuilt here. The Excel / PDF export cases are M10.
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { seedPeopleWorld, type PeopleWorld } from './helpers/people';

const S = '/api/v1/social-hr';
const E = '/api/v1/sap-entries';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Social & HR and SAP entries (M8)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.84.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PeopleWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-shr-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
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
    w = await seedPeopleWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    // Gas: 1 Management Level (Ring 1, male) + 6 Skilled Labor (1 Ring 1, 5 Ring 3; two women); I&C: 1 + 4
    for (const [i, id] of w.gasWorkers.entries()) {
      if (i >= 2) await ctx.prisma.db.workers.modify(BigInt(id), { domicile_ring: 'Ring 3' });
      if (i === 1 || i === 2) await ctx.prisma.db.workers.modify(BigInt(id), { gender: 'F' });
    }
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    await owner
      .put(`${S}/manpower-plan`, { contract_id: w.contract.gas, period: '2026-08', management_level: 1, skilled_labor: 8, helper: 0 })
      .expect(200);
  });
  afterEach(() => clock.unfreeze());

  const page = async (contract: number, period: string, who: Browser = owner) =>
    (await who.get(`${S}?contract_id=${contract}&period=${period}`).expect(200)).body.data as Json;
  const sapBody = (changes: Json = {}): Json => ({
    contract_id: w.contract.gas,
    period: '2026-10',
    worker_id: w.gasWorkers[0],
    sap_position: 'Team Leader',
    frm_verification: 4,
    hse_meetings: 4,
    hse_inspections: 4,
    ...changes,
  });
  const makeViewer = async (areaIds: number[], email = 'viewer@example.test') => {
    await seedViewer(ctx.prisma, { areaIds, email });
    const viewer = newBrowser();
    await viewer.login(email, VIEWER_PASSWORD);
    return viewer;
  };

  it('reproduces the August 2026 Gas local hiring reference (7 of 9, 78 %)', async () => {
    const data = await page(w.contract.gas, '2026-08');
    expect(data.contract).toMatchObject({
      number: 'C-GAS',
      manpower_plan_total: 9,
      area: { id: w.gas, code: expect.any(String), name: expect.any(String) },
    });
    expect(data.plan).toMatchObject({ skilled_labor: 8, total: 9, matches_contract_total: true, warning: null });
    const [management, skilled, helper] = data.local_hiring.groups as Json[];
    expect([
      management.group,
      management.plan,
      management.ring_1,
      management.total,
      management.female,
      management.male,
      management.progress_pct,
    ]).toEqual(['Management Level', 1, 1, 1, 0, 1, 100]);
    expect([skilled.total, skilled.ring_1, skilled.ring_3, skilled.progress_pct]).toEqual([6, 1, 5, 75]);
    expect([helper.total, helper.plan, helper.ring_1, helper.progress_pct]).toEqual([0, 0, 0, null]);
    const t = data.local_hiring.total;
    expect([t.plan, t.ring_1, t.ring_2, t.ring_3, t.ring_4, t.expat, t.total, t.female, t.male, t.progress_pct]).toEqual([
      9, 2, 0, 5, 0, 0, 7, 2, 5, 78,
    ]);
    expect(data.local_hiring.percent_row).toEqual({
      plan: 78,
      ring_1: 29,
      ring_2: 0,
      ring_3: 71,
      ring_4: 0,
      expat: 0,
      total: 100,
      female: 29,
      male: 71,
    });
  });

  it('counts the same people as Monthly Statistics and honours the month boundaries', async () => {
    expect((await page(w.contract.gas, '2026-06')).local_hiring.total.total).toBe(8); // 7 + the one who left on 30 Jun
    const base = (await page(w.contract.gas, '2026-08')).local_hiring.total.total;
    expect(base).toBe(7);
    for (const period of ['2026-06', '2026-08']) {
      const stats = (await owner.get(`/api/v1/safety-statistics?filter[period]=${period}&filter[area_id]=${w.gas}`).expect(200)).body.data
        .selected.manpower;
      expect(stats).toBe((await page(w.contract.gas, period)).local_hiring.total.total);
    }
    const worker = (uid: string, area: number, extra: Json) =>
      ctx.prisma.db.workers.store({
        uid,
        name: `Worker ${uid}`,
        short_name: 'W',
        gender: 'M',
        domicile_ring: 'Ring 2',
        address: 'Gresik',
        area_id: BigInt(area),
        position_id: BigInt(w.position.tech),
        join_date: new Date('2024-01-01T00:00:00Z'),
        status: 'Active',
        ...extra,
      });
    const day = (v: string) => new Date(`${v}T00:00:00Z`);
    await worker('T-INACTIVE', w.gas, { status: 'Inactive', end_date: day('2026-08-15') });
    await worker('T-LEFT-JUL31', w.gas, { status: 'Resigned', end_date: day('2026-07-31') });
    await worker('T-LEFT-AUG01', w.gas, { status: 'Resigned', end_date: day('2026-08-01'), domicile_ring: 'Expat', gender: 'F' });
    await worker('T-JOIN-AUG31', w.gas, { join_date: day('2026-08-31') });
    await worker('T-JOIN-SEP01', w.gas, { join_date: day('2026-09-01') });
    await worker('T-OTHER-AREA', w.ic, {});
    const after = (await page(w.contract.gas, '2026-08')).local_hiring;
    expect(after.total.total).toBe(base + 2); // left on 1 Aug and joined on 31 Aug count
    expect(after.total.expat).toBe(1);
    const ic = await page(w.contract.ic, '2026-08');
    expect(ic.local_hiring.total.total).toBe(6); // 5 + the other-area worker
  });

  it('has no plan for a month without a per-level row and does not fall back to the contract total', async () => {
    const data = await page(w.contract.gas, '2026-10');
    expect(data.plan).toBeNull();
    expect(data.contract.manpower_plan_total).toBe(9);
    expect(data.local_hiring.total.plan).toBe(0);
    expect(data.local_hiring.total.progress_pct).toBeNull();
    expect(data.local_hiring.percent_row.plan).toBeNull();
  });

  it('saves a plan with a warning on a mismatch, updates the same row, and deletes it', async () => {
    const body = { contract_id: w.contract.gas, period: '2026-10', management_level: 2, skilled_labor: 8, helper: 1 };
    const created = (await owner.put(`${S}/manpower-plan`, body).expect(200)).body.data;
    expect(created).toMatchObject({ total: 11, matches_contract_total: false, contract_total: 9 });
    expect(created.warning).toBe('The levels add up to 11, but the contract manpower plan is 9 (Monthly Statistics keeps using 9).');
    const again = (await owner.put(`${S}/manpower-plan`, { ...body, management_level: 1, helper: 0 }).expect(200)).body.data;
    expect(again.id).toBe(created.id);
    expect(again).toMatchObject({ matches_contract_total: true, warning: null });
    expect(
      await ctx.prisma.manpower_plans.count({ where: { contract_id: BigInt(w.contract.gas), period: '2026-10', deleted_at: null } }),
    ).toBe(1);
    const row = await ctx.prisma.manpower_plans.findFirstOrThrow({ where: { id: BigInt(created.id) } });
    expect(Number(row.area_id)).toBe(w.gas);
    const stats = (await owner.get(`/api/v1/safety-statistics?filter[period]=2026-08&filter[area_id]=${w.gas}`).expect(200)).body.data
      .selected;
    expect(stats).toMatchObject({ plan: 9, utilization_pct: 77.8 });

    await owner.delete(`${S}/manpower-plan/${created.id}`).expect(204);
    expect((await page(w.contract.gas, '2026-10')).plan).toBeNull();
    expect(await ctx.prisma.db.manpower_plans.count({ where: { id: BigInt(created.id) } })).toBe(0); // soft deleted: hidden from the extended reads
    await owner.delete(`${S}/manpower-plan/${created.id}`).expect(404);
  });

  it('validates the plan, the period inside the contract, and the filters', async () => {
    const body = { contract_id: w.contract.gas, period: '2026-10', management_level: 1, skilled_labor: 8, helper: 0 };
    const errors = async (changes: Json) =>
      (await owner.put(`${S}/manpower-plan`, { ...body, ...changes }).expect(422)).body.errors as Json;
    expect((await errors({ period: '2025-12' })).period[0]).toMatch(
      /^The period is outside the contract dates \(01-Jan-2026 to 31-Dec-2026\)\.$/,
    );
    expect(await errors({ period: '2027-01' })).toHaveProperty('period');
    await owner.put(`${S}/manpower-plan`, { ...body, period: '2026-12' }).expect(200); // the last month of the contract
    expect(await errors({ period: '2026-13' })).toHaveProperty('period');
    expect(await errors({ helper: 10000 })).toHaveProperty('helper');
    expect(await errors({ skilled_labor: -1 })).toHaveProperty('skilled_labor');
    const missing = (await owner.put(`${S}/manpower-plan`, { period: '2026-10' }).expect(422)).body.errors as Json;
    expect(Object.keys(missing)).toEqual(expect.arrayContaining(['contract_id', 'management_level']));
    await owner.put(`${S}/manpower-plan`, { ...body, contract_id: 999999 }).expect(404);
    const noContract = (await owner.get(`${S}?period=2026-08`).expect(422)).body.errors as Json;
    expect(noContract['filter.contract_id']).toEqual(['Choose a contract.']);
    await owner.get(`${S}?contract_id=${w.contract.gas}&period=bad`).expect(422);
    const filtered = (await owner.get(`${S}?filter[contract_id]=${w.contract.gas}&filter[period]=2026-08`).expect(200)).body.data;
    expect(filtered.period).toBe('2026-08');
    expect((await owner.get(`${S}?contract_id=${w.contract.gas}`).expect(200)).body.data.period).toBe('2026-10'); // default: this month
  });

  it('shows the SAP block totals and the suggestion (TBM sessions and submitted inspections)', async () => {
    await owner.post(E, sapBody({ period: '2026-08' })).expect(201);
    await owner.post(E, sapBody({ period: '2026-08', worker_id: w.gasWorkers[1], sap_position: 'Supervisor' })).expect(201);
    for (const [i, date] of ['2026-08-03', '2026-08-10', '2026-08-17'].entries()) {
      await ctx.prisma.db.tbm_sessions.store({
        number: `TBM-2026-0000${i + 1}`,
        date: new Date(`${date}T00:00:00Z`),
        area_id: BigInt(w.gas),
        topic: `Topic ${i}`,
        facilitator: 'Faiz',
      });
    }
    await ctx.prisma.db.tbm_sessions.store({
      number: 'TBM-2026-00009',
      date: new Date('2026-07-30T00:00:00Z'),
      area_id: BigInt(w.gas),
      topic: 'July',
      facilitator: 'Faiz',
    });
    const sap = (await page(w.contract.gas, '2026-08')).sap as Json;
    expect(sap.entries).toHaveLength(2);
    expect(sap.entries.map((e: Json) => e.sap_position)).toEqual(['Team Leader', 'Supervisor']);
    expect(sap.entries[0].worker).toEqual({ id: w.gasWorkers[0], uid: 'VTS-0198', name: 'Worker VTS-0198' });
    expect(sap.entries[0].hse_observations).toBeNull();
    expect(sap.totals).toEqual({ frm_verification: 8, hse_meetings: 8, hse_inspections: 8, counted_persons: 2, target: 8 });
    expect(sap.suggestion).toEqual({ tbm_sessions: 3, work_inspections: 0 });
    const empty = (await page(w.contract.gas, '2026-12')).sap as Json;
    expect(empty.totals).toEqual({ frm_verification: 0, hse_meetings: 0, hse_inspections: 0, counted_persons: 0, target: 0 });
  });

  it('creates, validates, updates and deletes SAP entries', async () => {
    const body = sapBody();
    const id = (await owner.post(E, body).expect(201)).body.data.id;
    const first = await ctx.prisma.sap_entries.findFirstOrThrow({ where: { id: BigInt(id) } });
    expect(Number(first.area_id)).toBe(w.gas);
    expect((await owner.post(E, body).expect(422)).body.errors.worker_id).toEqual([
      'This worker already has SAP data for this contract and month.',
    ]);
    const wrongArea = await owner.post(E, sapBody({ worker_id: w.icWorkers[0] })).expect(422);
    expect(wrongArea.body.errors.worker_id).toEqual(['Choose a worker of the contract area who was employed in this month.']);
    const bad = (await owner.post(E, sapBody({ sap_position: 'Intern', frm_verification: -1, hse_meetings: 'x' })).expect(422)).body
      .errors as Json;
    expect(Object.keys(bad)).toEqual(expect.arrayContaining(['sap_position', 'frm_verification', 'hse_meetings']));
    const second = (await owner.post(E, sapBody({ hse_observations: 0, worker_id: w.gasWorkers[1] })).expect(201)).body.data;
    expect(second.hse_observations).toBe(0);

    const updated = (
      await owner.put(`${E}/${id}`, { ...body, sap_position: 'Supervisor', frm_verification: 5, hse_observations: 2 }).expect(200)
    ).body.data;
    expect(updated).toMatchObject({ sap_position: 'Supervisor', frm_verification: 5, hse_observations: 2 });
    await owner.put(`${E}/${id}`, { ...body, period: '2026-11' }).expect(422); // contract and period are fixed
    const dup = await owner
      .put(`${E}/${id}`, {
        worker_id: w.gasWorkers[1],
        sap_position: 'Supervisor',
        frm_verification: 1,
        hse_meetings: 1,
        hse_inspections: 1,
      })
      .expect(422);
    expect(Object.keys(dup.body.errors)).toEqual(['worker_id']);

    await owner.delete(`${E}/${id}`).expect(204);
    expect(await ctx.prisma.db.sap_entries.count({ where: { id: BigInt(id) } })).toBe(0);
    await owner.delete(`${E}/${id}`).expect(404);
    await owner.post(E, body).expect(201); // the deleted row no longer blocks the worker
    await owner.put(`${E}/999999`, sapBody()).expect(404);
  });

  it('only accepts a SAP entry inside the contract dates for a worker employed in that month', async () => {
    expect((await owner.post(E, sapBody({ period: '2025-01' })).expect(422)).body.errors).toHaveProperty('period');
    expect((await owner.post(E, sapBody({ period: '2027-01' })).expect(422)).body.errors).toHaveProperty('period');
    await owner.post(E, sapBody({ period: '2026-12' })).expect(201);
    await page(w.contract.gas, '2025-01'); // reads stay open

    const resigned = w.gasResigned; // left on 30 Jun 2026
    expect((await owner.post(E, sapBody({ worker_id: resigned, period: '2026-08' })).expect(422)).body.errors).toHaveProperty('worker_id');
    const june = (await owner.post(E, sapBody({ worker_id: resigned, period: '2026-06' })).expect(201)).body.data;
    const future = w.gasLater; // joins 2026-09-01
    expect((await owner.post(E, sapBody({ worker_id: future, period: '2026-08' })).expect(422)).body.errors).toHaveProperty('worker_id');
    // an existing entry stays editable when its worker has left since; a different worker must be employed
    await owner.put(`${E}/${june.id}`, sapBody({ worker_id: resigned, period: '2026-06', frm_verification: 7 })).expect(200);
    expect((await owner.put(`${E}/${june.id}`, sapBody({ worker_id: future, period: '2026-06' })).expect(422)).body.errors).toHaveProperty(
      'worker_id',
    );
  });

  it('lists the options (contracts, then the workers of the contract area)', async () => {
    const plain = (await owner.get(`${S}/options`).expect(200)).body.data as Json;
    expect(plain.contracts).toHaveLength(2);
    expect(plain).not.toHaveProperty('workers');
    const gas = (plain.contracts as Json[]).find((c) => c.id === w.contract.gas);
    expect(Object.keys(gas as Json)).toEqual([
      'id',
      'number',
      'description',
      'area_id',
      'area_code',
      'start_date',
      'end_date',
      'manpower_plan',
    ]);
    expect(gas?.manpower_plan).toBe(9);
    const withWorkers = (await owner.get(`${S}/options?contract_id=${w.contract.gas}`).expect(200)).body.data.workers as Json[];
    expect(Object.keys(withWorkers[0])).toEqual(['id', 'uid', 'name', 'position']);
    expect(withWorkers).toHaveLength(8); // the Active workers of the area (the resigned one is not offered)
    const june = (await owner.get(`${S}/options?contract_id=${w.contract.gas}&period=2026-06`).expect(200)).body.data.workers as Json[];
    expect(june).toHaveLength(9); // + the one who was employed in June
    await owner.get(`${S}/options?period=bad`).expect(422);
  });

  it('lets a viewer read only their area and refuses every write (403) and a foreign contract (404)', async () => {
    const entry = (await owner.post(E, sapBody()).expect(201)).body.data;
    const plan = (await page(w.contract.gas, '2026-08')).plan;
    const ic = await makeViewer([w.ic]);
    await page(w.contract.ic, '2026-08', ic);
    await ic.get(`${S}?contract_id=${w.contract.gas}&period=2026-08`).expect(404);
    await ic.get(`${S}/options?contract_id=${w.contract.gas}`).expect(404);
    expect(((await ic.get(`${S}/options`).expect(200)).body.data.contracts as Json[]).map((c) => c.id)).toEqual([w.contract.ic]);
    await ic
      .put(`${S}/manpower-plan`, { contract_id: w.contract.ic, period: '2026-10', management_level: 1, skilled_labor: 5, helper: 0 })
      .expect(403);
    await ic.delete(`${S}/manpower-plan/${plan.id}`).expect(403);
    await ic.post(E, sapBody()).expect(403);
    await ic.put(`${E}/${entry.id}`, sapBody()).expect(403);
    await ic.delete(`${E}/${entry.id}`).expect(403);
    expect(await ctx.prisma.db.sap_entries.count({ where: { id: BigInt(entry.id) } })).toBe(1);
  });

  it('writes plan and SAP changes to the area-scoped history', async () => {
    const body = { contract_id: w.contract.gas, period: '2026-10', management_level: 1, skilled_labor: 8, helper: 0 };
    const plan = (await owner.put(`${S}/manpower-plan`, body).expect(200)).body.data.id;
    await owner.put(`${S}/manpower-plan`, { ...body, management_level: 2 }).expect(200);
    const sap = (await owner.post(E, sapBody()).expect(201)).body.data.id;
    const url = (type: string, id: number) => `/api/v1/activity-log?filter[subject_type]=${type}&filter[subject_id]=${id}`;
    const events = (await owner.get(url('manpower-plans', plan)).expect(200)).body.data.map((e: Json) => e.event);
    expect(events).toEqual(['updated', 'created']);
    expect((await owner.get(url('sap-entries', sap)).expect(200)).body.data[0].event).toBe('created');
    const gas = await makeViewer([w.gas]);
    await gas.get(url('manpower-plans', plan)).expect(200);
    const ic = await makeViewer([w.ic], 'ic@example.test');
    await ic.get(url('manpower-plans', plan)).expect(404);
    await ic.get(url('sap-entries', sap)).expect(404);
    await owner.delete(`${E}/${sap}`).expect(204);
    expect((await owner.get(url('sap-entries', sap)).expect(200)).body.data[0].event).toBe('deleted');
    await gas.get(url('sap-entries', sap)).expect(404); // deleted: owner only
  });

  it('is idempotent on POST /sap-entries with an Idempotency-Key', async () => {
    const key = { 'Idempotency-Key': '7c1f4c52-7d3e-4b88-a2c1-5e9d6b3f7a10' };
    const first = await owner.post(E, sapBody()).set(key).expect(201);
    const replay = await owner.post(E, sapBody()).set(key).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await ctx.prisma.sap_entries.count()).toBe(1);
  });
});
