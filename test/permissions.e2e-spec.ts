/**
 * RBAC (spatie tables + @RequirePermission + PermissionsGuard) and the intent of Laravel ViewerAccessTest (6 cases):
 * the route list is read from the registered controllers, so every NEW route is covered automatically.
 */
import type { INestApplication } from '@nestjs/common';
import {
  ADMIN_PERMISSIONS,
  ALL_PERMISSIONS,
  EXTRA,
  MODULES,
  ROLE_ADMIN,
  ROLE_OWNER,
  ROLE_VIEWER,
  VIEWER_PERMISSIONS,
} from '../src/auth/permissions';
import { PermissionsService } from '../src/auth/permissions.service';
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
import { concrete, listRoutes, type RouteInfo } from './helpers/routes';

/** Routes any signed-in account may call (no permission): the account's own data. Everything else MUST declare one. */
// activity-log checks the SUBJECT's permission inside the service (the subject comes from the query), meta lists are for any session
const AUTHENTICATED_ONLY = [
  'GET api/v1/activity-log',
  // attachments: the parent's own `<module>.view` / `.update` is checked in AttachmentsService (the module comes from the request)
  'GET api/v1/attachments',
  'GET api/v1/attachments/:id/file',
  'GET api/v1/me',
  'GET api/v1/meta/attachment-limits',
  'GET api/v1/meta/enums',
  'PUT api/v1/me/password',
];
const key = (r: RouteInfo) => `${r.method} ${r.path}`;

describe('Permissions', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let permissions: PermissionsService;
  let gas: number;
  let restoreEnv: () => void;

  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_API_PER_MINUTE: '10000', THROTTLE_ACCOUNT_UPDATES_PER_MINUTE: '1000' });
    ctx = await createTestApp();
    app = ctx.app;
    permissions = app.get(PermissionsService);
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await resetAuthState(ctx.prisma);
    ({ gas } = await seedTestAreas(ctx.prisma));
    await seedOwner(ctx.prisma);
  });

  describe('permission catalogue and spatie tables', () => {
    it('13 modules x 4 actions + user.manage + techdoc.view + techdoc.manage = 55; the viewer gets every *.view except user.view', () => {
      expect(MODULES).toHaveLength(13);
      expect(ALL_PERMISSIONS).toHaveLength(55);
      expect(new Set(ALL_PERMISSIONS).size).toBe(55);
      expect(EXTRA).toEqual(['user.manage', 'techdoc.view', 'techdoc.manage']);
      expect(VIEWER_PERMISSIONS).toHaveLength(13);
      expect(VIEWER_PERMISSIONS).toContain('techdoc.view');
      expect(VIEWER_PERMISSIONS).not.toContain('user.view');
      expect(VIEWER_PERMISSIONS.every((p) => p.endsWith('.view'))).toBe(true);
    });

    it('the rows of roles / permissions / role_has_permissions match the catalogue (guard "web")', async () => {
      const roles = await ctx.prisma.roles.findMany({ where: { guard_name: 'web' } });
      expect(roles.map((r) => r.name).sort()).toEqual([ROLE_ADMIN, ROLE_OWNER, ROLE_VIEWER]);
      const rows = await ctx.prisma.permissions.findMany({ where: { guard_name: 'web' } });
      expect(rows.map((p) => p.name).sort()).toEqual([...ALL_PERMISSIONS].sort());
      expect(await permissions.forRole(ROLE_OWNER)).toEqual([...ALL_PERMISSIONS].sort());
      expect(await permissions.forRole(ROLE_VIEWER)).toEqual([...VIEWER_PERMISSIONS].sort());
      expect(await permissions.forRole(ROLE_ADMIN)).toEqual([...ADMIN_PERMISSIONS].sort());
    });

    it('M12: the Admin holds 47 permissions: every module action except user.* and the settings writes, plus techdoc.manage', () => {
      expect(ADMIN_PERMISSIONS).toHaveLength(47);
      for (const p of [
        'user.view',
        'user.create',
        'user.update',
        'user.delete',
        'user.manage',
        'settings.create',
        'settings.update',
        'settings.delete',
      ]) {
        expect(ADMIN_PERMISSIONS).not.toContain(p);
      }
      for (const p of [
        'master.create',
        'master.update',
        'master.delete',
        'settings.view',
        'techdoc.manage',
        'incident.delete',
        'tools.update',
      ]) {
        expect(ADMIN_PERMISSIONS).toContain(p);
      }
    });

    it('sync() is idempotent and heals drift (a missing owner permission, an extra viewer permission)', async () => {
      await permissions.sync();
      await permissions.sync();
      expect(await ctx.prisma.permissions.count({ where: { guard_name: 'web' } })).toBe(55);

      const owner = await ctx.prisma.roles.findFirstOrThrow({ where: { name: ROLE_OWNER } });
      const viewer = await ctx.prisma.roles.findFirstOrThrow({ where: { name: ROLE_VIEWER } });
      const manage = await ctx.prisma.permissions.findFirstOrThrow({ where: { name: 'user.manage' } });
      await ctx.prisma.role_has_permissions.delete({ where: { permission_id_role_id: { permission_id: manage.id, role_id: owner.id } } });
      await ctx.prisma.role_has_permissions.create({ data: { permission_id: manage.id, role_id: viewer.id } }); // a viewer must never keep this
      await permissions.sync();
      expect(await permissions.can(ROLE_OWNER, 'user.manage')).toBe(true);
      expect(await permissions.can(ROLE_VIEWER, 'user.manage')).toBe(false);
    });

    it('there is no owner bypass: an unknown permission is denied for the owner too; unknown or missing roles hold nothing', async () => {
      expect(await permissions.can(ROLE_OWNER, 'user.manage')).toBe(true);
      expect(await permissions.can(ROLE_OWNER, 'made.up')).toBe(false);
      expect(await permissions.can(ROLE_ADMIN, 'user.manage')).toBe(false);
      expect(await permissions.can(ROLE_ADMIN, 'master.create')).toBe(true);
      expect(await permissions.can(null, 'master.view')).toBe(false);
      expect(await permissions.forRole(undefined)).toEqual([]);
    });
  });

  describe('every route is protected', () => {
    it('lists the routes: each non-public route declares @RequirePermission / @RequireGate or is on the explicit authenticated-only list', () => {
      const routes = listRoutes(app);
      expect(routes.length).toBeGreaterThanOrEqual(14);
      const open = routes.filter((r) => !r.isPublic && r.permissions.length === 0 && !r.gate).map(key);
      expect(open.sort()).toEqual([...AUTHENTICATED_ONLY].sort());
      // every declared permission exists in the catalogue (a typo would silently lock everybody out)
      for (const route of routes) for (const p of route.permissions) expect(ALL_PERMISSIONS).toContain(p);
      // public routes are exactly the sign-in surface
      expect(
        routes
          .filter((r) => r.isPublic)
          .map(key)
          .sort(),
      ).toEqual(
        [
          'GET api/v1/health'.replace('api/v1/', ''),
          'GET sanctum/csrf-cookie',
          'POST forgot-password',
          'POST login',
          'POST logout',
          'POST reset-password',
        ].sort(),
      );
    });

    it('a guest gets 401 { message: "Unauthenticated." } on every non-public route (CSRF token present)', async () => {
      const guest = new Browser(app);
      await guest.csrfCookie();
      let checked = 0;
      for (const route of listRoutes(app).filter((r) => !r.isPublic)) {
        const url = concrete(route.path, 1);
        const res =
          route.method === 'GET'
            ? await guest.get(url)
            : route.method === 'PUT'
              ? await guest.put(url, {})
              : route.method === 'PATCH'
                ? await guest.patch(url, {})
                : route.method === 'DELETE'
                  ? await guest.delete(url)
                  : await guest.post(url, {});
        expect([key(route), res.status, res.body]).toEqual([key(route), 401, { message: 'Unauthenticated.' }]);
        checked++;
      }
      expect(checked).toBe(listRoutes(app).filter((r) => !r.isPublic).length);
    });

    it('a viewer gets 403 on every write route except their own password, and 403 comes before validation and before 404', async () => {
      await seedViewer(ctx.prisma, { areaIds: [gas] });
      const viewer = new Browser(app);
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      let checked = 0;
      for (const route of listRoutes(app).filter((r) => !r.isPublic && r.method !== 'GET' && !AUTHENTICATED_ONLY.includes(key(r)))) {
        const url = concrete(route.path, 999999);
        const body = { name: 'X', code: 'X', reason: 'Because I can' };
        const res =
          route.method === 'PUT'
            ? await viewer.put(url, body)
            : route.method === 'PATCH'
              ? await viewer.patch(url, body)
              : route.method === 'DELETE'
                ? await viewer.delete(url)
                : await viewer.post(url, body);
        expect([key(route), res.status, res.body]).toEqual([key(route), 403, { message: 'This action is unauthorized.' }]);
        checked++;
      }
      expect(checked).toBe(189); // 8 M10a writes (4 Tech Docs folder routes, 4 file routes), 29 M8 writes (4 checklist templates, 8 inspections, 6 incidents, PUT safety-statistics, 5 TBM, 2 manpower plan, 3 SAP entries), 42 M7 writes (5 tool categories, 5 tools, 5 receipts, 3 issues, 3 templates, 7 inspections, 5 shared-equipment categories, 7 units + checks, 2 submissions), 20 PPE writes (M6: 5 inspection, 5 observation, 2 not-applicable, 3 issue, 5 receipt), 9 training writes (M5), 4 user routes + PUT /me (M1), 13 master slugs x 5 write routes, ppe criteria PUT, PUT /settings, 3 attachment writes (M3), 6 tech-activity writes (M4)
    });

    it('a viewer can read /me, change their own password and cannot read the user list', async () => {
      await seedViewer(ctx.prisma, { areaIds: [gas] });
      const viewer = new Browser(app);
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      await viewer.get('/api/v1/me').expect(200);
      await viewer.get('/api/v1/users').expect(403);
      await viewer
        .put('/api/v1/me/password', { current_password: VIEWER_PASSWORD, password: 'Changed2026', password_confirmation: 'Changed2026' })
        .expect(200);
    });

    it('the owner can use every owner route', async () => {
      const owner = new Browser(app);
      await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
      await owner.get('/api/v1/users').expect(200);
      await owner.put('/api/v1/me', { name: 'Test Owner', email: OWNER_EMAIL }).expect(200);
      await owner.post('/api/v1/users', { name: 'V', email: 'v@x.test', password: 'Secret123', area_ids: [gas] }).expect(201);
    });

    it('permissions are read live from the role: a viewer promoted to owner gets access on the next request', async () => {
      const id = (await seedViewer(ctx.prisma, { areaIds: [gas] }))!.id;
      const viewer = new Browser(app);
      await viewer.login('viewer@example.test', VIEWER_PASSWORD);
      await viewer.get('/api/v1/users').expect(403);
      await ctx.prisma.auth_user.update({ where: { id }, data: { role: ROLE_OWNER } });
      await viewer.get('/api/v1/users').expect(200);
    });

    it('an account without a role holds no permissions, still shows as "viewer" on /me', async () => {
      const id = (await seedViewer(ctx.prisma))!.id;
      await ctx.prisma.auth_user.update({ where: { id }, data: { role: null } });
      const b = new Browser(app);
      await b.login('viewer@example.test', VIEWER_PASSWORD);
      const me = await b.get('/api/v1/me').expect(200);
      expect(me.body.data).toMatchObject({ role: 'viewer', permissions: [] });
      await b.get('/api/v1/users').expect(403);
    });
  });
});
