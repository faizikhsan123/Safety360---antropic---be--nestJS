/** Port (by intent) of Laravel AreaScopingTest (5 cases): the access-area gate, visibleTo, 404-not-403, owner vs viewer areas. */
import { Controller, Get, Param, Req, type INestApplication } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { AreaAccessService } from '../src/areas/area-access.service';
import type { AuthedRequest } from '../src/auth/session.guard';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  Browser,
  OWNER_EMAIL,
  OWNER_PASSWORD,
  VIEWER_PASSWORD,
  createTestApp,
  dropTestAreas,
  resetAuthState,
  seedOwner,
  seedTestAreas,
  seedViewer,
  withEnv,
  type TestContext,
} from './helpers/app';

/** Throw-away routes that use the helpers the way Phase 06+ controllers will. */
@Controller('test-area')
class TestAreaController {
  constructor(
    private readonly areas: AreaAccessService,
    private readonly prisma: PrismaService,
  ) {}

  /** Gate::authorize('access-area', $area) => 403. */
  @Get('gate/:area')
  async gate(@Req() req: AuthedRequest, @Param('area') area: string): Promise<{ ok: true }> {
    await this.areas.authorize(req.authUser!, Number(area));
    return { ok: true };
  }

  /** The record's own GET: another area's record is missing => 404. */
  @Get('folders/:id')
  async show(@Req() req: AuthedRequest, @Param('id') id: string): Promise<{ name: string }> {
    const row = await this.areas.findVisibleOrFail(this.prisma.tech_doc_folders, req.authUser!, Number(id), { model: 'TechDocFolder' });
    return { name: row.name };
  }

  @Get('folders')
  async index(@Req() req: AuthedRequest): Promise<{ names: string[] }> {
    const rows = await this.prisma.tech_doc_folders.findMany({
      where: { ...(await this.areas.visibleTo(req.authUser!)) },
      orderBy: { name: 'asc' },
    });
    return { names: rows.map((r) => r.name) };
  }
}

describe('Area scoping', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let areas: AreaAccessService;
  let gas: number;
  let ic: number;
  let restoreEnv: () => void;
  const FOLDER_PREFIX = 'zz-test-scope-';

  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '10000' });
    ctx = await createTestApp({ controllers: [TestAreaController] });
    app = ctx.app;
    areas = app.get(AreaAccessService);
  });
  afterAll(async () => {
    await ctx.prisma.tech_doc_folders.deleteMany({ where: { name: { startsWith: FOLDER_PREFIX } } });
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await ctx.prisma.tech_doc_folders.deleteMany({ where: { name: { startsWith: FOLDER_PREFIX } } });
    await resetAuthState(ctx.prisma);
    ({ gas, ic } = await seedTestAreas(ctx.prisma));
  });

  const user = (id: number, role: 'owner' | 'viewer') => ({ id, role });

  it('access-area gate: the owner passes everywhere, a viewer only for their areas, null is refused', async () => {
    const owner = (await seedOwner(ctx.prisma))!;
    const viewer = (await seedViewer(ctx.prisma, { areaIds: [gas] }))!;

    expect(await areas.canAccess(user(owner.id, 'owner'), gas)).toBe(true);
    expect(await areas.canAccess(user(owner.id, 'owner'), BigInt(ic))).toBe(true);
    expect(await areas.canAccess(user(owner.id, 'owner'), null)).toBe(true); // owner: Laravel canAccessArea returns true before looking at the id
    expect(await areas.canAccess(user(viewer.id, 'viewer'), gas)).toBe(true);
    expect(await areas.canAccess(user(viewer.id, 'viewer'), BigInt(gas))).toBe(true);
    expect(await areas.canAccess(user(viewer.id, 'viewer'), ic)).toBe(false);
    expect(await areas.canAccess(user(viewer.id, 'viewer'), null)).toBe(false);
    await expect(areas.authorize(user(viewer.id, 'viewer'), ic)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(areas.authorize(user(viewer.id, 'viewer'), gas)).resolves.toBeUndefined();
  });

  it("visibleTo() returns only the user's areas (owner: everything; a viewer without areas: nothing)", async () => {
    const owner = (await seedOwner(ctx.prisma))!;
    const gasViewer = (await seedViewer(ctx.prisma, { email: 'g@x.test', areaIds: [gas] }))!;
    const bothViewer = (await seedViewer(ctx.prisma, { email: 'b@x.test', areaIds: [gas, ic] }))!;
    const noAreaViewer = (await seedViewer(ctx.prisma, { email: 'n@x.test' }))!;
    await ctx.prisma.tech_doc_folders.createMany({
      data: [
        { area_id: BigInt(gas), name: `${FOLDER_PREFIX}gas-1` },
        { area_id: BigInt(gas), name: `${FOLDER_PREFIX}gas-2` },
        { area_id: BigInt(ic), name: `${FOLDER_PREFIX}er-1` },
      ],
    });
    const names = async (id: number, role: 'owner' | 'viewer') =>
      (
        await ctx.prisma.tech_doc_folders.findMany({
          where: { name: { startsWith: FOLDER_PREFIX }, ...(await areas.visibleTo(user(id, role))) },
          orderBy: { name: 'asc' },
        })
      ).map((r) => r.name);

    expect(await names(owner.id, 'owner')).toHaveLength(3);
    expect(await names(gasViewer.id, 'viewer')).toEqual([`${FOLDER_PREFIX}gas-1`, `${FOLDER_PREFIX}gas-2`]);
    expect(await names(bothViewer.id, 'viewer')).toHaveLength(3);
    expect(await names(noAreaViewer.id, 'viewer')).toHaveLength(0);
  });

  it('over HTTP: another area is 403 on the gate form and 404 (not 403) on a record lookup; the list is filtered', async () => {
    await seedOwner(ctx.prisma);
    await seedViewer(ctx.prisma, { areaIds: [gas] });
    const mine = await ctx.prisma.tech_doc_folders.create({ data: { area_id: BigInt(gas), name: `${FOLDER_PREFIX}mine` } });
    const theirs = await ctx.prisma.tech_doc_folders.create({ data: { area_id: BigInt(ic), name: `${FOLDER_PREFIX}theirs` } });

    const viewer = new Browser(app);
    await viewer.login('viewer@example.test', VIEWER_PASSWORD);
    await viewer.get(`/api/v1/test-area/gate/${gas}`).expect(200);
    const denied = await viewer.get(`/api/v1/test-area/gate/${ic}`).expect(403);
    expect(denied.body).toEqual({ message: 'This action is unauthorized.' });

    expect((await viewer.get(`/api/v1/test-area/folders/${mine.id}`).expect(200)).body).toEqual({ name: `${FOLDER_PREFIX}mine` });
    const hidden = await viewer.get(`/api/v1/test-area/folders/${theirs.id}`).expect(404);
    const absent = await viewer.get('/api/v1/test-area/folders/999999999').expect(404);
    expect(hidden.body.message).toBe(`No query results for model [App\\Models\\TechDocFolder] ${theirs.id}`);
    expect(absent.body.message).toBe('No query results for model [App\\Models\\TechDocFolder] 999999999'); // indistinguishable from missing
    expect((await viewer.get('/api/v1/test-area/folders').expect(200)).body.names).toEqual([`${FOLDER_PREFIX}mine`]);

    const owner = new Browser(app);
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    await owner.get(`/api/v1/test-area/folders/${theirs.id}`).expect(200);
    expect((await owner.get('/api/v1/test-area/folders').expect(200)).body.names).toHaveLength(2);
  });

  it('the owner holds every permission, a viewer cannot manage (user.manage, master.create, activity.update)', async () => {
    const owner = new Browser(app);
    const viewer = new Browser(app);
    await seedOwner(ctx.prisma);
    await seedViewer(ctx.prisma, { areaIds: [gas] });
    const ownerMe = (await owner.login(OWNER_EMAIL, OWNER_PASSWORD)).body.data;
    const viewerMe = (await viewer.login('viewer@example.test', VIEWER_PASSWORD)).body.data;
    for (const permission of ['user.manage', 'master.create', 'activity.update']) {
      expect(ownerMe.permissions).toContain(permission);
      expect(viewerMe.permissions).not.toContain(permission);
    }
    expect(viewerMe.permissions).not.toContain('user.view');
  });

  it("owner areas are all (non-deleted) areas; a viewer's are the assigned ones; role names", async () => {
    const owner = (await seedOwner(ctx.prisma))!;
    const viewer = (await seedViewer(ctx.prisma, { areaIds: [ic] }))!;
    expect(
      (await areas.areaIds(user(owner.id, 'owner')))
        .map(Number)
        .filter((id) => [gas, ic].includes(id))
        .sort(),
    ).toEqual([gas, ic].sort());
    expect((await areas.areaIds(user(viewer.id, 'viewer'))).map(Number)).toEqual([ic]);

    await ctx.prisma.areas.updateMany({ where: { id: BigInt(ic) }, data: { deleted_at: new Date() } }); // a deleted area drops out of scope
    expect(await areas.areaIds(user(viewer.id, 'viewer'))).toEqual([]);
    const me = new Browser(app);
    expect((await me.login('viewer@example.test', VIEWER_PASSWORD)).body.data).toMatchObject({ role: 'viewer', areas: [] });
  });
});
