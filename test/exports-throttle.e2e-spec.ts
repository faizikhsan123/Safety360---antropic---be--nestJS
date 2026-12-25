/** Laravel `throttle:exports`: 5 exports a minute per user (here 2 through THROTTLE_EXPORT_PER_MINUTE), counted per user, not per IP. */
import type { INestApplication } from '@nestjs/common';
import {
  Browser,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  VIEWER_PASSWORD,
  createTestApp,
  resetAuthState,
  resetMasterState,
  seedOwner,
  seedViewer,
  withEnv,
  type TestContext,
} from './helpers/app';

describe('Export limiter (M10b)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let restoreEnv: () => void;

  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '100000', THROTTLE_EXPORT_PER_MINUTE: '2', TRUST_PROXY_HOPS: '1' });
    ctx = await createTestApp();
    app = ctx.app;
  });
  const wipe = async () => {
    await ctx.prisma.$executeRawUnsafe(`DELETE FROM cache WHERE key LIKE 'nest:%'`);
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
  };
  afterAll(async () => {
    await wipe();
    await app.close();
    restoreEnv();
  });

  it('allows 2 exports a minute per user, then 429; another user has their own budget; other routes are not limited', async () => {
    await wipe();
    await seedOwner(ctx.prisma);
    await seedViewer(ctx.prisma, { email: 'viewer@example.test', areaIds: [] });
    const owner = new Browser(app, '10.92.0.1');
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    await owner.get('/api/v1/exports/areas').expect(200);
    await owner.get('/api/v1/exports/areas').expect(200);
    await owner.get('/api/v1/exports/areas').expect(429);
    await owner.get('/api/v1/areas').expect(200);

    const viewer = new Browser(app, '10.92.0.1'); // same IP, other user
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    await viewer.get('/api/v1/exports/checklist-templates').expect(200);
  });
});
