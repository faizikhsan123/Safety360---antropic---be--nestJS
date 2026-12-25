/**
 * Port (by intent) of the PPE parts of Laravel Phase14cSecurityTest: heavy-read and create limiters, idempotency replay /
 * uuid / scope / rejected-not-stored for PPE Out and In, a viewer with a key. Mapping: docs/PARITY.md "PPE (M6)".
 */
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
import { seedPpeWorld, type PpeWorld } from './helpers/ppe';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('PPE security: throttles and idempotency (M6)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let clock: ClockService;
  let restoreEnv: () => void;
  let ipCounter = 0;
  let testNo = 0;
  const newBrowser = () => new Browser(app, `10.63.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`);
  let owner: Browser;
  let w: PpeWorld;

  beforeAll(async () => {
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '2',
      THROTTLE_CREATE_PER_MINUTE: '6',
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
    w = await seedPpeWorld(ctx.prisma, await seedTestAreas(ctx.prisma));
    // the in-memory throttle counters are keyed by user id: give every test its own ids
    await ctx.prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"auth_user"', 'id'), ${100 * ++testNo})`);
    await seedOwner(ctx.prisma);
    owner = newBrowser();
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterEach(() => clock.unfreeze());

  const outBody = (changes: Json = {}): Json => ({
    date: '2026-10-21',
    area_id: w.gas,
    worker_id: w.worker.a,
    ppe_item_id: w.item.gloves,
    size: '',
    qty: 1,
    reason: 'New',
    note: null,
    ...changes,
  });
  const inBody = (): Json => ({ date: '2026-10-02', area_id: w.gas, ppe_item_id: w.item.gloves, size: '', qty: 50, received_by: 'Test' });
  const withKey = (req: ReturnType<Browser['post']>, key: string) => req.set('Idempotency-Key', key);
  const count = () => ctx.prisma.db.ppe_issues.count({});

  it('heavy reads and creates have their own stricter limits (rejected requests count too)', async () => {
    await owner.get('/api/v1/ppe-inspections/results').expect(200);
    await owner.get('/api/v1/ppe-inspections/results').expect(200);
    const limited = await owner.get('/api/v1/ppe-inspections/results').expect(429);
    expect(limited.headers['retry-after']).toBeDefined();
    await owner.get('/api/v1/ppe-inspections/options').expect(200); // counted per route
    await owner.get('/api/v1/ppe-inspections/999').expect(404);
    await owner.get('/api/v1/ppe-inspections/999').expect(404);
    await owner.get('/api/v1/ppe-inspections/999').expect(429); // show is heavy-read too

    for (let i = 0; i < 6; i++) await owner.post('/api/v1/ppe-issues', {}).expect(422);
    await owner.post('/api/v1/ppe-issues', {}).expect(429);
    for (let i = 0; i < 6; i++) await owner.post('/api/v1/ppe-inspections', {}).expect(422);
    await owner.post('/api/v1/ppe-inspections', {}).expect(429);
    // receipts have no create limiter (Laravel parity)
    for (let i = 0; i < 8; i++) await owner.post('/api/v1/ppe-receipts', {}).expect(422);
  });

  it('a PPE Out replay returns the original answer and writes nothing', async () => {
    await owner.post('/api/v1/ppe-receipts', inBody()).expect(201);
    const body = outBody();
    const key = randomUUID();
    const first = await withKey(owner.post('/api/v1/ppe-issues', body), key).expect(201);
    const again = await withKey(owner.post('/api/v1/ppe-issues', body), key).expect(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(again.body.meta.balance).toBe(first.body.meta.balance); // the balance of the first answer, not recomputed
    expect(await count()).toBe(1);
    // the same key with another body is a mistake
    const mismatch = await withKey(owner.post('/api/v1/ppe-issues', outBody({ qty: 2 })), key).expect(422);
    expect(mismatch.body.message).toBe('This Idempotency-Key was already used with a different request body.');
    expect(await count()).toBe(1);
    // key order in the body does not matter
    const reordered = Object.fromEntries(Object.entries(body).reverse());
    const replay = await withKey(owner.post('/api/v1/ppe-issues', reordered), key).expect(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(await count()).toBe(1);
  });

  it('the key must be a uuid and is scoped by user and route', async () => {
    await owner.post('/api/v1/ppe-receipts', inBody()).expect(201);
    await withKey(owner.post('/api/v1/ppe-issues', outBody()), 'not-a-uuid').expect(422);
    expect(await count()).toBe(0);
    const key = randomUUID();
    await withKey(owner.post('/api/v1/ppe-issues', outBody()), key).expect(201);
    // the same key on another route is a different request
    const receipt = await withKey(owner.post('/api/v1/ppe-receipts', inBody()), key).expect(201);
    expect(receipt.headers['idempotent-replayed']).toBeUndefined();
    // another user can use the same key too
    await seedOwner(ctx.prisma, { email: 'second@example.test' });
    const second = newBrowser();
    await second.login('second@example.test', OWNER_PASSWORD);
    const other = await withKey(second.post('/api/v1/ppe-issues', outBody({ qty: 3 })), key).expect(201);
    expect(other.headers['idempotent-replayed']).toBeUndefined();
    expect(await count()).toBe(2);
  });

  it('a rejected request is not stored, so the corrected one can reuse the key', async () => {
    await owner.post('/api/v1/ppe-receipts', inBody()).expect(201);
    const key = randomUUID();
    await withKey(owner.post('/api/v1/ppe-issues', outBody({ qty: 0 })), key).expect(422);
    const ok = await withKey(owner.post('/api/v1/ppe-issues', outBody()), key).expect(201);
    expect(ok.headers['idempotent-replayed']).toBeUndefined();
    expect(await count()).toBe(1);
  });

  it('a PPE In is idempotent too', async () => {
    const key = randomUUID();
    const a = await withKey(owner.post('/api/v1/ppe-receipts', inBody()), key).expect(201);
    const b = await withKey(owner.post('/api/v1/ppe-receipts', inBody()), key).expect(201);
    expect(b.body.data.id).toBe(a.body.data.id);
    expect(await ctx.prisma.db.ppe_receipts.count({})).toBe(1);
  });

  it('a viewer is still forbidden with a key and nothing is stored for it', async () => {
    await seedViewer(ctx.prisma, { areaIds: [w.gas] });
    const viewer = newBrowser();
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    await withKey(viewer.post('/api/v1/ppe-issues', outBody()), randomUUID()).expect(403);
    await withKey(viewer.post('/api/v1/ppe-receipts', inBody()), randomUUID()).expect(403);
    expect(await count()).toBe(0);
    expect(await ctx.prisma.nest_idempotency_keys.count({})).toBe(0);
  });
});
