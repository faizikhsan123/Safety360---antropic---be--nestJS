/* eslint-disable @typescript-eslint/no-unsafe-return -- response bodies are untyped JSON */
/**
 * Port (by intent) of Laravel DashboardSummaryTest, DashboardChartsTest and DashboardPermissionTest (Phase 18). The August 2026 Gas
 * reference seeders are not ported: the numbers are rebuilt here from a small synthetic fixture with the same shape.
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionsService } from '../src/auth/permissions.service';
import { ClockService } from '../src/common/clock/clock.service';
import { TechAnalyticsService } from '../src/tech-activities/tech-analytics.service';
import { DashboardService } from '../src/dashboard/dashboard.service';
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

const SUMMARY = '/api/v1/dashboard/summary';
const TECH = '/api/v1/dashboard/charts/technical';
const SAFETY = '/api/v1/dashboard/charts/safety';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Dashboard (M9)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.91.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PeopleWorld;
  let plant: bigint;
  let category: bigint;
  let seq = 0;
  let queries = 0;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-dashboard-'));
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
    (ctx.prisma as unknown as { $on(event: string, cb: () => void): void }).$on('query', () => (queries += 1));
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
    seq = 0;
    clock.freeze('2026-10-21T03:00:00Z'); // Wednesday 21 Oct 2026, 10:00 Jakarta
    w = await seedPeopleWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    plant = (await ctx.prisma.db.plant_areas.store({ name: 'Acid', sort_order: 1 })).id as bigint;
    category = (await ctx.prisma.db.activity_categories.store({ name: 'Preventive Maintenance' })).id as bigint;
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(async () => {
    clock.unfreeze();
    await app.get(PermissionsService).sync(); // undo any permission edit of a test
  });

  const makeViewer = async (areaIds: number[], email = 'viewer@example.test') => {
    await seedViewer(ctx.prisma, { areaIds, email });
    const viewer = newBrowser();
    await viewer.login(email, VIEWER_PASSWORD);
    return viewer;
  };
  const q = (start?: string, end?: string, area?: number) =>
    [start ? `start=${start}` : '', end ? `end=${end}` : '', area ? `filter[area_id]=${area}` : ''].filter(Boolean).join('&');
  const get = async (who: Browser, url: string, start?: string, end?: string, area?: number): Promise<Json> =>
    (await who.get(`${url}?${q(start, end, area)}`).expect(200)).body.data;
  const summary = (start = '2026-08-01', end = '2026-08-31', area?: number, who = owner) => get(who, SUMMARY, start, end, area);

  const task = async (date: string, klass: 'PM' | 'CM' = 'PM', status = 'Done', area = w.gas) => {
    await ctx.prisma.db.tech_activities.store({
      number: `ACT-2026-${String(++seq).padStart(5, '0')}`,
      date: new Date(`${date}T00:00:00Z`),
      area_id: BigInt(area),
      plant_area_id: plant,
      issue: 'PMI',
      action: 'Calibration',
      activity_category_id: category,
      maintenance_class: klass,
      priority: 'Medium',
      duration_hours: 1,
      manpower: 1,
      status,
    });
  };
  const incident = async (type: string, date: string, area = w.gas) =>
    owner
      .post('/api/v1/incidents', {
        area_id: area,
        date,
        time: '09:30',
        incident_type_id: w.type[type],
        severity: 'Minor',
        location: 'Shelter',
        description: 'Reported event',
        immediate_action: 'None',
        lost_workdays: 0,
        worker_ids: [],
      })
      .expect(201);
  const hours = (area: number, period: string, manHours: number) =>
    ctx.prisma.db.safety_stats.store({ area_id: BigInt(area), period, man_hours: manHours });
  const session = (date: string, topic: string, area = w.gas) =>
    ctx.prisma.db.tbm_sessions.store({
      number: `TBM-2026-${String(++seq).padStart(5, '0')}`,
      date: new Date(`${date}T00:00:00Z`),
      area_id: BigInt(area),
      topic,
      facilitator: 'Faiz',
    });
  const dropPermission = async (role: string, permission: string) => {
    await ctx.prisma.role_has_permissions.deleteMany({ where: { roles: { name: role }, permissions: { name: permission } } });
    Object.assign(app.get(PermissionsService), { cache: null });
  };

  /** August 2026 Gas, small: 4 tasks (PM 3 / CM 1), hours 1,225 (+ July 635), 2 TBM sessions. I&C has its own rows. */
  const seedAugust = async () => {
    for (const [date, klass] of [
      ['2026-08-03', 'PM'],
      ['2026-08-10', 'PM'],
      ['2026-08-31', 'PM'],
      ['2026-08-15', 'CM'],
    ] as const)
      await task(date, klass);
    await task('2026-08-20', 'PM', 'Cancelled'); // never counted
    await task('2026-09-01', 'PM'); // outside the range
    await task('2026-08-05', 'CM', 'Done', w.ic);
    await hours(w.gas, '2026-07', 635);
    await hours(w.gas, '2026-08', 1225);
    await hours(w.ic, '2026-08', 681);
    await session('2026-08-05', 'Working at height');
    await session('2026-08-12', 'Hot work');
    await session('2026-07-20', 'Housekeeping');
    await session('2026-08-06', 'IC topic', w.ic);
  };

  describe('permission (DashboardPermissionTest)', () => {
    it('a freshly seeded owner and viewer both pass dashboard.view', async () => {
      const viewer = await makeViewer([w.gas]);
      await owner.get(SUMMARY).expect(200);
      await viewer.get(SUMMARY).expect(200);
    });

    it('is 401 without a session and 403 without dashboard.view', async () => {
      await newBrowser().get(SUMMARY).expect(401);
      await newBrowser().get(TECH).expect(401);
      await newBrowser().get(SAFETY).expect(401);
      const viewer = await makeViewer([w.gas]);
      await dropPermission('viewer', 'dashboard.view');
      await viewer.get(SUMMARY).expect(403);
      await viewer.get(TECH).expect(403);
      await viewer.get(SAFETY).expect(403);
    });
  });

  describe('summary (DashboardSummaryTest)', () => {
    it('shows the August Gas numbers for the owner, in the fixed tile order', async () => {
      await seedAugust();
      const d = await summary('2026-08-01', '2026-08-31', w.gas);
      const k = d.kpis;
      expect(Object.keys(k)).toEqual([
        'manpower',
        'work_man_hours',
        'ppe_compliance',
        'training',
        'tasks',
        'inspections',
        'incidents',
        'tbm',
      ]);
      expect([k.tasks.value, k.tasks.pm, k.tasks.cm, k.tasks.pm_pct, k.tasks.cm_pct, k.tasks.achievement_pct]).toEqual([
        4, 3, 1, 75, 25, 100,
      ]);
      expect(k.work_man_hours).toMatchObject({ value: 1225, previous: 635, delta: 590, label: 'Total work man-hours', not_entered: false });
      expect(k.work_man_hours.ytd).toBe(1860); // July + August
      expect(JSON.stringify(k.work_man_hours)).not.toContain('532');
      expect([k.manpower.actual, k.manpower.plan, Math.round(k.manpower.percent)]).toEqual([7, 9, 78]);
      expect(k.tbm.value).toBe(2);
    });

    it('each tile equals its own module endpoint', async () => {
      await seedAugust();
      const gas = w.gas;
      const k = (await summary('2026-08-01', '2026-08-31', gas)).kpis;
      const read = async (url: string): Promise<Json> => (await owner.get(url).expect(200)).body.data;
      const tech = (await read(`/api/v1/analytics/technical?filter[period]=2026-08&filter[area_id]=${gas}`)).summary;
      expect([k.tasks.value, k.tasks.pm, k.tasks.cm, k.tasks.achievement_pct]).toEqual([
        tech.total,
        tech.pm.count,
        tech.cm.count,
        tech.done_pct,
      ]);
      const stat = (await read(`/api/v1/safety-statistics?filter[period]=2026-08&filter[area_id]=${gas}`)).selected;
      expect([
        k.manpower.actual,
        k.manpower.plan,
        k.work_man_hours.value,
        k.work_man_hours.ytd,
        k.incidents.fr,
        k.incidents.sr,
        k.incidents.value,
      ]).toEqual([stat.manpower, stat.plan, stat.man_hours, stat.ytd_hours, stat.fr, stat.sr, stat.incidents]);
      const tbm = await read(`/api/v1/tbm-sessions/summary?filter[from]=2026-08-01&filter[to]=2026-08-31&filter[area_id]=${gas}`);
      expect([k.tbm.value, k.tbm.average_attendees]).toEqual([tbm.sessions, tbm.average_attendees]);
      const training = (await read(`/api/v1/training/compliance?filter[area_id]=${gas}`)).overall;
      expect([k.training.required, k.training.fulfilled, k.training.value]).toEqual([
        training.required,
        training.fulfilled,
        training.percent,
      ]);
      const ppe = await read(`/api/v1/ppe-observations/stats?filter[period]=2026-08&filter[area_id]=${gas}`);
      expect([k.ppe_compliance.value, k.ppe_compliance.observations]).toEqual([ppe.compliance_pct, ppe.total]);
      const wi = await read(`/api/v1/inspections/stats?filter[period]=2026-08&filter[area_id]=${gas}`);
      expect([k.inspections.value, k.inspections.covered, k.inspections.workdays]).toEqual([wi.coverage_pct, wi.covered, wi.workdays]);
      const inc = await read(`/api/v1/incidents/summary?filter[period]=2026-08&filter[area_id]=${gas}`);
      expect([k.incidents.year, k.incidents.open]).toEqual([inc.year, inc.open]);
    });

    it('compares with the equally long range before and gives the meta', async () => {
      await seedAugust();
      const d = await summary('2026-08-01', '2026-08-31', w.gas);
      expect([d.meta.start, d.meta.end, d.meta.previous_start, d.meta.previous_end, d.meta.days]).toEqual([
        '2026-08-01',
        '2026-08-31',
        '2026-07-01',
        '2026-07-31',
        31,
      ]);
      expect(d.meta).toMatchObject({ timezone: 'Asia/Jakarta', reminders_period: '2026-10', area: { code: 'T-GAS' } });
      expect(d.meta.generated_at).toBe('2026-10-21T10:00:00+07:00');
      expect(d.kpis.tbm.previous).toBe(1); // the 20 Jul session
      expect(d.kpis.tbm.delta).toBe(1);
      expect(d.kpis.tasks.previous).toBeNull(); // no tasks in July: null, never 0
    });

    it('owner all-areas is the sum of the areas', async () => {
      await seedAugust();
      const all = (await summary()).kpis;
      const gas = (await summary('2026-08-01', '2026-08-31', w.gas)).kpis;
      const ic = (await summary('2026-08-01', '2026-08-31', w.ic)).kpis;
      expect(all.tasks.value).toBe(gas.tasks.value + ic.tasks.value);
      expect(all.manpower.actual).toBe(gas.manpower.actual + ic.manpower.actual);
      expect(all.manpower.plan).toBe(gas.manpower.plan + ic.manpower.plan);
      expect(all.work_man_hours.value).toBe(gas.work_man_hours.value + ic.work_man_hours.value);
      expect(all.tbm.value).toBe(gas.tbm.value + ic.tbm.value);
    });

    it('a Gas-only viewer never sees I&C (all areas = Gas; the I&C filter is 403; no I&C example leaks)', async () => {
      await seedAugust();
      const viewer = await makeViewer([w.gas]);
      const mine = await summary('2026-08-01', '2026-08-31', undefined, viewer);
      const gas = await summary('2026-08-01', '2026-08-31', w.gas);
      const strip = (kpis: Json) =>
        Object.fromEntries(Object.entries(kpis).map(([key, tile]) => [key, { ...(tile as Json), link: undefined }]));
      expect(strip(mine.kpis)).toEqual(strip(gas.kpis));
      expect(mine.kpis.tasks.value).toBe(4);
      await viewer.get(`${SUMMARY}?${q('2026-08-01', '2026-08-31', w.ic)}`).expect(403);
      await viewer.get(`${TECH}?${q('2026-08-01', '2026-08-31', w.ic)}`).expect(403);
      await viewer.get(`${SAFETY}?${q('2026-08-01', '2026-08-31', w.ic)}`).expect(403);
      expect(JSON.stringify(mine.attention)).not.toContain('I&C test');
    });

    it('a month without hours is "not entered", never zero', async () => {
      await seedAugust();
      await ctx.prisma.safety_stats.deleteMany({ where: { area_id: BigInt(w.gas), period: '2026-08' } });
      const k = (await summary('2026-08-01', '2026-08-31', w.gas)).kpis;
      expect(k.work_man_hours.value).toBeNull();
      expect(k.work_man_hours.not_entered).toBe(true);
      expect(k.work_man_hours.delta).toBeNull();
      expect(k.incidents.fr).toBeNull();
      expect(k.incidents.sr).toBeNull();
    });

    it('omits a section the role may not view', async () => {
      await seedAugust();
      const viewer = await makeViewer([w.gas]);
      for (const p of ['tbm.view', 'training.view', 'ppe.view']) await dropPermission('viewer', p);
      const d = await summary('2026-08-01', '2026-08-31', w.gas, viewer);
      expect(d.kpis.tbm).toBeUndefined();
      expect(d.kpis.training).toBeUndefined();
      expect(d.kpis.ppe_compliance).toBeUndefined();
      expect(d.kpis.tasks).toBeDefined();
      for (const row of d.attention) expect(row.code).not.toMatch(/^(training_|ppe_)/);
    });

    it('validates the filters like the Laravel FormRequest', async () => {
      const bad = async (query: string, field: string) => {
        const res = await owner.get(`${SUMMARY}?${query}`).expect(422);
        expect(Object.keys(res.body.errors)).toContain(field);
        return res.body.errors as Json;
      };
      await bad('filter[area_id]=999999', 'filter.area_id');
      await bad('start=2026-08-31&end=2026-08-01', 'end');
      await bad('start=2026-10-01&end=2026-10-22', 'end'); // future end (today is 21 Oct)
      await bad('start=2025-10-20&end=2026-10-21', 'end'); // 367 days
      await owner.get(`${SUMMARY}?start=2025-10-21&end=2026-10-21`).expect(200); // 366 days
      expect((await bad('start=2026-08-01', 'end')).end).toEqual(['Send both start and end, or neither.']);
      expect((await bad('end=2026-08-31', 'start')).start).toEqual(['Send both start and end, or neither.']);
      await bad('start=08-01-2026&end=2026-08-31', 'start');
      await owner.get(`${SUMMARY}?start=2026-02-30&end=2026-03-01`).expect(422);
      expect((await bad('start=2025-10-20&end=2026-10-21', 'end')).end).toEqual(['The date range can be at most 366 days.']);
      const dflt = (await owner.get(SUMMARY).expect(200)).body.data.meta;
      expect([dflt.start, dflt.end, dflt.previous_start, dflt.previous_end, dflt.days]).toEqual([
        '2026-10-01',
        '2026-10-21',
        '2026-09-10',
        '2026-09-30',
        21,
      ]);
    });

    it('counts daily tiles exactly per day and the incident tile per month touched (Laravel semantics kept)', async () => {
      await seedAugust();
      await incident('Near miss', '2026-08-31');
      await incident('Near miss', '2026-09-01');
      const one = (await summary('2026-08-05', '2026-08-05', w.gas)).kpis;
      expect(one.tbm.value).toBe(1);
      expect(one.tbm.basis).toEqual({ type: 'daily' });
      expect(one.tasks.value).toBe(0);
      const edge = (await summary('2026-08-12', '2026-08-31', w.gas)).kpis;
      expect(edge.tbm.value).toBe(1);
      expect(edge.tasks.value).toBe(2); // 15 CM and 31 PM; 3 and 10 Aug are before the start
      expect(edge.incidents.basis).toEqual({ type: 'monthly', from: '2026-08', to: '2026-08', exact: false });
      expect(edge.incidents.value).toBe(1); // whole August, not only 12-31 Aug
      const mid = (await summary('2026-08-10', '2026-09-05', w.gas)).kpis;
      expect(mid.incidents.basis).toEqual({ type: 'monthly', from: '2026-08', to: '2026-09', exact: false });
      expect(mid.incidents.value).toBe(2);
      expect(mid.manpower.basis.to).toBe('2026-09');
    });

    it('says when a link is approximate', async () => {
      await seedAugust();
      const dflt = (await owner.get(SUMMARY).expect(200)).body.data.kpis;
      expect(dflt.tasks.link.approximate).toBe(false); // month to date equals the month page
      expect(dflt.manpower.basis.exact).toBe(false);
      const k = (await summary('2026-08-05', '2026-09-03', w.gas)).kpis;
      expect(k.tasks.link).toMatchObject({ period: '2026-09', approximate: true, area_id: w.gas });
      expect(k.tbm.link).toMatchObject({ to: '/tbm/sessions', start: '2026-08-05', end: '2026-09-03', approximate: false });
      expect(k.incidents.link.period).toBeUndefined();
      expect(k.training.link.start).toBeUndefined();
      expect(k.tasks.link.query).toEqual({});
    });
  });

  describe('needs attention', () => {
    const codes = async (area?: number) =>
      (await owner.get(`${SUMMARY}?${q('2026-08-01', '2026-08-31', area)}`).expect(200)).body.data.attention as Json[];

    it('lists red rows first, with at most 3 examples, and only counts above zero', async () => {
      await incident('Near miss', '2026-08-10'); // Reported = open
      const rows = await codes(w.gas);
      const open = rows.find((r) => r.code === 'incidents_open');
      expect(open).toMatchObject({ severity: 'red', count: 1, label: 'Open incidents' });
      expect(open!.examples[0]).toMatch(/^INC-2026-\d+ Near miss$/);
      const firstAmber = rows.findIndex((r) => r.severity === 'amber');
      if (firstAmber >= 0) expect(rows.slice(firstAmber).every((r) => r.severity === 'amber')).toBe(true);
      for (const r of rows) {
        expect(r.count).toBeGreaterThan(0);
        expect(r.examples.length).toBeLessThanOrEqual(3);
        expect(r.link.to).toBeDefined();
      }
    });

    it('shows the monthly reminders only in the last 7 days and describes the current month, not the range', async () => {
      const has = async (code: string) => (await codes()).some((r) => r.code === code);
      expect(await has('hours_not_entered')).toBe(false); // 21 Oct: 10 days left
      clock.freeze('2026-10-24T03:00:00Z'); // 7 days left: still outside
      expect(await has('hours_not_entered')).toBe(false);
      clock.freeze('2026-10-25T03:00:00Z'); // the 25th to the 31st
      const row = (await codes()).find((r) => r.code === 'hours_not_entered')!;
      expect(row.count).toBe(2);
      expect(row.link).toMatchObject({ period: '2026-10', approximate: false });
      await hours(w.gas, '2026-10', 100);
      await hours(w.ic, '2026-10', 100);
      await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:dashboard:%'`); // like the 90 s TTL
      expect(await has('hours_not_entered')).toBe(false);
    });

    it('the PPE inspection reminder is for the last 14 days', async () => {
      clock.freeze('2026-10-17T03:00:00Z'); // 14 days left
      expect((await codes()).some((r) => r.code === 'ppe_inspection_pending')).toBe(false);
      clock.freeze('2026-10-18T03:00:00Z'); // 13 days left
      const row = (await codes()).find((r) => r.code === 'ppe_inspection_pending')!;
      expect(row.count).toBe(2);
      expect(row.examples).toEqual(['Gas test', 'I&C test']); // areas are ordered by code: T-GAS, T-IC
    });

    it("today's daily inspection row is for weekdays only and needs a published template", async () => {
      await ctx.prisma.checklist_templates.create({
        data: { name: 'Daily', version: 1, status: 'Published', area_id: BigInt(w.gas), created_at: new Date(), updated_at: new Date() },
      });
      const row = (await codes()).find((r) => r.code === 'inspection_missing_today')!;
      expect(row).toMatchObject({ count: 1, examples: ['Gas test'] });
      clock.freeze('2026-10-24T03:00:00Z'); // Saturday
      expect((await codes()).some((r) => r.code === 'inspection_missing_today')).toBe(false);
    });
  });

  describe('cache', () => {
    it('keys differ per user, area set, range and area filter; a revision bump changes them', async () => {
      const viewer = await makeViewer([w.gas]);
      const other = await makeViewer([w.gas], 'other@example.test');
      void viewer;
      void other;
      const users = await ctx.prisma.auth_user.findMany({ orderBy: { id: 'asc' } });
      const [ownerRow, viewerRow, otherRow] = users.map((u) => ({ id: Number(u.id), role: u.role }));
      const service = app.get(DashboardService);
      const key = (u: { id: number; role: string | null }, start = '2026-08-01', area: number | null = null, end = '2026-08-31') =>
        service.cacheKey(u, start, end, area);
      expect(await key(ownerRow)).toBe(await key(ownerRow));
      const keys = [
        await key(ownerRow),
        await key(viewerRow),
        await key(otherRow),
        await key(ownerRow, '2026-07-01'),
        await key(ownerRow, '2026-08-01', w.gas),
        await key(ownerRow, '2026-08-01', w.ic),
        await key(ownerRow, '2026-08-01', null, '2026-08-30'),
      ];
      expect(new Set(keys).size).toBe(7);
      const before = await key(viewerRow);
      await ctx.prisma.user_areas.deleteMany({ where: { user_id: BigInt(viewerRow.id) } });
      await ctx.prisma.user_areas.create({ data: { user_id: BigInt(viewerRow.id), area_id: BigInt(w.ic) } });
      const fresh = { ...viewerRow }; // a new request object: the area ids are read again
      expect(await key(fresh)).not.toBe(before);
      await service.invalidate();
      expect(await key(ownerRow)).not.toBe(keys[0]);
    });

    it('serves a repeated request from the cache for a short time, until the revision changes or it expires', async () => {
      await seedAugust();
      const first = await summary('2026-08-01', '2026-08-31', w.gas);
      await ctx.prisma.safety_stats.deleteMany({ where: { area_id: BigInt(w.gas), period: '2026-08' } });
      expect((await summary('2026-08-01', '2026-08-31', w.gas)).kpis.work_man_hours.value).toBe(first.kpis.work_man_hours.value);
      await app.get(DashboardService).invalidate();
      expect((await summary('2026-08-01', '2026-08-31', w.gas)).kpis.work_man_hours.value).toBeNull();
      // 90 seconds later the entry has expired too
      await hours(w.gas, '2026-08', 10);
      const stale = (await summary('2026-08-01', '2026-08-31', w.gas)).kpis.work_man_hours.value;
      expect(stale).toBeNull();
      clock.freeze('2026-10-21T03:01:31Z');
      expect((await summary('2026-08-01', '2026-08-31', w.gas)).kpis.work_man_hours.value).toBe(10);
    });

    it('two ranges never share an entry', async () => {
      await seedAugust();
      const a = await summary('2026-08-01', '2026-08-31', w.gas);
      const b = await summary('2026-08-01', '2026-08-15', w.gas);
      expect([a.meta.days, b.meta.days]).toEqual([31, 15]);
      expect(a.kpis.tasks.value).not.toBe(b.kpis.tasks.value);
    });

    it('a technical activity write refreshes the charts through the analytics revision', async () => {
      await task('2026-08-03');
      const a = await get(owner, TECH, '2026-08-01', '2026-08-31');
      await task('2026-08-04');
      expect((await get(owner, TECH, '2026-08-01', '2026-08-31')).split.total).toBe(a.split.total); // still cached
      await app.get(TechAnalyticsService).invalidate(); // what every technical activity write does after commit
      expect((await get(owner, TECH, '2026-08-01', '2026-08-31')).split.total).toBe(2);
    });
  });

  describe('charts (DashboardChartsTest)', () => {
    it('technical: range boundaries, zero fill and the PM / CM split', async () => {
      await task('2026-03-01');
      await task('2026-03-02');
      await task('2026-03-02', 'CM');
      await task('2026-03-10', 'CM');
      await task('2026-03-11', 'CM');
      await task('2026-03-05', 'PM', 'Cancelled');
      const d = await get(owner, TECH, '2026-03-02', '2026-03-10');
      expect(d.bucket).toBe('day');
      expect(d.trend).toHaveLength(9);
      expect([d.trend[0].period, d.trend[8].period]).toEqual(['2026-03-02', '2026-03-10']);
      expect(d.trend[0]).toEqual({ period: '2026-03-02', label: '02 Mar', start: '2026-03-02', end: '2026-03-02', pm: 1, cm: 1, total: 2 });
      expect([d.trend[4].pm, d.trend[4].cm, d.trend[4].total]).toEqual([0, 0, 0]);
      expect([d.split.pm, d.split.cm, d.split.total]).toEqual([1, 2, 3]);
      expect(d.trend.reduce((s: number, b: Json) => s + b.total, 0)).toBe(3);
      expect(d.meta).toMatchObject({ start: '2026-03-02', end: '2026-03-10', days: 9, area: null, timezone: 'Asia/Jakarta' });
      const one = await get(owner, TECH, '2026-03-02', '2026-03-02');
      expect([one.split.pm, one.split.cm, one.trend.length]).toEqual([1, 1, 1]);
    });

    it('technical: bucket is day up to 31 days, week up to 120 and month beyond; weeks start on Monday and clip', async () => {
      const end = '2026-10-21';
      const startFor = (days: number) => new Date(Date.parse(`${end}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
      expect((await get(owner, TECH, startFor(31), end)).bucket).toBe('day');
      expect((await get(owner, TECH, startFor(31), end)).trend).toHaveLength(31);
      expect((await get(owner, TECH, startFor(32), end)).bucket).toBe('week');
      const week = await get(owner, TECH, startFor(120), end);
      expect(week.bucket).toBe('week');
      expect((await get(owner, TECH, startFor(121), end)).bucket).toBe('month');
      for (const b of week.trend) expect(new Date(`${b.period}T00:00:00Z`).getUTCDay()).toBe(1);
      expect([week.trend[0].start, week.trend.at(-1).end]).toEqual([startFor(120), end]);
      const month = await get(owner, TECH, '2026-05-15', '2026-10-21');
      expect(month.trend.map((b: Json) => b.period)).toEqual(['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10']);
      expect([month.trend[0].start, month.trend[0].end, month.trend[0].label]).toEqual(['2026-05-15', '2026-05-31', 'May 2026']);
    });

    it('technical: the split equals the trend sum and the summary tasks tile', async () => {
      await seedAugust();
      for (const [start, end] of [
        ['2026-08-01', '2026-08-31'],
        ['2026-08-10', '2026-08-20'],
        ['2026-06-01', '2026-10-21'],
      ]) {
        for (const area of [undefined, w.gas, w.ic]) {
          const charts = await get(owner, TECH, start, end, area);
          const tile = (await summary(start, end, area)).kpis.tasks;
          const ctxText = `${start}..${end} ${area ?? 'all'}`;
          expect([ctxText, tile.value]).toEqual([ctxText, charts.split.total]);
          expect([tile.pm, tile.cm, tile.pm_pct, tile.cm_pct, tile.done, tile.achievement_pct]).toEqual([
            charts.split.pm,
            charts.split.cm,
            charts.split.pm_pct,
            charts.split.cm_pct,
            charts.split.done,
            charts.split.achievement_pct,
          ]);
          const sum = (key: string) => charts.trend.reduce((s: number, b: Json) => s + b[key], 0);
          expect([sum('pm'), sum('cm'), sum('total')]).toEqual([charts.split.pm, charts.split.cm, charts.split.total]);
        }
      }
    });

    it('safety: six types by incident date with exact boundaries; deleted incidents do not count', async () => {
      await incident('Near miss', '2026-04-30');
      await incident('Near miss', '2026-05-01');
      await incident('Near miss', '2026-05-01');
      await incident('First Aid', '2026-05-15');
      await incident('Violation against Contractor Workers', '2026-05-20');
      await incident('Fatality', '2026-05-21');
      const d = await get(owner, SAFETY, '2026-05-01', '2026-05-20');
      expect(d.basis).toEqual({ type: 'daily' });
      expect(d.incident_types.map((t: Json) => t.key)).toEqual([
        'fatality',
        'near_miss',
        'medical_treatment',
        'first_aid',
        'property_damage',
        'violation',
      ]);
      expect(d.incident_types.map((t: Json) => t.count)).toEqual([0, 2, 0, 1, 0, 1]);
      expect(d.incident_types[1]).toEqual({ key: 'near_miss', label: 'Near miss', count: 2 });
      expect((await get(owner, SAFETY, '2026-04-30', '2026-05-01')).incident_types.map((t: Json) => t.count)).toEqual([0, 3, 0, 0, 0, 0]);
      const ids = (await ctx.prisma.incidents.findMany({ where: { date: new Date('2026-05-15T00:00:00Z') } })).map((i) => i.id);
      await ctx.prisma.incidents.updateMany({ where: { id: { in: ids } }, data: { deleted_at: new Date() } });
      await app.get(DashboardService).invalidate();
      expect((await get(owner, SAFETY, '2026-05-01', '2026-05-20')).incident_types[3].count).toBe(0);
    });

    it('safety equals the monthly statistics chart for whole months', async () => {
      await seedAugust();
      await incident('Near miss', '2026-08-02');
      await incident('First Aid', '2026-08-09', w.ic);
      for (const area of [undefined, w.gas, w.ic]) {
        const stat = (
          await owner
            .get(
              `/api/v1/safety-statistics?filter[start_date]=2026-08-01&filter[end_date]=2026-08-31${area ? `&filter[area_id]=${area}` : ''}`,
            )
            .expect(200)
        ).body.data.charts.incident_types;
        expect((await get(owner, SAFETY, '2026-08-01', '2026-08-31', area)).incident_types).toEqual(stat);
      }
    });

    it('leaves a section out (only meta) without the module permission', async () => {
      const viewer = await makeViewer([w.gas]);
      await dropPermission('viewer', 'activity.view');
      expect(Object.keys(await get(viewer, TECH, '2026-08-01', '2026-08-31'))).toEqual(['meta']);
      expect((await get(viewer, SAFETY, '2026-08-01', '2026-08-31')).incident_types).toBeDefined();
      await app.get(PermissionsService).sync();
      await dropPermission('viewer', 'incident.view');
      expect(Object.keys(await get(viewer, SAFETY, '2026-08-01', '2026-08-31'))).toEqual(['meta']);
      expect((await get(viewer, TECH, '2026-08-01', '2026-08-31')).trend).toBeDefined();
    });

    it('a Gas viewer sees Gas only', async () => {
      await seedAugust();
      const viewer = await makeViewer([w.gas]);
      const gas = await get(owner, TECH, '2026-08-01', '2026-08-31', w.gas);
      const ic = await get(owner, TECH, '2026-08-01', '2026-08-31', w.ic);
      expect(ic.split.total).toBeGreaterThan(0);
      expect((await get(viewer, TECH, '2026-08-01', '2026-08-31')).split).toEqual(gas.split);
    });

    it('validates like the summary and defaults to the month so far', async () => {
      for (const url of [TECH, SAFETY]) {
        await owner.get(`${url}?filter[area_id]=999999`).expect(422);
        await owner.get(`${url}?start=2026-08-31&end=2026-08-01`).expect(422);
        await owner.get(`${url}?start=2026-10-01&end=2026-10-22`).expect(422);
        await owner.get(`${url}?start=2025-10-20&end=2026-10-21`).expect(422);
        await owner.get(`${url}?start=2025-10-21&end=2026-10-21`).expect(200);
        await owner.get(`${url}?start=2026-08-01`).expect(422);
        await owner.get(`${url}?start=08-01-2026&end=2026-08-31`).expect(422);
      }
      const t = (await owner.get(TECH).expect(200)).body.data;
      expect([t.meta.start, t.meta.end, t.bucket]).toEqual(['2026-10-01', '2026-10-21', 'day']);
      expect((await owner.get(SAFETY).expect(200)).body.data.meta.days).toBe(21);
    });
  });

  describe('query count (the Laravel caps)', () => {
    it('summary stays within 65 queries and every chart within 12 (cold cache)', async () => {
      await seedAugust();
      const viewer = await makeViewer([w.gas]);
      const count = async (who: Browser, url: string, start: string, end: string, area?: number): Promise<number> => {
        await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:dashboard:%'`);
        const before = queries;
        await get(who, url, start, end, area);
        return queries - before;
      };
      // the last week of the month shows every reminder row (worst case)
      clock.freeze('2026-10-28T03:00:00Z');
      const counts = {
        owner: await count(owner, SUMMARY, '2026-08-01', '2026-10-28'),
        viewer: await count(viewer, SUMMARY, '2026-08-01', '2026-10-28', w.gas),
        techWeek: await count(owner, TECH, '2026-08-01', '2026-10-21'),
        techMonth: await count(owner, TECH, '2026-01-01', '2026-10-21'),
        safety: await count(owner, SAFETY, '2026-01-01', '2026-10-21'),
      };
      process.stderr.write(`\ndashboard query counts (cold cache): ${JSON.stringify(counts)}\n`);
      expect(counts.owner).toBeLessThanOrEqual(65);
      expect(counts.viewer).toBeLessThanOrEqual(65);
      for (const key of ['techWeek', 'techMonth', 'safety'] as const) expect(counts[key]).toBeLessThanOrEqual(12);
    });
  });
});
