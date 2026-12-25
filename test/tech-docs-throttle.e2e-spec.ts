/** Laravel `test_uploads_are_throttled_per_user`: the named limiter `uploads` (THROTTLE_UPLOAD_PER_MINUTE) on POST /tech-docs/files only. */
import type { INestApplication } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionsService } from '../src/auth/permissions.service';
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
import { dropManagerRole, pdfBytes, seedManagerRole, seedRootAreas } from './helpers/tech-docs';

const B = '/api/v1/tech-docs';

describe('Tech Docs upload limiter (M10a)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let root: string;
  let restoreEnv: () => void;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 's360-nest-techdocs-thr-'));
    restoreEnv = withEnv({
      THROTTLE_API_PER_MINUTE: '100000',
      THROTTLE_CREATE_PER_MINUTE: '100000',
      THROTTLE_UPLOAD_PER_MINUTE: '2',
      TRUST_PROXY_HOPS: '1',
      STORAGE_ROOT: root,
    });
    ctx = await createTestApp();
    app = ctx.app;
  });
  const wipe = async () => {
    await dropManagerRole(ctx.prisma);
    await resetMasterState(ctx.prisma);
    await resetAuthState(ctx.prisma);
  };
  afterAll(async () => {
    await wipe();
    await app.close();
    restoreEnv();
    rmSync(root, { recursive: true, force: true });
  });

  it('allows 2 uploads a minute per user, then 429; another user has their own budget; folders are not limited', async () => {
    await wipe();
    const { gas } = await seedRootAreas(ctx.prisma);
    await seedManagerRole(ctx.prisma);
    await app.get(PermissionsService).sync();
    await seedOwner(ctx.prisma);
    const other = await seedViewer(ctx.prisma, { email: 'mgr@example.test', areaIds: [gas] });
    await ctx.prisma.auth_user.update({ where: { id: other!.id }, data: { role: 'techdoc-manager' } });
    const owner = new Browser(app, '10.102.0.1');
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    const manager = new Browser(app, '10.102.0.2');
    await manager.login('mgr@example.test', VIEWER_PASSWORD);

    const up = (who: Browser, name: string) =>
      who.upload(`${B}/files`).field('area_id', String(gas)).attach('file', pdfBytes(), { filename: name, contentType: 'application/pdf' });
    await up(owner, 't1.pdf').expect(201);
    await up(owner, 't2.pdf').expect(201);
    const limited = await up(owner, 't3.pdf').expect(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    await up(manager, 'other-user.pdf').expect(201);
    await owner.post(`${B}/folders`, { name: 'still ok', area_id: gas }).expect(201);
  });
});
