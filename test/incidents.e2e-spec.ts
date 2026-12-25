/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel IncidentStatisticsTest (10 cases; the demo IncidentStatisticsSeeder snapshot is rebuilt from data made
 * here: Gas manpower 7 of 9 in August 2026, FR = SR = 0, cumulative hours 6,810.5) and the incident parts of Phase14cRestoreTest.
 * The Excel / PDF export parts are M10. Mapping: docs/PARITY.md "M8".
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

const I = '/api/v1/incidents';
const S = '/api/v1/safety-statistics';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Incidents and Monthly Statistics (M8)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.82.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PeopleWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-inc-'));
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
    w = await seedPeopleWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const body = (changes: Json = {}): Json => ({
    area_id: w.gas,
    date: '2026-08-10',
    time: '09:30',
    incident_type_id: w.type['Lost Time Injury'],
    severity: 'Moderate',
    location: 'Shelter',
    description: 'Reported event',
    immediate_action: 'Stopped the task',
    lost_workdays: 3,
    worker_ids: [w.gasWorkers[0]],
    ...changes,
  });
  const incident = async (type: string, date: string, lost = 0, area = w.gas): Promise<number> =>
    (await owner.post(I, body({ incident_type_id: w.type[type], date, lost_workdays: lost, area_id: area, worker_ids: [] })).expect(201))
      .body.data.id;
  const hours = (period: string, value: number, area = w.gas) => owner.put(S, { area_id: area, period, man_hours: value }).expect(200);
  const entry = (area: number, period: string, manHours: number) =>
    ctx.prisma.db.safety_stats.store({ area_id: BigInt(area), period, man_hours: manHours });
  const makeViewer = async (areaIds: number[], email = 'viewer@example.test') => {
    await seedViewer(ctx.prisma, { areaIds, email });
    const viewer = newBrowser();
    await viewer.login(email, VIEWER_PASSWORD);
    return viewer;
  };
  /** The demo fixture of the Laravel IncidentStatisticsSeeder, rebuilt: Gas Jan-Aug = 6,810.5 hours, a September near miss, an I&C near miss. */
  const seedFixture = async () => {
    const gas: [string, number][] = [
      ['2026-01', 800],
      ['2026-02', 750.5],
      ['2026-03', 820],
      ['2026-04', 900],
      ['2026-05', 830],
      ['2026-06', 850],
      ['2026-07', 635],
      ['2026-08', 1225],
      ['2026-09', 1180],
    ];
    for (const [period, value] of gas) await entry(w.gas, period, value);
    await entry(w.ic, '2026-08', 681);
    await entry(w.ic, '2026-09', 631);
    await incident('Near miss', '2026-09-09');
    await incident('Near miss', '2026-08-15', 0, w.ic);
  };

  // test_other_description_and_report_and_close_validations
  it('validates a report, numbers it, and walks the investigation start -> close', async () => {
    await ctx.prisma.db.incident_types.modify(BigInt(w.type.Other), { requires_description: false, counts_as_accident: true });
    const other = body({ incident_type_id: w.type.Other, lost_workdays: 0, worker_ids: [] });
    const missing = await owner.post(I, other).expect(422);
    expect(missing.body.errors.type_other).toEqual(['Describe this incident type.']);
    await owner.post(I, body({ date: '2099-08-10' })).expect(422);
    await owner.post(I, body({ lost_workdays: -1 })).expect(422);
    await owner.post(I, body({ time: '25:61' })).expect(422);
    await owner.post(I, body({ severity: 'Huge' })).expect(422);
    await owner.post(I, body({ location: undefined })).expect(422); // location or a plant area
    const foreign = await owner.post(I, body({ worker_ids: [w.icWorkers[0]] })).expect(422);
    expect(foreign.body.errors.worker_ids).toEqual(['Choose workers from the area who were employed on the incident date.']);
    const early = await owner.post(I, body({ worker_ids: [w.gasLater] })).expect(422); // joins on 2026-09-01
    expect(Object.keys(early.body.errors)).toEqual(['worker_ids']);
    const later = await owner.post(I, body({ incident_type_id: 999999 })).expect(422);
    expect(later.body.errors.incident_type_id).toEqual(['Choose an available incident type.']);

    const row = (await owner.post(I, { ...other, type_other: 'Process disruption', status: 'Closed' }).expect(201)).body.data;
    expect(row).toMatchObject({
      status: 'Reported',
      number: 'INC-2026-00001',
      counts_as_accident: false, // "Other" never counts
      type: 'Other',
      type_other: 'Process disruption',
      time: '09:30',
      attachments_count: 0,
      area: expect.any(String),
    });
    const url = `${I}/${row.id}/investigation`;
    await owner.patch(url, { action: 'close', root_cause: 'A cause' }).expect(409);
    await owner.patch(url, { action: 'bogus' }).expect(422);
    expect((await owner.patch(url, { action: 'start' }).expect(200)).body.data.status).toBe('Investigating');
    const blank = await owner.patch(url, { action: 'close', root_cause: ' ' }).expect(422);
    expect(blank.body.errors.root_cause).toEqual(['Enter the root cause before closing the incident.']);
    const closed = (
      await owner.patch(url, { action: 'close', root_cause: 'Unclear procedure', corrective_action: 'Revised procedure' }).expect(200)
    ).body.data;
    expect(closed).toMatchObject({ status: 'Closed', corrective_action: 'Revised procedure', root_cause: 'Unclear procedure' });
    await owner.patch(url, { action: 'close' }).expect(200); // nothing to change on a closed report
    await owner.patch(url, { action: 'start' }).expect(409);
    await owner.patch(url, { action: 'save', root_cause: '' }).expect(422); // a closed report keeps its root cause

    const summary = (await owner.get(`${I}/summary?filter[period]=2026-08`).expect(200)).body.data;
    expect(summary).toEqual({ month: 1, year: 1, accidents: 0, open: 0 });
    const stats = (await owner.get(`${S}?filter[period]=2026-08&filter[area_id]=${w.gas}`).expect(200)).body.data;
    expect(stats.selected.accidents).toBe(0);
  });

  it('keeps a deleted type on an old report, locks the area, and writes worker changes to the history', async () => {
    const created = (await owner.post(I, body()).expect(201)).body.data;
    expect(created.workers).toEqual([{ id: w.gasWorkers[0], uid: 'VTS-0198', name: 'Worker VTS-0198' }]);
    await ctx.prisma.db.incident_types.trash(BigInt(w.type['Lost Time Injury']));
    const options = (await owner.get(`${I}/options`).expect(200)).body.data as Json[];
    expect(options.find((o) => o.name === 'Lost Time Injury')).toMatchObject({ requires_description: false });
    expect(options.find((o) => o.name === 'Lost Time Injury')?.deleted_at).not.toBeNull();
    expect(options.map((o) => o.name)[0]).toBe('Fatality'); // sort_order
    // the report keeps its (deleted) type; a new report cannot pick it
    await owner.put(`${I}/${created.id}`, body({ description: 'Updated' })).expect(200);
    await owner.post(I, body()).expect(422);
    const moved = await owner.put(`${I}/${created.id}`, body({ area_id: w.ic, worker_ids: [] })).expect(422);
    expect(moved.body.errors.area_id).toEqual(['The original incident area is fixed.']);

    await owner.put(`${I}/${created.id}`, body({ worker_ids: [w.gasWorkers[0], w.gasWorkers[1]] })).expect(200);
    const history = (await owner.get(`/api/v1/activity-log?filter[subject_type]=incidents&filter[subject_id]=${created.id}`).expect(200))
      .body.data as Json[];
    const change = history.flatMap((e) => e.changes as Json[]).find((c) => c.field === 'workers');
    expect(change).toEqual({ field: 'workers', old: 'Worker VTS-0198', new: 'Worker VTS-0101, Worker VTS-0198' });
    const crew = (await owner.get(`${I}/${created.id}`).expect(200)).body.data.workers as Json[];
    expect(crew.map((c) => c.uid)).toEqual(['VTS-0101', 'VTS-0198']);
    // the first row of the history is the creation with the time as a database time
    const created0 = history.find((e) => e.event === 'created');
    expect(created0).toBeDefined();
  });

  it('lists with filters, sorts newest first, scopes a viewer and restores / force deletes (F-02)', async () => {
    const a = await incident('Near miss', '2026-08-10');
    const b = await incident('Lost Time Injury', '2026-08-10', 2);
    const c = await incident('Near miss', '2026-07-01', 0, w.ic);
    const ids = async (query: string, who: Browser = owner) =>
      ((await who.get(`${I}${query}`).expect(200)).body.data as Json[]).map((r) => r.id);
    expect(await ids('')).toEqual([b, a, c]);
    expect(await ids('?filter[period]=2026-08')).toEqual([b, a]);
    expect(await ids(`?filter[area_id]=${w.ic}`)).toEqual([c]);
    expect(await ids('?filter[start_date]=2026-07-01&filter[end_date]=2026-07-31')).toEqual([c]);
    expect(await ids('?filter[start_date]=2026-08-10')).toEqual([b, a]);
    expect(await ids(`?filter[incident_type_id]=${w.type['Lost Time Injury']}`)).toEqual([b]);
    expect(await ids('?filter[status]=Closed')).toEqual([]);
    expect(await ids('?filter[search]=INC-2026-00003')).toEqual([c]);
    await owner.get(`${I}?filter[status]=Nope`).expect(422);
    await owner.get(`${I}?filter[end_date]=2026-08-10`).expect(422);
    await owner.get(`${I}?filter[start_date]=2026-12-15`).expect(422); // beyond the end of the current month

    const viewer = await makeViewer([w.gas]);
    expect(await ids('', viewer)).toEqual([b, a]);
    await viewer.get(`${I}/${c}`).expect(404);
    await viewer.post(I, body()).expect(403);
    await viewer.patch(`${I}/${a}/investigation`, { action: 'start' }).expect(403);
    expect((await viewer.get(`${I}/summary?filter[period]=2026-08`).expect(200)).body.data).toMatchObject({ month: 2, open: 2 });

    // soft delete, trashed view (owner only), restore, force delete
    await owner.delete(`${I}/${a}`).expect(422);
    await owner.deleteWithBody(`${I}/${a}`, { reason: 'Entered twice' }).expect(204);
    expect(await ids('?filter[trashed]=only')).toEqual([a]);
    expect(await ids('?filter[trashed]=only', viewer)).toEqual([b]); // ignored for a viewer
    await owner.get(`${I}/${a}`).expect(200);
    await viewer.get(`${I}/${a}`).expect(404);
    const early = await owner.deleteWithBody(`${I}/${b}/force`, { reason: 'Not deleted yet' }).expect(409);
    expect(early.body.message).toBe('Delete the record first; hard delete is only allowed from Deleted data.');
    expect((await owner.post(`${I}/${a}/restore`, {}).expect(200)).body.data).toMatchObject({ deleted_at: null, deletion_reason: null });
    await owner.deleteWithBody(`${I}/${a}`, { reason: 'Entered twice' }).expect(204);
    await owner.deleteWithBody(`${I}/${a}/force`, { reason: 'Remove for good' }).expect(204);
    expect(await ctx.prisma.incidents.count({ where: { id: BigInt(a) } })).toBe(0);
    await owner.get(`${I}/${a}`).expect(404);
  });

  it('accepts photos on an incident and hides them from a viewer of another area', async () => {
    const id = (await owner.post(I, body()).expect(201)).body.data.id;
    const photo = (
      await owner
        .upload('/api/v1/attachments')
        .field('attachable_type', 'incidents')
        .field('attachable_id', String(id))
        .attach('file', PNG, { filename: 'evidence.png', contentType: 'image/png' })
        .expect(201)
    ).body.data;
    expect((await owner.get(`${I}/${id}`).expect(200)).body.data.attachments_count).toBe(1);
    const gas = await makeViewer([w.gas]);
    await gas.get(photo.url).expect(200);
    const ic = await makeViewer([w.ic], 'ic@example.test');
    await ic.get(`${I}/${id}`).expect(404);
    await ic.get(photo.url).expect(404);
    await owner.deleteWithBody(`${I}/${id}`, { reason: 'Entered twice' }).expect(204);
    await owner.deleteWithBody(`${I}/${id}/force`, { reason: 'Remove for good' }).expect(204);
    expect(await ctx.prisma.attachments.count({ where: { attachable_type: 'App\\Models\\Incident' } })).toBe(0);
  });

  it('is idempotent on report with an Idempotency-Key', async () => {
    const key = { 'Idempotency-Key': '0a1f4c52-7d3e-4b88-a2c1-5e9d6b3f7a10' };
    const first = await owner.post(I, body()).set(key).expect(201);
    const replay = await owner.post(I, body()).set(key).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await ctx.prisma.incidents.count()).toBe(1);
    await owner
      .post(I, body({ description: 'Other' }))
      .set(key)
      .expect(422); // same key, another body
  });

  // test_demo_august_snapshot_and_monthly_limit_ytd_and_rates
  it('reproduces the August 2026 Gas reference, caps the monthly hours and recomputes FR / SR', async () => {
    await seedFixture();
    const query = `${S}?filter[period]=2026-08&filter[area_id]=${w.gas}`;
    const selected = (await owner.get(query).expect(200)).body.data.selected;
    expect(selected).toMatchObject({
      manpower: 7,
      plan: 9,
      man_hours: 1225,
      cumulative: 6810.5,
      incidents: 0,
      fr: 0,
      sr: 0,
      utilization_pct: 77.8,
    });
    expect(selected.roles).toEqual({ Supervisor: 1, 'Safety Officer': 0, 'Crew Leader': 0, Technician: 6 });
    const limit = await owner.put(S, { area_id: w.gas, period: '2026-08', man_hours: 2604.01 }).expect(422);
    expect(limit.body.errors.man_hours).toEqual(['Total work man-hours cannot exceed 2,604 for the available manpower and month.']);
    await owner.put(S, { area_id: w.gas, period: '2026-08', man_hours: 2604 }).expect(200);
    const saved = (await owner.put(S, { area_id: w.gas, period: '2026-08', man_hours: 1400.5, note: 'Timesheet' }).expect(200)).body.data;
    expect(saved).toMatchObject({ area_id: w.gas, period: '2026-08', man_hours: '1400.50', note: 'Timesheet' });
    expect(await ctx.prisma.safety_stats.count({ where: { area_id: BigInt(w.gas), period: '2026-08' } })).toBe(1);

    const id = await incident('Lost Time Injury', '2026-08-10', 3);
    const after = (await owner.get(query).expect(200)).body.data.selected;
    expect(after).toMatchObject({ cumulative: 6986, accidents: 1, lost_workdays: 3, fr: 714.03, sr: 2142.09 });
    await owner.deleteWithBody(`${I}/${id}`, { reason: 'Duplicate incident' }).expect(204);
    expect((await owner.get(query).expect(200)).body.data.selected).toMatchObject({ incidents: 0, fr: 0 });

    // the entry validation
    await owner.put(S, { area_id: w.gas, period: '2026-08', man_hours: -1 }).expect(422);
    await owner.put(S, { area_id: w.gas, period: '2026-08', man_hours: '12.345' }).expect(422);
    await owner.put(S, { area_id: w.gas, period: '2026-11', man_hours: 10 }).expect(422); // later than this month
    await owner.put(S, { area_id: w.gas, period: '2026-8', man_hours: 10 }).expect(422);
    await owner.put(S, { period: '2026-08', man_hours: 10 }).expect(422);
  });

  // test_combined_stats_do_not_use_partial_hours_and_viewers_only_see_their_area
  it('does not use partial hours of a combined view, and a viewer only sees their area', async () => {
    await hours('2026-08', 1225);
    await incident('Lost Time Injury', '2026-08-10', 3);
    const combined = (await owner.get(`${S}?filter[period]=2026-08`).expect(200)).body.data.selected;
    expect(combined).toMatchObject({ man_hours: 1225, missing_areas: 1, fr: null });
    const gas = await makeViewer([w.gas]);
    const own = (await gas.get(`${S}?filter[period]=2026-08`).expect(200)).body.data.selected;
    expect(own).toMatchObject({ missing_areas: 0, fr: 816.33 });

    const ic = await makeViewer([w.ic], 'ic@example.test');
    const other = (await ic.get(`${S}?filter[period]=2026-08&filter[area_id]=${w.gas}`).expect(200)).body.data.selected;
    expect(other).toMatchObject({ man_hours: null, manpower: 0 });
    await ic.put(S, { area_id: w.ic, period: '2026-08', man_hours: 10 }).expect(403);
    await owner.put(S, { area_id: 999999, period: '2026-08', man_hours: 10 }).expect(404);
  });

  // test_explicit_range_starts_at_selected_dates_and_uses_only_whole_month_hours
  it('uses the selected dates of a range and only whole-month hours', async () => {
    await seedFixture();
    const september = '?filter[start_date]=2026-09-01&filter[end_date]=2026-09-30';
    const one = (await owner.get(S + september).expect(200)).body.data;
    expect(one.months).toHaveLength(1);
    expect(one.selected).toMatchObject({
      start_date: '2026-09-01',
      end_date: '2026-09-30',
      manpower: 13, // 7 + 1 who joins on 2026-09-01 + 5 of I&C
      plan: 15,
      man_hours: 1811,
      incidents: 1,
      fr: 0,
      sr: 0,
    });
    const two = (await owner.get(`${S}?filter[start_date]=2026-08-01&filter[end_date]=2026-09-30`).expect(200)).body.data;
    expect(two.months.map((m: Json) => m.period)).toEqual(['2026-08', '2026-09']);
    expect(two.selected).toMatchObject({ man_hours: 3717, manpower: 13 });
    const partial = (await owner.get(`${S}?filter[start_date]=2026-08-31&filter[end_date]=2026-09-30`).expect(200)).body.data;
    expect(partial.selected).toMatchObject({ partial_month: true, man_hours: null, fr: null });
    expect(partial.months[1].man_hours).toBe(1811);
  });

  // test_single_date_filters_incidents_and_preserves_monthly_entry_for_editing
  it('filters a single date and keeps the monthly entry for editing', async () => {
    await seedFixture();
    await owner.post(I, body({ date: '2026-09-10', worker_ids: [] })).expect(201);
    const day = `?filter[start_date]=2026-09-09&filter[area_id]=${w.gas}`;
    const data = (await owner.get(S + day).expect(200)).body.data;
    expect(data.selected).toMatchObject({ end_date: '2026-09-09', incidents: 1, accidents: 0, man_hours: null, fr: null, sr: null });
    expect(data.months[0]).toMatchObject({ monthly_hours: 1180, entry: { note: null } });
    expect(data.months[0].entry.id).toBeGreaterThan(0);
    const list = (await owner.get(I + day).expect(200)).body;
    expect(list.meta.total).toBe(1);
    expect(list.data[0].type).toBe('Near miss');
    const reversed = await owner.get(`${S}?filter[start_date]=2026-09-10&filter[end_date]=2026-09-09`).expect(422);
    expect(Object.keys(reversed.body.errors)).toEqual(['filter.end_date']);
    const noStart = await owner.get(`${S}?filter[end_date]=2026-09-09`).expect(422);
    expect(Object.keys(noStart.body.errors)).toEqual(['filter.start_date']);
  });

  // test_year_to_date_for_august_2026_gas_uses_the_full_fixture
  it('adds the year to date up to the selected month, the same for a period and a one-month range', async () => {
    await seedFixture();
    await incident('Lost Time Injury', '2026-03-05', 4); // one accident before August
    const area = `&filter[area_id]=${w.gas}`;
    for (const query of ['?filter[start_date]=2026-08-01&filter[end_date]=2026-08-31', '?filter[period]=2026-08']) {
      const selected = (await owner.get(S + query + area).expect(200)).body.data.selected;
      expect(selected).toMatchObject({
        man_hours: 1225,
        ytd_hours: 6810.5,
        ytd_incident_count: 1,
        ytd_accidents: 1,
        ytd_lost_workdays: 4,
        ytd_missing_entries: 0,
        ytd_fr: 146.83,
        ytd_sr: 587.33,
      });
    }
    const january = (await owner.get(`${S}?filter[start_date]=2026-01-01&filter[end_date]=2026-01-31${area}`).expect(200)).body.data
      .selected;
    expect(january.ytd_hours).toBe(800);
  });

  // test_year_to_date_rates_are_blank_without_hours_or_when_a_combined_area_lacks_them
  it('blanks the year-to-date rates without hours or when a combined area lacks them', async () => {
    for (const month of ['2026-01', '2026-02', '2026-03']) await hours(month, 500);
    const march = `?filter[start_date]=2026-03-01&filter[end_date]=2026-03-31&filter[area_id]=${w.gas}`;
    expect((await owner.get(S + march).expect(200)).body.data.selected).toMatchObject({
      ytd_hours: 1500,
      ytd_incident_count: 0,
      ytd_fr: 0,
      ytd_sr: 0,
    });

    await owner.post(I, body({ date: '2026-02-10' })).expect(201); // 1 accident and 3 lost workdays over 1,500 hours
    expect((await owner.get(S + march).expect(200)).body.data.selected).toMatchObject({
      incidents: 0,
      ytd_incident_count: 1,
      ytd_fr: 666.67,
      ytd_sr: 2000,
    });

    const april = `?filter[start_date]=2026-04-01&filter[end_date]=2026-04-30&filter[area_id]=${w.gas}`;
    expect((await owner.get(S + april).expect(200)).body.data.selected).toMatchObject({
      man_hours: null,
      ytd_hours: 1500,
      ytd_missing_entries: 1,
      ytd_fr: null,
      ytd_sr: null,
    });
    // all areas: I&C has workers but no hours
    expect(
      (await owner.get(`${S}?filter[start_date]=2026-03-01&filter[end_date]=2026-03-31`).expect(200)).body.data.selected,
    ).toMatchObject({
      ytd_hours: 1500,
      ytd_fr: null,
      ytd_sr: null,
      ytd_missing_entries: 3,
    });
    expect(
      (await owner.get(`${S}?filter[start_date]=2025-03-01&filter[end_date]=2025-03-31&filter[area_id]=${w.gas}`).expect(200)).body.data
        .selected,
    ).toMatchObject({
      ytd_hours: null,
      ytd_fr: null,
    });
    const ic = await makeViewer([w.ic]);
    expect((await ic.get(`${S}?filter[start_date]=2026-03-01&filter[end_date]=2026-03-31`).expect(200)).body.data.selected).toMatchObject({
      ytd_hours: null,
      ytd_incident_count: 0,
    });
  });

  // test_three_month_range_sums_hours_and_counts_six_chart_types_in_a_fixed_order
  it('sums a three-month range and counts the six chart types in a fixed order', async () => {
    for (const [period, value] of [
      ['2026-06', 1000],
      ['2026-07', 1000],
      ['2026-08', 500],
    ] as [string, number][])
      await hours(period, value);
    await incident('Near miss', '2026-06-10');
    const deleted = await incident('Near miss', '2026-06-11');
    await incident('Lost Time Injury', '2026-07-05', 3);
    await incident('Medical Treatment Case', '2026-07-20');
    await incident('First Aid', '2026-08-01');
    await incident('First Aid', '2026-08-02');
    await incident('Property Damage', '2026-08-03');
    await incident('Fire', '2026-08-04'); // not one of the six chart types
    await incident('Near miss', '2026-06-12', 0, w.ic); // other area
    await owner.deleteWithBody(`${I}/${deleted}`, { reason: 'Entered twice' }).expect(204);

    const range = `?filter[start_date]=2026-06-01&filter[end_date]=2026-08-31&filter[area_id]=${w.gas}`;
    const data = (await owner.get(S + range).expect(200)).body.data;
    expect(data.selected).toMatchObject({
      man_hours: 2500,
      start_date: '2026-06-01',
      end_date: '2026-08-31',
      incidents: 7,
      accidents: 2,
      lost_workdays: 3,
      fr: 800,
      sr: 1200,
      ytd_hours: 2500,
    });
    expect(data.months).toHaveLength(3);
    expect(data.charts.incident_types.map((t: Json) => t.key)).toEqual([
      'fatality',
      'near_miss',
      'medical_treatment',
      'first_aid',
      'property_damage',
      'violation',
    ]);
    expect(data.charts.incident_types.map((t: Json) => t.label)).toEqual([
      'Fatality',
      'Near miss',
      'Medical treatment',
      'First aid',
      'Property damage',
      'Violation',
    ]);
    expect(data.charts.incident_types.map((t: Json) => t.count)).toEqual([0, 1, 1, 2, 1, 0]);
    const monthly = data.charts.monthly as Json[];
    expect(monthly.map((m) => [m.month, m.label])).toEqual([
      ['2026-06', 'Jun 2026'],
      ['2026-07', 'Jul 2026'],
      ['2026-08', 'Aug 2026'],
    ]);
    expect(Object.keys(monthly[0])).toEqual(['month', 'label', 'hours', 'manpower', 'incidents', 'fr', 'sr']);
    expect(monthly.map((m) => m.hours)).toEqual([1000, 1000, 500]);
    expect(monthly.map((m) => m.incidents)).toEqual([1, 2, 4]);
    expect(monthly.map((m) => m.fr)).toEqual([0, 2000, 0]);
    expect(monthly.map((m) => m.sr)).toEqual([0, 3000, 0]);
    expect(monthly[1].manpower).toBe(data.months[1].manpower);

    const all = (await owner.get(`${S}?filter[start_date]=2026-06-01&filter[end_date]=2026-08-31`).expect(200)).body.data.charts
      .incident_types;
    expect(all.map((t: Json) => t.count)).toEqual([0, 2, 1, 2, 1, 0]);
    const single = (await owner.get(`${S}?filter[start_date]=2026-08-01&filter[end_date]=2026-08-31&filter[area_id]=${w.gas}`).expect(200))
      .body.data.charts;
    expect(single.monthly).toHaveLength(1);
    expect(single.monthly[0].incidents).toBe(4);
    expect(single.incident_types.map((t: Json) => t.count)).toEqual([0, 0, 0, 2, 1, 0]);
    const period = (await owner.get(`${S}?filter[period]=2026-07&filter[area_id]=${w.gas}`).expect(200)).body.data;
    expect(period.charts.monthly).toHaveLength(1);
    expect(period.charts.monthly[0].month).toBe('2026-07');
    expect(period.charts.incident_types[2].count).toBe(1);

    const ic = await makeViewer([w.ic]);
    const viewer = (await ic.get(`${S}?filter[start_date]=2026-06-01&filter[end_date]=2026-08-31`).expect(200)).body.data.charts
      .incident_types;
    expect(viewer.map((t: Json) => t.count)).toEqual([0, 1, 0, 0, 0, 0]);
  });

  // test_range_with_missing_or_zero_hours_blanks_the_rates_but_keeps_what_is_known
  it('blanks the rates of months with missing or zero hours but keeps what is known', async () => {
    await hours('2026-06', 1000);
    await hours('2026-08', 0);
    await incident('Lost Time Injury', '2026-06-05', 2);
    await incident('Lost Time Injury', '2026-07-05', 1);
    await incident('Lost Time Injury', '2026-08-05', 1);
    const data = (await owner.get(`${S}?filter[start_date]=2026-06-01&filter[end_date]=2026-08-31&filter[area_id]=${w.gas}`).expect(200))
      .body.data;
    expect(data.selected).toMatchObject({ man_hours: 1000, missing_areas: 1, fr: null, sr: null, accidents: 3 });
    const monthly = data.charts.monthly as Json[];
    expect(monthly[0].hours).toBe(1000);
    expect(monthly[1].hours).toBeNull(); // no entry
    expect(monthly[2].hours).toBe(0); // entered as zero
    expect(monthly[0]).toMatchObject({ fr: 1000, sr: 2000 });
    expect([monthly[1].fr, monthly[1].sr, monthly[2].fr, monthly[2].sr]).toEqual([null, null, null, null]);
    expect(monthly.map((m) => m.incidents)).toEqual([1, 1, 1]);
  });

  // test_range_cap_is_36_months (the PDF title part is M10)
  it('caps a range at 36 months', async () => {
    const ok = (await owner.get(`${S}?filter[start_date]=2023-11-01&filter[end_date]=2026-10-31&filter[area_id]=${w.gas}`).expect(200)).body
      .data;
    expect(ok.months).toHaveLength(36);
    expect(ok.charts.monthly).toHaveLength(36);
    expect(ok.charts.incident_types).toHaveLength(6);
    expect(ok.charts.monthly[0].label).toBe('Nov 2023');
    const tooLong = await owner.get(`${S}?filter[start_date]=2023-10-01&filter[end_date]=2026-10-31`).expect(422);
    expect(tooLong.body.errors['filter.end_date']).toEqual(['The date range cannot cover more than 36 months.']);
  });

  // test_august_reference_still_holds_with_the_new_chart_data
  it('keeps the August 2026 reference with the chart data', async () => {
    await seedFixture();
    const data = (await owner.get(`${S}?filter[start_date]=2026-08-01&filter[end_date]=2026-08-31&filter[area_id]=${w.gas}`).expect(200))
      .body.data;
    expect(data.selected).toMatchObject({ man_hours: 1225, manpower: 7, plan: 9, fr: 0, sr: 0, ytd_hours: 6810.5 });
    expect(data.charts.monthly[0]).toMatchObject({ hours: 1225, manpower: 7 });
    expect(data.charts.incident_types.map((t: Json) => t.count)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('reads the statistics of a viewer, refuses an unknown filter value and a future period', async () => {
    await owner.get(`${S}?filter[period]=2026-13`).expect(422);
    await owner.get(`${S}?filter[period]=2027-01`).expect(422);
    await owner.get(`${S}?filter[area_id]=abc`).expect(422);
    const viewer = await makeViewer([w.gas]);
    await viewer.get(S).expect(200);
    await viewer.put(S, { area_id: w.gas, period: '2026-08', man_hours: 10 }).expect(403);
  });
});
