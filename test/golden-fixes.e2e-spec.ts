/**
 * Regression tests for the differences the M11a golden diff (scripts/golden) found between Laravel and Nest:
 * 405 + Allow for a wrong method, the spatie include text, the `between` text of an integer rule, a malformed JSON body read
 * as "no input", whole-second last_login_at and the month the local-hiring / SAP exports require.
 */
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  Browser,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  createTestApp,
  dropTestAreas,
  resetAuthState,
  resetMasterState,
  seedOwner,
  seedTestAreas,
  withEnv,
  type TestContext,
} from './helpers/app';

describe('Golden diff fixes (M11a)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let owner: Browser;
  let restoreEnv: () => void;

  beforeAll(async () => {
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_HEAVY_PER_MINUTE: '100000',
      THROTTLE_EXPORT_PER_MINUTE: '100000',
      TRUST_PROXY_HOPS: '1',
    });
    ctx = await createTestApp();
    app = ctx.app;
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    await seedTestAreas(ctx.prisma);
    await seedOwner(ctx.prisma);
    owner = new Browser(app, '10.99.0.1');
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
  });
  afterAll(async () => {
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });

  it('answers 405 with an Allow header (and Laravel text) for a known path with the wrong method', async () => {
    const res = await owner.post('/api/v1/me', {}).expect(405);
    expect(res.headers.allow).toBe('GET, HEAD, PUT');
    expect(res.body).toEqual({ message: 'The POST method is not supported for route api/v1/me. Supported methods: GET, HEAD, PUT.' });
    const index = await owner.delete('/api/v1/areas').expect(405);
    expect(index.headers.allow).toBe('GET, HEAD, POST');
    const item = await owner.post('/api/v1/areas/1', {}).expect(405);
    expect(item.headers.allow).toBe('GET, HEAD, PUT, DELETE');
  });

  it('answers 405 to a guest too (routing comes before authentication, like Laravel) and still 404 for an unknown path', async () => {
    const guest = await request(app.getHttpServer()).delete('/api/v1/dashboard/summary').set('Accept', 'application/json').expect(405);
    expect(guest.headers.allow).toBe('GET, HEAD');
    const unknown = await owner.get('/api/v1/no-such-route').expect(404);
    expect(unknown.body).toEqual({ message: 'The route api/v1/no-such-route could not be found.' });
    await owner.get('/api/v1/areas/abc').expect(404); // numeric-id constraint stays a 404, not a 405
  });

  it('words an unknown include like spatie when the resource allows none', async () => {
    const res = await owner.get('/api/v1/areas?include=nope').expect(400);
    expect(res.body.message).toBe('Requested include(s) `nope` are not allowed. There are no allowed includes.');
  });

  it('does not say "characters" for the between rule of an integer field', async () => {
    const res = await owner.get('/api/v1/pmi-coverage?filter[year]=abc').expect(422);
    expect(res.body.errors['filter.year']).toEqual([
      'The filter.year field must be an integer.',
      'The filter.year field must be between 2000 and 2100.',
    ]);
  });

  it('reads a malformed JSON body as no input, so the validation answers 422 like Laravel', async () => {
    const res = await owner.agent
      .post('/api/v1/areas')
      .set('Accept', 'application/json')
      .set('X-XSRF-TOKEN', owner.xsrf ?? '')
      .set('Content-Type', 'application/json')
      .send('{"broken json')
      .expect(422);
    expect(Object.keys(res.body.errors).sort()).toEqual(['code', 'name']);
  });

  it('only a parse failure is swallowed: an oversized JSON body is still 413', async () => {
    const res = await owner.agent
      .post('/api/v1/areas')
      .set('Accept', 'application/json')
      .set('X-XSRF-TOKEN', owner.xsrf ?? '')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ name: 'x'.repeat(300_000) }));
    expect(res.status).toBe(413);
  });

  it('JSON answers of the API are Cache-Control: no-store; a file answer keeps its own private, no-store', async () => {
    expect((await owner.get('/api/v1/me').expect(200)).headers['cache-control']).toBe('no-store');
    expect((await request(app.getHttpServer()).get('/api/v1/me').expect(401)).headers['cache-control']).toBe('no-store');
    const xlsx = await owner
      .get('/api/v1/exports/areas?format=xlsx')
      .buffer(true)
      .parse((r, cb) => {
        r.on('data', () => undefined);
        r.on('end', () => cb(null, null));
      });
    expect(xlsx.headers['cache-control']).toBe('private, no-store');
  });

  it('stores and returns last_login_at in whole seconds (timestamp(0) in Laravel)', async () => {
    const res = await owner.get('/api/v1/me').expect(200);
    expect(res.body.data.last_login_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000000Z$/);
  });

  it('requires the month for the local-hiring and SAP exports (both errors in one 422)', async () => {
    for (const slug of ['local-hiring', 'sap-entries']) {
      const res = await owner.get(`/api/v1/exports/${slug}?format=xlsx`).expect(422);
      expect(Object.keys(res.body.errors).sort()).toEqual(['filter.contract_id', 'filter.period']);
      expect(res.body.errors['filter.period']).toEqual(['Choose a month.']);
    }
  });
});
