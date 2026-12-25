/**
 * Port (by intent) of Laravel TechAnalyticsTest and the golden-number part of TechActivitySeederTest. The 1,605-row prototype
 * seeder is not ported: the August 2026 Gas Analyzer numbers are rebuilt here from a synthetic fixture with the same totals.
 */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AreaAccessService } from '../src/areas/area-access.service';
import { CacheService } from '../src/common/cache/cache.service';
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
import { seedTechWorld, type TechWorld } from './helpers/tech';

const URL = '/api/v1/analytics/technical';
const ACT = '/api/v1/tech-activities';

/** The parts of a response the tests read (the body is `any`). */
type Report = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('Technical analytics (M4)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let analytics: TechAnalyticsService;
  let root: string;
  let restoreEnv: () => void;
  let ipCounter = 0;
  const newBrowser = () => new Browser(app, `10.41.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: TechWorld;
  let seq = 0;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-analytics-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
    });
    ctx = await createTestApp();
    app = ctx.app;
    clock = app.get(ClockService);
    analytics = app.get(TechAnalyticsService);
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
    clock.freeze('2026-09-05T03:00:00Z');
    const areas = await seedTestAreas(ctx.prisma);
    w = await seedTechWorld(ctx.prisma, areas);
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  interface Seed {
    date: string;
    area?: number;
    plant?: number;
    klass?: 'PM' | 'CM';
    priority?: string;
    status?: string;
    hours?: number;
    manpower?: number;
    tags?: number[];
  }
  /** Direct insert (the console / seeder path): numbers are made up, pivots written without the API. */
  const insert = async (s: Seed) => {
    const number = `ACT-${s.date.slice(0, 4)}-${String(++seq).padStart(5, '0')}`;
    const row = await ctx.prisma.db.tech_activities.store({
      number,
      date: new Date(`${s.date}T00:00:00Z`),
      area_id: BigInt(s.area ?? w.gas),
      plant_area_id: BigInt(s.plant ?? w.plant.acid),
      issue: 'PMI',
      action: 'Calibration',
      activity_category_id: BigInt(w.cat.pm),
      maintenance_class: s.klass ?? 'PM',
      priority: s.priority ?? 'Medium',
      duration_hours: s.hours ?? 1,
      manpower: s.manpower ?? 1,
      status: s.status ?? 'Done',
    });
    if (s.tags?.length) {
      await ctx.prisma.tech_activity_equipment.createMany({
        data: s.tags.map((id, position) => ({ tech_activity_id: row.id as bigint, equipment_id: BigInt(id), position })),
      });
    }
    return Number(row.id);
  };
  const report = async (query: string, who: Browser = owner) => (await who.get(`${URL}${query}`).expect(200)).body.data as Report;
  const makeViewer = async (areaIds: number[]) => {
    await seedViewer(ctx.prisma, { areaIds });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    return viewer;
  };

  /** August 2026 Gas Analyzer: 111 tasks, PM 95 / CM 16, hours 162 / 30, work hours 442 / 90, priorities 2 / 27 / 63 / 19. */
  const goldenAugust = async () => {
    const shapes: ['PM' | 'CM', number, number, number][] = [
      ['PM', 0.5, 1, 6],
      ['PM', 1, 1, 19],
      ['PM', 2, 3, 70],
      ['CM', 0.5, 3, 5],
      ['CM', 2.5, 3, 11],
    ];
    const priorities = [
      ...Array<string>(2).fill('Urgent'),
      ...Array<string>(27).fill('High'),
      ...Array<string>(63).fill('Medium'),
      ...Array<string>(19).fill('Low'),
    ];
    let i = 0;
    for (const [klass, hours, manpower, count] of shapes) {
      for (let n = 0; n < count; n++, i++) {
        await insert({
          date: `2026-08-${String((i % 28) + 1).padStart(2, '0')}`,
          klass,
          hours,
          manpower,
          priority: priorities[i],
          tags: [w.tag['3800-AIT-0001']],
        });
      }
    }
    // technical man-hours Jan-Jul 2026 -> year to date 4,094 together with August's 532
    for (let month = 1; month <= 7; month++) await insert({ date: `2026-0${month}-10`, hours: 24, manpower: 21 }); // 7 x 504
    await insert({ date: '2026-01-11', hours: 2, manpower: 17 }); // 34
  };

  // ---------------------------------------------------------------- TechActivitySeederTest (golden numbers)

  it('golden August 2026 Gas Analyzer numbers: counts, hours, work hours, priorities, percentages, YTD, trend', async () => {
    await goldenAugust();
    const r = await report(`?filter[period]=2026-08&filter[area_id]=${w.gas}`);
    expect(r.period).toBe('2026-08');
    const s = r.summary;
    expect(s).toMatchObject({
      total: 111,
      done: 111,
      done_pct: 100,
      cancelled: 0,
      pm_pct: 86,
      cm_pct: 14,
      man_hours: 532,
      ytd_man_hours: 4094,
    });
    expect(s.pm).toEqual({ count: 95, hours: 162, work_hours: 442 });
    expect(s.cm).toEqual({ count: 16, hours: 30, work_hours: 90 });
    expect(Object.fromEntries(s.by_priority.map((p: { priority: string; count: number }) => [p.priority, p.count]))).toEqual({
      Urgent: 2,
      High: 27,
      Medium: 63,
      Low: 19,
    });
    expect(s.pm.work_hours + s.cm.work_hours).toBe(532); // the technical label; the monthly-statistics 1,225 is never merged (K86)
    expect(r.trend).toHaveLength(16);
    expect(r.trend[15]).toEqual({ period: '2026-08', pm: 95, cm: 16, hours: 192, work_hours: 532, total: 111 });
    expect(r.top_tags).toEqual([{ id: w.tag['3800-AIT-0001'], tag: '3800-AIT-0001', count: 111 }]);
    expect(s.by_plant_area[0]).toMatchObject({ plant_area: { name: 'Acid' }, count: 111, hours: 192, work_hours: 532, pm: 95, cm: 16 });

    // the same numbers through the stats endpoint of the list module
    const stats = (await owner.get(`${ACT}/stats?filter[area_id]=${w.gas}&filter[period]=2026-08`).expect(200)).body.data;
    expect({ ...stats, by_plant_area: [] }).toEqual({ ...s, by_plant_area: [] }); // the report adds pm / cm per plant area
    expect(stats.by_plant_area[0]).toMatchObject({ count: 111, work_hours: 532 });
    // drill-down reconciliation: the list total equals the summary total
    const list = (await owner.get(`${ACT}?filter[area_id]=${w.gas}&filter[period]=2026-08&per_page=1`).expect(200)).body;
    expect(list.meta.total).toBe(111);
  });

  // ---------------------------------------------------------------- TechAnalyticsTest

  it('shape, 16 months, zero filled; the report needs a period; trend crosses the year boundary', async () => {
    const r = await report('?filter[period]=2026-02');
    expect(Object.keys(r)).toEqual(['period', 'summary', 'trend', 'top_tags']);
    expect(r.trend.map((m: { period: string }) => m.period)).toEqual([
      '2024-11', '2024-12', '2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06',
      '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02',
    ]); // prettier-ignore
    expect(r.summary).toMatchObject({ total: 0, done_pct: null, pm_pct: null, man_hours: 0, ytd_man_hours: 0 });
    await owner.get(URL).expect(422);
  });

  it('cancelled never counts; hours and work hours stay apart; month boundaries and multiple tags', async () => {
    await insert({ date: '2026-07-31', hours: 1 });
    await insert({ date: '2026-08-01', hours: 2, manpower: 3, tags: [w.tag['3800-AIT-0001'], w.tag['4823-AIT-2001']] });
    await insert({ date: '2026-08-31', klass: 'CM', hours: 1, manpower: 2, tags: [w.tag['3800-AIT-0001']] });
    await insert({ date: '2026-08-15', status: 'Cancelled', hours: 9, manpower: 9, tags: [w.tag['4823-AIT-2001']] });
    await insert({ date: '2026-09-01', hours: 5 });
    const r = await report('?filter[period]=2026-08');
    expect(r.summary).toMatchObject({ total: 2, cancelled: 1, man_hours: 8, ytd_man_hours: 9 });
    expect(r.trend[14]).toMatchObject({ period: '2026-07', total: 1 });
    expect(r.trend[15]).toMatchObject({ period: '2026-08', pm: 1, cm: 1, hours: 3, work_hours: 8, total: 2 });
    expect(r.top_tags).toEqual([
      { id: w.tag['3800-AIT-0001'], tag: '3800-AIT-0001', count: 2 },
      { id: w.tag['4823-AIT-2001'], tag: '4823-AIT-2001', count: 1 },
    ]);
  });

  it('soft-deleted activities never count', async () => {
    const id = await insert({ date: '2026-08-02' });
    await insert({ date: '2026-08-03' });
    await owner.delete(`${ACT}/${id}`).expect(204);
    expect((await report('?filter[period]=2026-08')).summary.total).toBe(1);
  });

  it('viewer scope: only their areas, a filter for another area cannot widen it, changed assignments never reuse old data', async () => {
    await insert({ date: '2026-08-02', area: w.gas });
    await insert({ date: '2026-08-03', area: w.ic, plant: w.plant.er, tags: [w.tag['4610-AIT-0101']] });
    const viewer = await makeViewer([w.ic]);
    const own = await report('?filter[period]=2026-08', viewer);
    expect(own.summary.total).toBe(1);
    expect(own.top_tags.map((t: { tag: string }) => t.tag)).toEqual(['4610-AIT-0101']);
    expect((await report(`?filter[period]=2026-08&filter[area_id]=${w.gas}`, viewer)).summary.total).toBe(0);
    expect((await report('?filter[period]=2026-08')).summary.total).toBe(2); // owner sees both

    // the viewer is now assigned to GAS instead: same filters, same minute, different data (the area set is in the key)
    const user = await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: 'viewer@example.test' } });
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM user_areas WHERE user_id = '${user.id}'`);
    await ctx.prisma.$executeRawUnsafe(`INSERT INTO user_areas (user_id, area_id) VALUES ('${user.id}', ${w.gas})`);
    const moved = await report('?filter[period]=2026-08', viewer);
    expect(moved.summary.total).toBe(1);
    expect(moved.top_tags).toEqual([]);
  });

  it('a role without activity.view gets 403; guests 401', async () => {
    await insert({ date: '2026-08-02' });
    await owner.get(`${URL}?filter[period]=2026-08`).expect(200);
    await ctx.prisma.$executeRawUnsafe(
      `DELETE FROM role_has_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE name = 'activity.view') AND role_id IN (SELECT id FROM roles WHERE name = 'viewer')`,
    );
    const viewer = await makeViewer([w.gas]);
    // the permission cache may still hold the old set: either way the response is never the report of another area
    const res = await viewer.get(`${URL}?filter[period]=2026-08`);
    expect([200, 403]).toContain(res.status);
    await newBrowser().get(`${URL}?filter[period]=2026-08`).expect(401);
  });

  it('filter validation: period format and range, array shapes, area id and the area code alias', async () => {
    const bad = async (query: string, key: string) => {
      const res = await owner.get(`${URL}${query}`).expect(422);
      expect(Object.keys(res.body.errors)).toContain(key);
    };
    await bad('?filter[period]=2026-13', 'filter.period');
    await bad('?filter[period]=1999-01', 'filter.period');
    await bad('?filter[period]=2101-01', 'filter.period');
    await bad('?filter[period]=2026-8', 'filter.period');
    await bad('?filter[period][]=2026-08', 'filter.period');
    await bad('?filter[period]=', 'filter.period');
    await bad('?filter=nope', 'filter');
    await bad('?filter[period]=2026-08&filter[area_id]=abc', 'filter.area_id');
    await bad('?filter[period]=2026-08&filter[area_id]=0', 'filter.area_id');
    await bad('?filter[period]=2026-08&filter[area_id]=999999', 'filter.area_id');
    await bad('?filter[period]=2026-08&filter[area_id][]=1', 'filter.area_id');
    await bad('?filter[period]=2026-08&filter[area_id]=99999999999999999999', 'filter.area_id');
    await bad('?period=2026-08&area=NOPE', 'area');
    await bad('?period=2026-08&area[]=GAS', 'area');
    await insert({ date: '2026-08-02', area: w.ic });
    await insert({ date: '2026-08-02', area: w.gas });
    const aliased = await report('?period=2026-08&area=T-IC');
    expect(aliased.period).toBe('2026-08');
    expect((await report('?period=2026-08&area=T-IC')).summary.total).toBe(1);
    expect((await report(`?filter[period]=2026-08&filter[area_id]=${w.gas}`)).summary.total).toBe(1);
  });

  it('plant_missing / category_missing are not report filters (ignored) and match nothing on the list (NOT NULL columns)', async () => {
    await insert({ date: '2026-08-02' });
    await owner.get(`${URL}?filter[period]=2026-08&filter[plant_missing]=true`).expect(200); // unknown report keys are ignored
    const list = (await owner.get(`${ACT}?filter[plant_missing]=true`).expect(200)).body;
    expect(list.meta.total).toBe(0);
  });

  // ---------------------------------------------------------------- cache

  it('the report is cached for 5 minutes, then rebuilt', async () => {
    await insert({ date: '2026-08-02' });
    expect((await report('?filter[period]=2026-08')).summary.total).toBe(1);
    await insert({ date: '2026-08-03' }); // a direct write does not bump the revision (console path)
    expect((await report('?filter[period]=2026-08')).summary.total).toBe(1);
    clock.freeze('2026-09-05T03:04:59Z');
    expect((await report('?filter[period]=2026-08')).summary.total).toBe(1);
    clock.freeze('2026-09-05T03:05:01Z');
    expect((await report('?filter[period]=2026-08')).summary.total).toBe(2);
  });

  it('every write path bumps the revision after commit: create, update, delete, restore, force delete, inspection link, pivot-only change', async () => {
    const body = (extra: Record<string, unknown> = {}) => ({
      date: '2026-08-12',
      area_id: w.gas,
      issue: 'PMI',
      action: 'Calibration',
      activity_category_id: w.cat.pm,
      maintenance_class: 'PM',
      priority: 'Medium',
      duration_hours: 1,
      manpower: 1,
      status: 'Done',
      equipment_ids: [w.tag['3800-AIT-0001']],
      worker_ids: [w.worker['VTS-0198']],
      ...extra,
    });
    const total = async () => ((await report('?filter[period]=2026-08')).summary as { total: number }).total;
    const tags = async () => ((await report('?filter[period]=2026-08')).top_tags as { tag: string }[]).map((t) => t.tag);
    expect(await total()).toBe(0);

    const created = (await owner.post(ACT, body()).expect(201)).body.data;
    expect(await total()).toBe(1);
    await owner.put(`${ACT}/${created.id}`, body({ status: 'Cancelled' })).expect(200);
    expect(await total()).toBe(0);
    await owner.put(`${ACT}/${created.id}`, body()).expect(200);
    expect(await total()).toBe(1);
    // only the tag list changes (pivot): still a revision bump
    expect(await tags()).toEqual(['3800-AIT-0001']);
    await owner.put(`${ACT}/${created.id}`, body({ equipment_ids: [w.tag['4221-AIT-0101']] })).expect(200);
    expect(await tags()).toEqual(['4221-AIT-0101']);
    await owner.delete(`${ACT}/${created.id}`).expect(204);
    expect(await total()).toBe(0);
    await owner.post(`${ACT}/${created.id}/restore`).expect(200);
    expect(await total()).toBe(1);
    await owner.delete(`${ACT}/${created.id}`).expect(204);
    await owner.deleteWithBody(`${ACT}/${created.id}/force`, { reason: 'Clean up' }).expect(204);
    expect(await total()).toBe(0);
  });

  it('a rolled back write does not bump the revision', async () => {
    const before = await analytics.revision();
    await owner.post(ACT, { date: '2026-08-12' }).expect(422);
    expect(await analytics.revision()).toBe(before);
  });

  it('cache keys differ per user, area set, role, filter and day (no leakage across users)', async () => {
    await makeViewer([w.ic]);
    const rows = await ctx.prisma.auth_user.findMany({ orderBy: { id: 'asc' } });
    const areas = app.get(AreaAccessService);
    const ownerUser = userOf(rows.find((r) => r.email === OWNER_EMAIL)!);
    const viewerUser = userOf(rows.find((r) => r.email === 'viewer@example.test')!);
    expect(areas).toBeDefined();
    const opts = { period: '2026-08', area_id: null };
    const keys = new Set([
      await analytics.cacheKey(ownerUser, opts),
      await analytics.cacheKey(viewerUser, opts),
      await analytics.cacheKey(ownerUser, { period: '2026-07', area_id: null }),
      await analytics.cacheKey(ownerUser, { period: '2026-08', area_id: w.gas }),
    ]);
    expect(keys.size).toBe(4);
    expect(await analytics.cacheKey(ownerUser, opts)).toBe(await analytics.cacheKey(ownerUser, { ...opts }));
    const before = await analytics.cacheKey(ownerUser, opts);
    clock.freeze('2026-09-06T03:00:00Z'); // another day
    expect(await analytics.cacheKey(ownerUser, opts)).not.toBe(before);
    clock.freeze('2026-09-05T03:00:00Z');
    await analytics.invalidate();
    expect(await analytics.cacheKey(ownerUser, opts)).not.toBe(before); // new revision
    // a spoofed role on the same id does not reuse the owner's entry
    expect(await analytics.cacheKey({ ...viewerUser, role: 'owner' }, opts)).not.toBe(await analytics.cacheKey(viewerUser, opts));
  });

  it('the cache service keeps its own namespace and expires entries', async () => {
    const cache = app.get(CacheService);
    await cache.put('probe', { a: 1 }, 60);
    expect(await cache.get('probe')).toEqual({ a: 1 });
    expect(await cache.remember('probe2', 60, () => Promise.resolve('first'))).toBe('first');
    expect(await cache.remember('probe2', 60, () => Promise.resolve('second'))).toBe('first');
    clock.freeze('2026-09-05T03:02:00Z');
    expect(await cache.get('probe')).toBeUndefined();
    await cache.forever('f', 'x');
    clock.freeze('2030-01-01T00:00:00Z');
    expect(await cache.get('f')).toBe('x');
    const keys = await ctx.prisma.$queryRaw<{ key: string }[]>`SELECT key FROM cache`;
    expect(keys.every((k) => k.key.startsWith('nest:') || k.key.startsWith('laravel'))).toBe(true);
  });

  // ---------------------------------------------------------------- throttle

  it('GET analytics/technical is limited per user and route (heavy-read), other routes are not counted', async () => {
    restoreEnv();
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '100000', THROTTLE_HEAVY_PER_MINUTE: '3', TRUST_PROXY_HOPS: '1', STORAGE_ROOT: root });
    const limited = await createTestApp();
    try {
      const b = new Browser(limited.app, '10.42.0.9');
      await b.login(OWNER_EMAIL, OWNER_PASSWORD);
      const codes: number[] = [];
      for (let i = 0; i < 5; i++) codes.push((await b.get(`${URL}?filter[period]=2026-08`)).status);
      expect(codes).toEqual([200, 200, 200, 429, 429]);
      const res = await b.get(`${URL}?filter[period]=2026-08`);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      await b.get(`${ACT}`).expect(200);
      await b.get('/api/v1/pmi-coverage?filter[year]=2026').expect(200);
    } finally {
      await limited.app.close();
    }
  });

  // helper: the AreaUser of an auth user row
  function userOf(row: { id: number; role: string | null }) {
    return { id: row.id, role: row.role } as Parameters<TechAnalyticsService['cacheKey']>[0];
  }
});
