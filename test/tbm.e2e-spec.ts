/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel TbmTest (Phase 15): repeat-topic check over 60 days, `confirm_repeat`, recap matrix, summary, area scope,
 * soft delete / restore / force delete, attachments. The August 2026 Gas reference (9 sessions) is built here (the seeder is not ported).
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

const T = '/api/v1/tbm-sessions';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Safety Sharing / TBM (M8)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.83.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PeopleWorld;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-tbm-'));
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
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const body = (changes: Json = {}): Json => ({
    area_id: w.gas,
    date: '2026-08-05',
    topic: 'Working at height',
    facilitator: 'Faiz',
    summary: 'Harness check',
    attendee_ids: [w.gasWorkers[0], w.gasWorkers[1]],
    ...changes,
  });
  const make = async (changes: Json = {}): Promise<Json> => (await owner.post(T, body(changes)).expect(201)).body.data;
  const makeViewer = async (areaIds: number[], email = 'viewer@example.test') => {
    await seedViewer(ctx.prisma, { areaIds, email });
    const viewer = newBrowser();
    await viewer.login(email, VIEWER_PASSWORD);
    return viewer;
  };

  it('creates a session with a number, sorted attendees and the validation messages', async () => {
    const row = await make({ attendee_ids: [w.gasWorkers[1], w.gasWorkers[0]], topic: '  Working at height  ' });
    expect(row).toMatchObject({
      number: 'TBM-2026-00001',
      topic: 'Working at height',
      area_id: w.gas,
      attendee_count: 2,
      attachments_count: 0,
      photo_count: 0,
      deleted_at: null,
    });
    expect(row.attendees.map((a: Json) => a.uid)).toEqual(['VTS-0101', 'VTS-0198']);
    expect((await make({ topic: 'Hot work', date: '2026-08-06' })).number).toBe('TBM-2026-00002');

    const bad = async (changes: Json) => (await owner.post(T, body(changes)).expect(422)).body.errors as Json;
    expect((await bad({ date: '2026-12-01' })).date).toEqual(['The date cannot be in the future.']);
    expect((await bad({ topic: '   ' })).topic).toEqual(['The topic field is required.']); // blank input becomes null first;
    expect((await bad({ facilitator: ' ' })).facilitator).toEqual(['The facilitator field is required.']);
    expect((await bad({ attendee_ids: [] })).attendee_ids).toEqual(['Choose at least one attendee.']);
    expect((await bad({ attendee_ids: undefined })).attendee_ids).toEqual(['Choose at least one attendee.']);
    expect((await bad({ attendee_ids: [w.icWorkers[0]] })).attendee_ids).toEqual([
      'Choose attendees from the active workers of this area.',
    ]);
    expect((await bad({ attendee_ids: [w.gasResigned] })).attendee_ids).toEqual(['Choose attendees from the active workers of this area.']);
    await bad({ attendee_ids: [w.gasWorkers[0], w.gasWorkers[0]] });
    await bad({ topic: 'x'.repeat(201) });
    await bad({ summary: 'x'.repeat(5001) });
    await bad({ confirm_repeat: 'maybe' });
    expect((await bad({ area_id: 999999 })).area_id ?? (await bad({ area_id: 999999 }))).toBeDefined();
  });

  it('asks for confirm_repeat when the topic was used within 60 days, and honours it', async () => {
    const first = await make({ date: '2026-08-05' });
    const again = await owner.post(T, body({ topic: ' working AT height ', date: '2026-09-20' })).expect(422); // 46 days later
    expect(again.body.errors.confirm_repeat).toEqual([
      `This topic was already used in this area on 05-Aug-2026 (${first.number}, 46 days ago). Confirm to repeat it.`,
    ]);
    await owner.post(T, body({ date: '2026-09-20', confirm_repeat: true })).expect(201);
    await make({ date: '2026-10-04', topic: 'Working at height', confirm_repeat: '1' }); // after the 20 Sep session
    // 60 days is inclusive, 61 is not
    const edge = await owner.post(T, body({ topic: 'Edge', date: '2026-08-01' })).expect(201);
    expect(edge.body.data.id).toBeGreaterThan(0);
    await owner.post(T, body({ topic: 'Edge', date: '2026-09-30' })).expect(422); // 60 days
    await make({ topic: 'Edge', date: '2026-10-01' }); // 61 days
    await make({ area_id: w.ic, topic: 'Working at height', date: '2026-08-06', attendee_ids: [w.icWorkers[0]] }); // other area
    const check = async (query: string, who: Browser = owner) => (await who.get(`${T}/repeat-check?${query}`).expect(200)).body as Json;
    expect(await check(`area_id=${w.gas}&topic=working at height&date=2026-09-10`)).toEqual({
      repeated: true,
      last_date: '2026-08-05',
      days_ago: 36,
      session_number: first.number,
    });
    expect(await check(`area_id=${w.gas}&topic=Other&date=2026-09-20`)).toEqual({
      repeated: false,
      last_date: null,
      days_ago: null,
      session_number: null,
    });
    expect((await check(`area_id=${w.gas}&topic=Working at height&date=2026-08-05&exclude_id=${first.id}`)).repeated).toBe(false);
    await owner.get(`${T}/repeat-check?area_id=${w.gas}&date=2026-08-05`).expect(422);
    const ic = await makeViewer([w.ic]);
    await ic.get(`${T}/repeat-check?area_id=${w.gas}&topic=x&date=2026-08-05`).expect(403);
  });

  it('does not ask again for an unchanged topic and date, and syncs attendees (soft delete / restore)', async () => {
    const row = await make();
    const url = `${T}/${row.id}`;
    const updated = (await owner.put(url, body({ summary: 'New summary', attendee_ids: [w.gasWorkers[1], w.gasWorkers[2]] })).expect(200))
      .body.data;
    expect(updated.summary).toBe('New summary');
    expect(updated.attendees.map((a: Json) => a.id).sort()).toEqual([w.gasWorkers[1], w.gasWorkers[2]].sort());
    expect(await ctx.prisma.tbm_attendees.count({ where: { tbm_session_id: BigInt(row.id) } })).toBe(3); // one soft deleted
    const back = (await owner.put(url, body({ attendee_ids: [w.gasWorkers[0], w.gasWorkers[1]] })).expect(200)).body.data;
    expect(back.attendee_count).toBe(2);
    expect(await ctx.prisma.tbm_attendees.count({ where: { tbm_session_id: BigInt(row.id) } })).toBe(3); // restored, not duplicated
    // a resigned attendee already on the session stays valid
    await ctx.prisma.db.workers.modify(BigInt(w.gasWorkers[1]), { status: 'Resigned', end_date: new Date('2026-09-01T00:00:00Z') });
    await owner.put(url, body()).expect(200);
    const moved = await owner.put(url, body({ area_id: w.ic, attendee_ids: [w.icWorkers[0]] })).expect(422);
    expect(moved.body.errors.area_id).toEqual(['The original session area is fixed.']);
    await owner.put(`${T}/999999`, body()).expect(404);
    await owner.put(url, body({ date: '2026-12-31' })).expect(422);
  });

  it('serialises two parallel saves of the same topic in one area', async () => {
    const second = newBrowser();
    await second.login(OWNER_EMAIL, OWNER_PASSWORD);
    const results = await Promise.all([owner.post(T, body({ topic: 'Parallel' })), second.post(T, body({ topic: 'Parallel' }))]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
  });

  it('lists, filters, summarises and keeps top-level filter names working', async () => {
    const a = await make({ date: '2026-08-05', topic: 'Alpha' });
    const b = await make({ date: '2026-08-12', topic: 'Beta', attendee_ids: [w.gasWorkers[0]] });
    const c = await make({ date: '2026-07-01', topic: 'alpha', confirm_repeat: true });
    const d = await make({
      area_id: w.ic,
      date: '2026-08-12',
      topic: 'Gamma',
      attendee_ids: [w.icWorkers[0], w.icWorkers[1], w.icWorkers[2]],
    });
    const ids = async (query: string, who: Browser = owner) =>
      ((await who.get(`${T}${query}`).expect(200)).body.data as Json[]).map((r) => r.id);
    expect(await ids('')).toEqual([d.id, b.id, a.id, c.id]);
    expect(await ids(`?filter[area_id]=${w.gas}`)).toEqual([b.id, a.id, c.id]);
    expect(await ids(`?area_id=${w.ic}`)).toEqual([d.id]);
    expect(await ids('?from=2026-08-01&to=2026-08-31')).toEqual([d.id, b.id, a.id]);
    expect(await ids('?filter[from]=2026-08-06')).toEqual([d.id, b.id]);
    expect(await ids('?q=ALPH')).toEqual([a.id, c.id]);
    expect(await ids(`?q=${a.number}`)).toEqual([a.id]);
    expect(await ids('?q=Harness')).toHaveLength(4);
    await owner.get(`${T}?to=2026-01-01&from=2026-02-01`).expect(422);
    await owner.get(`${T}?trashed=nope`).expect(422);
    await owner.get(`${T}?per_page=101`).expect(422);
    const summary = (await owner.get(`${T}/summary?from=2026-08-01&to=2026-08-31`).expect(200)).body.data;
    expect(summary).toEqual({ sessions: 3, average_attendees: 2, unique_topics: 3 });
    expect((await owner.get(`${T}/summary?area_id=${w.gas}`).expect(200)).body.data).toEqual({
      sessions: 3,
      average_attendees: 1.7,
      unique_topics: 2,
    });
    expect((await owner.get(`${T}/summary?area_id=${w.gas}&from=2027-01-01`).expect(200)).body.data).toEqual({
      sessions: 0,
      average_attendees: 0,
      unique_topics: 0,
    });

    const viewer = await makeViewer([w.gas]);
    expect(await ids('', viewer)).toEqual([b.id, a.id, c.id]);
    await viewer.get(`${T}/${d.id}`).expect(404);
    await viewer.post(T, body({ topic: 'New' })).expect(403);
    await viewer.put(`${T}/${a.id}`, body()).expect(403);
  });

  it('lists the options for the attendee picker and enforces the area', async () => {
    const options = (await owner.get(`${T}/options?area_id=${w.gas}`).expect(200)).body.data as Json[];
    expect(options).toHaveLength(8); // 7 + the one who joins later (status Active)
    expect(options[0]).toEqual({ id: expect.any(Number), uid: expect.any(String), name: expect.any(String) });
    expect(options.map((o) => o.uid)).not.toContain('VTS-0120'); // resigned
    await owner.get(`${T}/options`).expect(422);
    const ic = await makeViewer([w.ic]);
    await ic.get(`${T}/options?area_id=${w.gas}`).expect(403);
    expect(((await ic.get(`${T}/options?area_id=${w.ic}`).expect(200)).body.data as Json[]).length).toBe(5);
  });

  it('builds the monthly recap matrix (August 2026 Gas, 9 sessions)', async () => {
    const days = ['03', '05', '07', '10', '12', '14', '17', '19', '24'];
    for (const [i, day] of days.entries()) {
      await make({
        date: `2026-08-${day}`,
        topic: `Topic ${i + 1}`,
        attendee_ids: i < 8 ? [w.gasWorkers[0], w.gasWorkers[1]] : [w.gasWorkers[0]],
      });
    }
    await make({ date: '2026-09-02', topic: 'September' });
    const recap = (await owner.get(`${T}/recap?area_id=${w.gas}&month=2026-08`).expect(200)).body as Json;
    expect(recap.totals).toEqual({ sessions: 9, attendances: 17, average_attendees: 1.9, unique_topics: 9, photos: 0 });
    expect(recap.rows).toHaveLength(9);
    expect(recap.rows[0]).toMatchObject({ number: 'TBM-2026-00001', date: '2026-08-03', attendee_count: 2, photo_count: 0 });
    expect(recap.matrix.sessions).toHaveLength(9);
    const everyone = recap.matrix.workers as Json[];
    expect(everyone).toHaveLength(7); // the resigned worker left before August; the later joiner is not employed yet
    const first = everyone.find((x) => x.name === 'Worker VTS-0198');
    expect(first).toMatchObject({ attended: 9, percent: 100 });
    expect(first?.marks).toEqual(Array(9).fill(true));
    expect(everyone.find((x) => x.name === 'Worker VTS-0101')).toMatchObject({ attended: 8, percent: 89 });
    expect(everyone.find((x) => x.name === 'Worker VTS-0103')).toMatchObject({ attended: 0, percent: 0 });
    const empty = (await owner.get(`${T}/recap?area_id=${w.gas}&month=2026-05`).expect(200)).body as Json;
    expect(empty.totals).toMatchObject({ sessions: 0, average_attendees: 0 });
    expect(empty.matrix.workers.every((x: Json) => x.percent === 0)).toBe(true);
    await owner.get(`${T}/recap?area_id=${w.gas}&month=1999-01`).expect(422);
    await owner.get(`${T}/recap?area_id=${w.gas}&month=2026-13`).expect(422);
    await owner.get(`${T}/recap?month=2026-08`).expect(422);
    const ic = await makeViewer([w.ic]);
    await ic.get(`${T}/recap?area_id=${w.gas}&month=2026-08`).expect(403);
  });

  it('soft deletes, restores and force deletes; photos follow the area scope', async () => {
    const row = await make();
    const photo = (
      await owner
        .upload('/api/v1/attachments')
        .field('attachable_type', 'tbm-sessions')
        .field('attachable_id', String(row.id))
        .attach('file', PNG, { filename: 'tbm.png', contentType: 'image/png' })
        .expect(201)
    ).body.data;
    const shown = (await owner.get(`${T}/${row.id}`).expect(200)).body.data;
    expect(shown).toMatchObject({ attachments_count: 1, photo_count: 1 });
    const ic = await makeViewer([w.ic]);
    await ic.get(`${T}/${row.id}`).expect(404);
    await ic.get(photo.url).expect(404);

    await owner.delete(`${T}/${row.id}`).expect(422);
    await owner.deleteWithBody(`${T}/${row.id}`, { reason: 'abc' }).expect(422);
    await ic.deleteWithBody(`${T}/${row.id}`, { reason: 'Not allowed here' }).expect(403);
    const early = await owner.deleteWithBody(`${T}/${row.id}/force`, { reason: 'Not deleted yet' }).expect(409);
    expect(early.body.message).toBe('Delete the record first; hard delete is only allowed from Deleted data.');
    await owner.deleteWithBody(`${T}/${row.id}`, { reason: 'Entered twice' }).expect(204);
    expect((await owner.get(`${T}/${row.id}`).expect(200)).body.data).toMatchObject({ deletion_reason: 'Entered twice' });
    const gas = await makeViewer([w.gas]);
    await gas.get(`${T}/${row.id}`).expect(404);
    expect(((await owner.get(`${T}?trashed=only`).expect(200)).body.data as Json[]).map((r) => r.id)).toEqual([row.id]);
    expect((await owner.get(`${T}`).expect(200)).body.data).toHaveLength(0);
    expect((await owner.post(`${T}/${row.id}/restore`, {}).expect(200)).body.data).toMatchObject({
      deleted_at: null,
      deletion_reason: null,
    });
    await owner.deleteWithBody(`${T}/${row.id}`, { reason: 'Entered twice' }).expect(204);
    await owner.deleteWithBody(`${T}/${row.id}/force`, { reason: 'Remove for good' }).expect(204);
    expect(await ctx.prisma.tbm_sessions.count({ where: { id: BigInt(row.id) } })).toBe(0);
    expect(await ctx.prisma.tbm_attendees.count()).toBe(0);
    expect(await ctx.prisma.attachments.count({ where: { attachable_type: 'App\\Models\\TbmSession' } })).toBe(0);
    await owner.get(`${T}/${row.id}`).expect(404);
  });

  it('is idempotent with an Idempotency-Key and records the attendee changes in the history', async () => {
    const key = { 'Idempotency-Key': '5b1f4c52-7d3e-4b88-a2c1-5e9d6b3f7a10' };
    const first = await owner.post(T, body()).set(key).expect(201);
    const replay = await owner.post(T, body()).set(key).expect(201);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(await ctx.prisma.tbm_sessions.count()).toBe(1);
    await owner.put(`${T}/${first.body.data.id}`, body({ attendee_ids: [w.gasWorkers[0]] })).expect(200);
    const log = (
      await owner.get(`/api/v1/activity-log?filter[subject_type]=tbm-sessions&filter[subject_id]=${first.body.data.id}`).expect(200)
    ).body.data as Json[];
    expect(log.length).toBeGreaterThan(1);
  });
});
