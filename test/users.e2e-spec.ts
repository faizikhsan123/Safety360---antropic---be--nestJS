/**
 * Port (by intent) of Laravel UserManagementTest (12 cases) plus the user-related parts of SessionFlowTest,
 * SecurityRound2Test (L1 limit, L4 email change) and the IDOR / mass-assignment checks of the M1 security review.
 */
import type { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { ADMIN_PERMISSIONS, VIEWER_PERMISSIONS } from '../src/auth/permissions';
import { createUserWithPassword } from '../src/auth/seed';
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
  type FakeMail,
  type TestContext,
} from './helpers/app';

describe('Users and own account', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let mail: FakeMail;
  let gas: number;
  let ic: number;
  let restoreEnv: () => void;
  let ownerId: number;

  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_ACCOUNT_UPDATES_PER_MINUTE: '100', THROTTLE_API_PER_MINUTE: '1000' });
    ctx = await createTestApp();
    app = ctx.app;
    mail = ctx.mail;
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await resetAuthState(ctx.prisma);
    ({ gas, ic } = await seedTestAreas(ctx.prisma));
    ownerId = (await seedOwner(ctx.prisma))!.id;
    mail.sent = [];
  });

  const asOwner = async () => {
    const b = new Browser(app);
    await b.login(OWNER_EMAIL, OWNER_PASSWORD);
    return b;
  };
  const asViewer = async (email = 'viewer@example.test', password = VIEWER_PASSWORD) => {
    const b = new Browser(app);
    await b.login(email, password);
    return b;
  };
  const newViewer = (overrides: Record<string, unknown> = {}) => ({
    name: 'Budi PTFI',
    email: 'budi@ptfi.demo',
    password: 'View12345',
    area_ids: [gas],
    must_change_password: false,
    ...overrides,
  });

  // ---- /me ----

  it('GET /me for a viewer lists only their areas and the view permissions', async () => {
    await seedViewer(ctx.prisma, { areaIds: [gas] });
    const b = await asViewer();
    const res = await b.get('/api/v1/me').expect(200);
    expect(res.body.data.role).toBe('viewer');
    expect(res.body.data.areas).toEqual([{ id: gas, code: 'T-GAS', name: 'Gas test' }]);
    expect(res.body.data.permissions).toEqual([...VIEWER_PERMISSIONS].sort());
    expect(res.body.data.permissions).toContain('master.view');
    expect(res.body.data.permissions).not.toContain('user.view');
    expect(res.body.data.permissions.every((p: string) => p.endsWith('.view'))).toBe(true);
  });

  it('PUT /me: the owner updates name and email; a new email needs the current password (L4)', async () => {
    await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo' });
    const b = await asOwner();

    const needsPassword = await b.put('/api/v1/me', { name: 'Faiz A.', email: 'Faiz.New@Vando.demo' }).expect(422);
    expect(Object.keys(needsPassword.body.errors)).toEqual(['current_password']);
    expect(needsPassword.body.errors.current_password).toEqual(['Enter your current password to change the email.']);

    const wrong = await b.put('/api/v1/me', { name: 'Faiz A.', email: 'Faiz.New@Vando.demo', current_password: 'wrong-one1' }).expect(422);
    expect(wrong.body.errors.current_password).toEqual(['Current password is incorrect']);
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } })).email).toBe(OWNER_EMAIL);

    // only the name changes (email in any case): no password needed, no mail
    const renamed = await b.put('/api/v1/me', { name: 'Faiz B.', email: OWNER_EMAIL.toUpperCase() }).expect(200);
    expect(renamed.body.data.name).toBe('Faiz B.');
    expect(mail.sent).toHaveLength(0);

    const changed = await b
      .put('/api/v1/me', { name: 'Faiz A.', email: 'Faiz.New@Vando.demo', current_password: OWNER_PASSWORD })
      .expect(200);
    expect(changed.body.data).toMatchObject({ name: 'Faiz A.', email: 'faiz.new@vando.demo' });
    expect(changed.body.data.permissions).toHaveLength(55);

    const taken = await b.put('/api/v1/me', { name: 'Faiz', email: 'BUDI@ptfi.demo' }).expect(422);
    expect(taken.body.errors.email).toEqual(['Email already used by another account']);
    const invalid = await b.put('/api/v1/me', { name: '', email: 'nope' }).expect(422);
    expect(Object.keys(invalid.body.errors).sort()).toEqual(['current_password', 'email', 'name']); // 'nope' is a changed email too

    await b.put('/api/v1/me', { name: 'Faiz', email: 'faiz.new@vando.demo' }).expect(200); // keeping its own email is fine
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } })).email).toBe('faiz.new@vando.demo');
  });

  it('PUT /me: an email change ends the other sessions, keeps the current one and notifies the OLD address (security round 2, L4)', async () => {
    const current = await asOwner();
    const other = await asOwner(); // a second device
    await current.put('/api/v1/me', { name: 'Test Owner', email: OWNER_EMAIL }).expect(200); // name only: sessions stay
    await other.get('/api/v1/me').expect(200);
    expect(mail.sent).toHaveLength(0);

    await current.put('/api/v1/me', { name: 'Test Owner', email: 'new@example.test', current_password: OWNER_PASSWORD }).expect(200);

    await other.get('/api/v1/me').expect(401);
    await current.get('/api/v1/me').expect(200);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({ to: OWNER_EMAIL, subject: 'Your SAFETY360 sign-in email was changed' });
    expect(mail.sent[0].text).toContain('Your SAFETY360 sign-in email was changed to new@example.test.');
  });

  it('PUT /me: the change is saved even when the notice mail fails', async () => {
    mail.failWith = new Error('smtp down');
    const b = await asOwner();
    await b.put('/api/v1/me', { name: 'Test Owner', email: 'new@example.test', current_password: OWNER_PASSWORD }).expect(200);
    mail.failWith = null;
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } })).email).toBe('new@example.test');
  });

  it('PUT /me: a viewer cannot change name or email (403, nothing changes)', async () => {
    await seedViewer(ctx.prisma, { areaIds: [gas] });
    const b = await asViewer();
    const res = await b.put('/api/v1/me', { name: 'Hacker', email: 'h@x.demo' }).expect(403);
    expect(res.body).toEqual({ message: 'This action is unauthorized.' });
    expect((await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: 'viewer@example.test' } })).name).toBe('Test Viewer');
  });

  // ---- users ----

  it('GET /users lists the owner first, then read-only users, with the Laravel paginator shape', async () => {
    await seedViewer(ctx.prisma, { name: 'Budi', email: 'budi@ptfi.demo', areaIds: [gas] });
    await seedViewer(ctx.prisma, { name: 'Ani', email: 'ani@ptfi.demo', areaIds: [gas, ic], isActive: false });
    for (const i of [1, 2, 3]) await seedViewer(ctx.prisma, { name: `Viewer ${i}`, email: `v${i}@ptfi.demo`, areaIds: [ic] });
    const b = await asOwner();

    const res = await b.get('/api/v1/users?per_page=2').expect(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.meta).toMatchObject({ total: 6, per_page: 2, current_page: 1, last_page: 3, from: 1, to: 2 });
    expect(res.body.data[0]).toMatchObject({ id: ownerId, role: 'owner' }); // main account first
    expect(res.body.data[0].areas.map((a: { code: string }) => a.code)).toEqual(['T-GAS', 'T-IC']);
    expect(res.body.data[1]).toMatchObject({ name: 'Ani', role: 'viewer', is_active: false });
    expect(res.body.data[1].areas.map((a: { code: string }) => a.code)).toEqual(['T-GAS', 'T-IC']);
    expect(Object.keys(res.body.data[0])).toEqual([
      'id',
      'name',
      'email',
      'role',
      'is_active',
      'must_change_password',
      'last_login_at',
      'areas',
    ]);
    expect(Object.keys(res.body).sort()).toEqual(['data', 'links', 'meta']);
    expect(Object.keys(res.body.links)).toEqual(['first', 'last', 'prev', 'next']);
    expect(Object.keys(res.body.meta)).toEqual(['current_page', 'from', 'last_page', 'links', 'path', 'per_page', 'to', 'total']);
    expect(res.body.links.prev).toBeNull();
    expect(res.body.links.next).toMatch(/\/api\/v1\/users\?per_page=2&page=2$/);

    expect((await b.get('/api/v1/users?filter[search]=BUDI').expect(200)).body).toMatchObject({
      meta: { total: 1 },
      data: [{ email: 'budi@ptfi.demo' }],
    });
    expect((await b.get('/api/v1/users?filter[is_active]=0').expect(200)).body.meta.total).toBe(1);
    expect((await b.get('/api/v1/users?page=2&per_page=2').expect(200)).body.data[0].name).toBe('Budi');
  });

  it('pagination links are built from BETTER_AUTH_URL, never from the Host / X-Forwarded-Host headers', async () => {
    const b = await asOwner();
    const res = await b.get('/api/v1/users?per_page=1').set('Host', 'evil.example').set('X-Forwarded-Host', 'evil.example').expect(200);
    expect(res.body.meta.path).toBe(`${process.env.BETTER_AUTH_URL}/api/v1/users`);
    expect(res.body.links.first).toBe(`${process.env.BETTER_AUTH_URL}/api/v1/users?per_page=1&page=1`);
    expect(JSON.stringify(res.body)).not.toContain('evil.example');
  });

  it("a password longer than bcrypt's 72 bytes is refused instead of being silently truncated", async () => {
    const b = await asOwner();
    const tooLong = `Aa1${'é'.repeat(35)}`; // 3 + 70 = 73 bytes, but only 38 characters
    const res = await b.post('/api/v1/users', newViewer({ password: tooLong })).expect(422);
    expect(Object.keys(res.body.errors)).toEqual(['password']);
    await b.post('/api/v1/users', newViewer({ password: `Aa1${'é'.repeat(34)}` })).expect(201); // exactly 71 bytes
  });

  it('GET /users: an explicit sort wins over owner-first (spatie applies it first), per_page is capped, search escapes LIKE wildcards', async () => {
    await seedViewer(ctx.prisma, { name: 'Budi', email: 'budi@ptfi.demo' });
    await seedViewer(ctx.prisma, { name: '100% Sure', email: 'pct@ptfi.demo' });
    const b = await asOwner();

    const desc = (await b.get('/api/v1/users?sort=-email').expect(200)).body.data.map((u: { email: string }) => u.email);
    expect(desc).toEqual(['pct@ptfi.demo', OWNER_EMAIL, 'budi@ptfi.demo']);
    const noSort = (await b.get('/api/v1/users').expect(200)).body.data.map((u: { email: string }) => u.email);
    expect(noSort[0]).toBe(OWNER_EMAIL); // owner first, then name
    expect((await b.get('/api/v1/users?per_page=5000').expect(200)).body.meta.per_page).toBe(100);
    expect((await b.get('/api/v1/users?per_page=abc&page=zzz').expect(200)).body.meta).toMatchObject({ per_page: 25, current_page: 1 });
    expect((await b.get('/api/v1/users?filter[search]=%25').expect(200)).body.meta.total).toBe(1); // a literal %, not "everything"
    expect((await b.get('/api/v1/users?filter[search]=_').expect(200)).body.meta.total).toBe(0);
    expect((await b.get('/api/v1/users?page=99').expect(200)).body).toMatchObject({ data: [], meta: { from: null, to: null, total: 3 } });

    const badFilter = await b.get('/api/v1/users?filter[role]=owner').expect(400);
    expect(badFilter.body.message).toBe('Requested filter(s) `role` are not allowed. Allowed filter(s) are `search, is_active`.');
    const badSort = await b.get('/api/v1/users?sort=password').expect(400);
    expect(badSort.body.message).toBe(
      'Requested sort(s) `password` is not allowed. Allowed sort(s) are `name, email, last_login_at, created_at, id`.',
    );
  });

  it('POST /users: the owner creates a viewer who can sign in', async () => {
    const b = await asOwner();
    const res = await b.post('/api/v1/users', newViewer({ email: ' Budi@PTFI.demo ', area_ids: [gas, ic] })).expect(201);
    expect(res.body.data).toMatchObject({
      name: 'Budi PTFI',
      email: 'budi@ptfi.demo',
      role: 'viewer',
      is_active: true,
      must_change_password: false,
      last_login_at: null,
    });
    expect(res.body.data.areas.map((a: { code: string }) => a.code)).toEqual(['T-GAS', 'T-IC']);
    expect(Object.keys(res.body)).toEqual(['data']);
    expect(res.body.data).not.toHaveProperty('permissions');

    const row = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: res.body.data.id }, include: { auth_account: true } });
    expect(row.role).toBe('viewer');
    expect(row.auth_account[0].password).toMatch(/^\$2y\$12\$/);
    expect(await bcrypt.compare('View12345', row.auth_account[0].password!)).toBe(true);
    expect(row.passwordChangedAt).not.toBeNull();

    const login = await new Browser(app).login('budi@ptfi.demo', 'View12345');
    expect(login.body.data.role).toBe('viewer');
  });

  it('POST /users: must_change_password defaults to true', async () => {
    const b = await asOwner();
    const body: Record<string, unknown> = newViewer();
    delete body.must_change_password;
    expect((await b.post('/api/v1/users', body).expect(201)).body.data.must_change_password).toBe(true);
  });

  it('POST /users: mass assignment is ignored (ids, permissions, flags); only the whitelisted role field changes the role (M12)', async () => {
    const b = await asOwner();
    const res = await b
      .post('/api/v1/users', newViewer({ id: 1, permissions: ['user.manage'], email_verified_at: 'x', deletedAt: '2020-01-01' }))
      .expect(201);
    expect(res.body.data.role).toBe('viewer'); // no role sent: read-only, like before M12
    expect(res.body.data.id).not.toBe(1);
    const row = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect([row.role, row.deletedAt]).toEqual(['viewer', null]);
    // an unknown role is refused, never stored
    const bad = await b.post('/api/v1/users', newViewer({ email: 'bad@ptfi.demo', role: 'superuser' })).expect(422);
    expect(Object.keys(bad.body.errors)).toEqual(['role']);
    expect(await ctx.prisma.auth_user.count({ where: { email: 'bad@ptfi.demo' } })).toBe(0);
  });

  it('POST /users validation: required, unique email, areas, password rules, deleted area', async () => {
    await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo' });
    const b = await asOwner();

    const empty = await b.post('/api/v1/users', {}).expect(422);
    expect(Object.keys(empty.body.errors).sort()).toEqual(['area_ids', 'email', 'name', 'password']);
    expect(empty.body.errors.password).toEqual(['The password field is required.']);
    expect(empty.body.errors.area_ids).toEqual(['Pick at least one area']);
    expect(empty.body.message).toBe('The name field is required. (and 3 more errors)');

    const dup = await b.post('/api/v1/users', newViewer({ email: 'BUDI@ptfi.demo' })).expect(422);
    expect(dup.body.errors.email).toEqual(['Email already used by another account']);
    const sameAsOwner = await b.post('/api/v1/users', newViewer({ email: OWNER_EMAIL })).expect(422);
    expect(sameAsOwner.body.errors.email).toEqual(['Email already used by another account']);

    expect((await b.post('/api/v1/users', newViewer({ email: 'x@ptfi.demo', area_ids: [] })).expect(422)).body.errors.area_ids).toEqual([
      'Pick at least one area',
    ]);
    const missingArea = await b.post('/api/v1/users', newViewer({ email: 'x@ptfi.demo', area_ids: [999999] })).expect(422);
    expect(missingArea.body.errors).toEqual({ 'area_ids.0': ['The selected area ids.0 is invalid.'] });
    const dupAreas = await b.post('/api/v1/users', newViewer({ email: 'x@ptfi.demo', area_ids: [gas, gas] })).expect(422);
    expect(dupAreas.body.errors).toEqual({
      'area_ids.0': ['The area ids.0 field has a duplicate value.'],
      'area_ids.1': ['The area ids.1 field has a duplicate value.'],
    });
    const badType = await b
      .post('/api/v1/users', newViewer({ email: 'x@ptfi.demo', area_ids: ['abc'], name: 'x'.repeat(256) }))
      .expect(422);
    expect(badType.body.errors).toMatchObject({
      name: ['The name field must not be greater than 255 characters.'],
      'area_ids.0': ['The area ids.0 field must be an integer.'],
    });

    const weak = await b.post('/api/v1/users', newViewer({ email: 'x@ptfi.demo', password: 'abc' })).expect(422);
    expect(weak.body.errors.password).toEqual(['At least 8 characters', 'Combine letters and numbers']);
    const noDigits = await b.post('/api/v1/users', newViewer({ email: 'x@ptfi.demo', password: 'abcdefghij' })).expect(422);
    expect(noDigits.body.errors.password).toEqual(['Combine letters and numbers']);

    await ctx.prisma.areas.updateMany({ where: { id: BigInt(gas) }, data: { deleted_at: new Date() } }); // a soft-deleted area does not count
    const trashed = await b.post('/api/v1/users', newViewer({ email: 'x@ptfi.demo' })).expect(422);
    expect(Object.keys(trashed.body.errors)).toEqual(['area_ids.0']);
  });

  it('PUT /users/{id}: edits a viewer and deactivating signs them out at once', async () => {
    const viewer = (await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo', areaIds: [gas] }))!;
    const session = await asViewer('budi@ptfi.demo');
    const b = await asOwner();

    const res = await b
      .put(`/api/v1/users/${viewer.id}`, { name: 'Budi S.', email: 'budi.s@ptfi.demo', area_ids: [ic], is_active: false })
      .expect(200);
    expect(res.body.data).toMatchObject({ name: 'Budi S.', email: 'budi.s@ptfi.demo', is_active: false });
    expect(res.body.data.areas.map((a: { code: string }) => a.code)).toEqual(['T-IC']);

    await session.get('/api/v1/me').expect(401); // the open session was revoked
    const login = new Browser(app);
    await login.csrfCookie();
    const refused = await login.post('/login', { email: 'budi.s@ptfi.demo', password: VIEWER_PASSWORD }).expect(422);
    expect(refused.body.errors.email[0]).toContain('deactivated');

    // is_active is optional on update: a missing key leaves it unchanged
    await b.put(`/api/v1/users/${viewer.id}`, { name: 'Budi S.', email: 'budi.s@ptfi.demo', area_ids: [ic] }).expect(200);
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: viewer.id } })).isActive).toBe(false);
    // a password in the body is not accepted on update
    await b
      .put(`/api/v1/users/${viewer.id}`, { name: 'Budi S.', email: 'budi.s@ptfi.demo', area_ids: [ic], password: 'Hijack123' })
      .expect(200);
    const stillOld = await ctx.prisma.auth_account.findFirstOrThrow({ where: { userId: viewer.id } });
    expect(await bcrypt.compare(VIEWER_PASSWORD, stillOld.password!)).toBe(true);
  });

  it('POST /users/{id}/reset-password: sets a new password, defaults must_change_password to true, ends the sessions', async () => {
    const viewer = (await seedViewer(ctx.prisma, { areaIds: [gas] }))!;
    const session = await asViewer();
    const b = await asOwner();

    const weak = await b.post(`/api/v1/users/${viewer.id}/reset-password`, { password: 'abc' }).expect(422);
    expect(weak.body.errors.password).toEqual(['At least 8 characters', 'Combine letters and numbers']);
    const first = await b.post(`/api/v1/users/${viewer.id}/reset-password`, { password: 'Fresh2026' }).expect(200);
    expect(first.body.data.must_change_password).toBe(true);
    await session.get('/api/v1/me').expect(401);
    const second = await b
      .post(`/api/v1/users/${viewer.id}/reset-password`, { password: 'Fresh2027', must_change_password: false })
      .expect(200);
    expect(second.body.data.must_change_password).toBe(false);

    const account = await ctx.prisma.auth_account.findFirstOrThrow({ where: { userId: viewer.id } });
    expect(await bcrypt.compare('Fresh2027', account.password!)).toBe(true);
    expect(JSON.stringify(second.body)).not.toContain('Fresh2027');
    await new Browser(app).login('viewer@example.test', 'Fresh2027');
  });

  it('DELETE /users/{id}: soft deletes, frees the email, 404 afterwards, cannot sign in', async () => {
    const viewer = (await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo', areaIds: [gas] }))!;
    const session = await asViewer('budi@ptfi.demo');
    const b = await asOwner();

    await b.delete(`/api/v1/users/${viewer.id}`).expect(204);
    const row = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: viewer.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.isActive).toBe(false);
    await session.get('/api/v1/me').expect(401);

    const again = await b.delete(`/api/v1/users/${viewer.id}`).expect(404);
    expect(again.body.message).toBe(`No query results for model [App\\Models\\User] ${viewer.id}`);
    expect((await b.get('/api/v1/users').expect(200)).body.meta.total).toBe(1); // only the owner left

    await b.post('/api/v1/users', newViewer()).expect(201); // the email can be used again
    const login = new Browser(app);
    await login.csrfCookie();
    await login.post('/login', { email: 'budi@ptfi.demo', password: VIEWER_PASSWORD }).expect(422); // the old account is gone
    await new Browser(app).login('budi@ptfi.demo', 'View12345');
  });

  it('your own account cannot be edited, demoted, deactivated, deleted or reset on /users (422 / 403), unknown ids are 404', async () => {
    const b = await asOwner();
    const locked = 'The Super Admin account cannot be changed here. Use My account instead.';

    // M12: the signed-in Super Admin cannot deactivate, demote or delete themselves (422 with a clear message); other edits go to /me (403)
    const self = await b.put(`/api/v1/users/${ownerId}`, { name: 'X', email: OWNER_EMAIL, area_ids: [gas], is_active: false }).expect(422);
    expect(self.body.errors).toEqual({ is_active: ['You cannot deactivate your own account.'] });
    const demote = await b.put(`/api/v1/users/${ownerId}`, { name: 'X', email: OWNER_EMAIL, role: 'viewer', area_ids: [gas] }).expect(422);
    expect(demote.body.errors).toEqual({ role: ['You cannot change your own role.'] });
    const put = await b.put(`/api/v1/users/${ownerId}`, { name: 'X', email: OWNER_EMAIL, area_ids: [gas] }).expect(403);
    expect(put.body).toEqual({ message: locked });
    expect((await b.delete(`/api/v1/users/${ownerId}`).expect(422)).body.errors).toEqual({ user: ['You cannot delete your own account.'] });
    expect((await b.post(`/api/v1/users/${ownerId}/reset-password`, { password: 'Fresh2026' }).expect(403)).body.message).toBe(locked);
    await b.put('/api/v1/users/999999', { name: 'X', email: 'x@x.demo', area_ids: [gas] }).expect(404);

    // Laravel order: the Form Request (422) runs before the controller's 403 / 404
    await b.put(`/api/v1/users/${ownerId}`, {}).expect(422);

    const owner = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } });
    expect([owner.isActive, owner.deletedAt]).toEqual([true, null]);
    await b.get('/api/v1/me').expect(200);
  });

  it('non-numeric or oversized ids never reach the controller (Laravel route constraint -> route 404)', async () => {
    const b = await asOwner();
    for (const id of ['abc', '1abc', '9999999999999', '-1', '1.5']) {
      const res = await b.delete(`/api/v1/users/${id}`).expect(404);
      expect(res.body.message).toBe(`The route api/v1/users/${id} could not be found.`);
    }
  });

  it('a viewer gets 403 on every user route and nothing changes (IDOR on /users/{id})', async () => {
    const other = (await seedViewer(ctx.prisma, { email: 'other@ptfi.demo', areaIds: [gas] }))!;
    await seedViewer(ctx.prisma, { areaIds: [gas] });
    const b = await asViewer();
    const body = { name: 'X', email: 'x@x.demo', area_ids: [gas] };

    for (const res of [
      await b.get('/api/v1/users').expect(403),
      await b.post('/api/v1/users', newViewer({ email: 'new@ptfi.demo' })).expect(403),
      await b.put(`/api/v1/users/${other.id}`, body).expect(403),
      await b.delete(`/api/v1/users/${other.id}`).expect(403),
      await b.delete('/api/v1/users/999999').expect(403), // 403 before 404: a viewer learns nothing about ids
      await b.post(`/api/v1/users/${other.id}/reset-password`, { password: 'Fresh2026' }).expect(403),
    ]) {
      expect(res.body).toEqual({ message: 'This action is unauthorized.' });
    }
    expect(await ctx.prisma.auth_user.count()).toBe(3);
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: other.id } })).deletedAt).toBeNull();
  });

  it('a duplicate email that slips past the pre-check (race) is a 422, not a 500 (P2002 / 23505 mapping)', async () => {
    const b = await asOwner();
    const first = await b.post('/api/v1/users', newViewer()).expect(201);
    expect(first.body.data.email).toBe('budi@ptfi.demo');
    const raced = await Promise.all([
      b.post('/api/v1/users', newViewer({ email: 'race@ptfi.demo' })),
      b.post('/api/v1/users', newViewer({ email: 'race@ptfi.demo' })),
    ]);
    const statuses = raced.map((r) => r.status).sort();
    expect(statuses[0]).toBe(201);
    expect(statuses[1]).toBe(422); // the loser: either the pre-check or the index; never 500
    const loser = raced.find((r) => r.status === 422)!;
    expect(loser.body.errors.email).toEqual(['Email already used by another account']);
  });
});

describe('Roles: Super Admin, Admin, Viewer (M12)', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let gas: number;
  let ic: number;
  let ownerId: number;
  let restoreEnv: () => void;

  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_ACCOUNT_UPDATES_PER_MINUTE: '1000', THROTTLE_API_PER_MINUTE: '10000' });
    ctx = await createTestApp();
    app = ctx.app;
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await dropTestAreas(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await resetAuthState(ctx.prisma);
    ({ gas, ic } = await seedTestAreas(ctx.prisma));
    ownerId = (await seedOwner(ctx.prisma))!.id;
  });

  const login = async (email: string, password: string) => {
    const b = new Browser(app);
    await b.login(email, password);
    return b;
  };
  const asOwner = () => login(OWNER_EMAIL, OWNER_PASSWORD);
  const account = (over: Record<string, unknown> = {}) => ({
    name: 'Sari SPV',
    email: 'sari@ptfi.demo',
    password: 'View12345',
    must_change_password: false,
    ...over,
  });

  it('the Super Admin creates accounts of every role; Admin and Viewer need an area, a Super Admin needs none', async () => {
    const b = await asOwner();
    const admin = (await b.post('/api/v1/users', account({ role: 'admin', area_ids: [gas, ic] })).expect(201)).body.data;
    expect(admin).toMatchObject({ role: 'admin', is_active: true });
    expect(admin.areas.map((a: { id: number }) => a.id).sort()).toEqual([gas, ic].sort());
    const owner2 = (await b.post('/api/v1/users', account({ email: 'boss2@ptfi.demo', role: 'owner' })).expect(201)).body.data;
    expect(owner2.role).toBe('owner');
    expect(owner2.areas).toHaveLength(2); // a Super Admin sees every area
    expect(await ctx.prisma.user_areas.count({ where: { user_id: BigInt(owner2.id) } })).toBe(0);
    const viewer = (await b.post('/api/v1/users', account({ email: 'v@ptfi.demo', role: 'viewer', area_ids: [gas] })).expect(201)).body
      .data;
    expect(viewer.role).toBe('viewer');

    for (const role of ['admin', 'viewer']) {
      const none = await b.post('/api/v1/users', account({ email: `${role}@none.demo`, role })).expect(422);
      expect(none.body.errors.area_ids).toEqual(['Pick at least one area']);
      await b.post('/api/v1/users', account({ email: `${role}@empty.demo`, role, area_ids: [] })).expect(422);
    }
    // the list shows the roles: the Super Admins first, then everybody else by name
    const list = await b.get('/api/v1/users').expect(200);
    expect(list.body.data.map((u: { role: string }) => u.role)).toEqual(['owner', 'owner', 'admin', 'viewer']);
  });

  it('GET /me returns role "admin", the assigned areas and the Admin permission set (no user.*, no settings writes)', async () => {
    await createUserWithPassword(ctx.prisma, { email: 'spv@ptfi.demo', name: 'SPV', password: 'View12345', role: 'admin', areaIds: [gas] });
    const b = await login('spv@ptfi.demo', 'View12345');
    const me = (await b.get('/api/v1/me').expect(200)).body.data;
    expect(me).toMatchObject({ role: 'admin', email: 'spv@ptfi.demo' });
    expect(me.areas.map((a: { id: number }) => a.id)).toEqual([gas]);
    expect(me.permissions).toEqual([...ADMIN_PERMISSIONS].sort());
    expect(me.permissions).toEqual(expect.arrayContaining(['master.create', 'incident.update', 'techdoc.manage']));
    expect(me.permissions.filter((p: string) => p.startsWith('user.'))).toEqual([]);
    expect(me.permissions).not.toContain('settings.update');
  });

  it('an Admin cannot reach any user route or change their own profile (403, nothing changes)', async () => {
    const other = (await seedViewer(ctx.prisma, { areaIds: [gas] }))!;
    await createUserWithPassword(ctx.prisma, { email: 'spv@ptfi.demo', name: 'SPV', password: 'View12345', role: 'admin', areaIds: [gas] });
    const b = await login('spv@ptfi.demo', 'View12345');
    const denied = { message: 'This action is unauthorized.' };
    const body = { name: 'X', email: 'x@x.demo', area_ids: [gas], role: 'owner' };
    for (const res of [
      await b.get('/api/v1/users').expect(403),
      await b.post('/api/v1/users', account({ email: 'new@ptfi.demo', role: 'owner' })).expect(403),
      await b.put(`/api/v1/users/${other.id}`, body).expect(403),
      await b.delete(`/api/v1/users/${other.id}`).expect(403),
      await b.post(`/api/v1/users/${other.id}/reset-password`, { password: 'Fresh2026' }).expect(403),
      await b.put('/api/v1/me', { name: 'Boss', email: 'spv@ptfi.demo' }).expect(403),
    ]) {
      expect(res.body).toEqual(denied);
    }
    expect(await ctx.prisma.auth_user.count()).toBe(3);
    expect((await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: 'spv@ptfi.demo' } })).role).toBe('admin');
  });

  it('changing the role or the areas of an account ends its sessions; a plain rename does not', async () => {
    const b = await asOwner();
    const spv = (await b.post('/api/v1/users', account({ role: 'admin', area_ids: [gas] })).expect(201)).body.data;
    const session = await login('sari@ptfi.demo', 'View12345');
    await session.get('/api/v1/me').expect(200);

    await b.put(`/api/v1/users/${spv.id}`, { name: 'Sari Renamed', email: 'sari@ptfi.demo', area_ids: [gas] }).expect(200);
    await session.get('/api/v1/me').expect(200);

    await b.put(`/api/v1/users/${spv.id}`, { name: 'Sari', email: 'sari@ptfi.demo', area_ids: [gas, ic] }).expect(200);
    await session.get('/api/v1/me').expect(401);

    const again = await login('sari@ptfi.demo', 'View12345');
    const demoted = await b
      .put(`/api/v1/users/${spv.id}`, { name: 'Sari', email: 'sari@ptfi.demo', role: 'viewer', area_ids: [gas] })
      .expect(200);
    expect(demoted.body.data.role).toBe('viewer');
    await again.get('/api/v1/me').expect(401);
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: spv.id } })).role).toBe('viewer');
  });

  it('a Super Admin can deactivate, demote and delete another Super Admin (several are allowed)', async () => {
    const b = await asOwner();
    const second = (await b.post('/api/v1/users', account({ email: 'boss2@ptfi.demo', role: 'owner' })).expect(201)).body.data;
    const third = (await b.post('/api/v1/users', account({ email: 'boss3@ptfi.demo', role: 'owner' })).expect(201)).body.data;
    const boss2 = await login('boss2@ptfi.demo', 'View12345');
    await b.put(`/api/v1/users/${second.id}`, { name: 'Boss', email: 'boss2@ptfi.demo', is_active: false }).expect(200);
    await boss2.get('/api/v1/me').expect(401);
    await b.put(`/api/v1/users/${third.id}`, { name: 'Boss3', email: 'boss3@ptfi.demo', role: 'admin', area_ids: [gas] }).expect(200);
    await b.delete(`/api/v1/users/${second.id}`).expect(204);
    expect(await ctx.prisma.auth_user.count({ where: { role: 'owner', isActive: true, deletedAt: null } })).toBe(1);
  });

  it('the last-Super-Admin guard is checked inside the transaction (two Super Admins demoting each other cannot leave none)', async () => {
    const b = await asOwner();
    const second = (await b.post('/api/v1/users', account({ email: 'boss2@ptfi.demo', role: 'owner' })).expect(201)).body.data;
    const boss2 = await login('boss2@ptfi.demo', 'View12345');
    const results = await Promise.all([
      b.put(`/api/v1/users/${second.id}`, { name: 'Boss', email: 'boss2@ptfi.demo', role: 'viewer', area_ids: [gas] }),
      boss2.put(`/api/v1/users/${ownerId}`, { name: 'Test Owner', email: OWNER_EMAIL, role: 'viewer', area_ids: [gas] }),
    ]);
    // whatever order the two requests took (a demoted actor may also be signed out, 401 / 403), at most one demotion succeeds
    expect(results.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
    expect(await ctx.prisma.auth_user.count({ where: { role: 'owner', isActive: true, deletedAt: null } })).toBeGreaterThanOrEqual(1);
  });

  it('an Admin account can be deactivated, reset and deleted by the Super Admin like a Viewer', async () => {
    const b = await asOwner();
    const spv = (await b.post('/api/v1/users', account({ role: 'admin', area_ids: [gas] })).expect(201)).body.data;
    const session = await login('sari@ptfi.demo', 'View12345');
    await b.put(`/api/v1/users/${spv.id}`, { name: 'Sari', email: 'sari@ptfi.demo', area_ids: [gas], is_active: false }).expect(200);
    await session.get('/api/v1/me').expect(401);
    await b.post(`/api/v1/users/${spv.id}/reset-password`, { password: 'Fresh2026' }).expect(200);
    await b.delete(`/api/v1/users/${spv.id}`).expect(204);
    await b.get(`/api/v1/users?filter[search]=sari`).expect((r) => expect(r.body.meta.total).toBe(0));
  });

  it('account management leaves history rows (who, before -> after), never a password or hash; only the Super Admin can read them', async () => {
    const b = await asOwner();
    const spv = (await b.post('/api/v1/users', account({ role: 'admin', area_ids: [gas] })).expect(201)).body.data;
    await b
      .put(`/api/v1/users/${spv.id}`, { name: 'Sari SPV', email: 'sari@ptfi.demo', role: 'viewer', area_ids: [gas, ic], is_active: false })
      .expect(200);
    await b.post(`/api/v1/users/${spv.id}/reset-password`, { password: 'Secret2026x', must_change_password: true }).expect(200);
    const history = (browser: Browser, id: number) =>
      browser.get(`/api/v1/activity-log?filter[subject_type]=users&filter[subject_id]=${id}`);
    const rows = (await history(b, spv.id).expect(200)).body.data as {
      event: string;
      causer: { id: number } | null;
      changes: { field: string; old: unknown; new: unknown }[];
    }[];
    expect(rows.map((r) => r.event)).toEqual(['updated', 'updated', 'created']); // newest first
    expect(rows.every((r) => r.causer?.id === ownerId)).toBe(true);
    const changes = (r: (typeof rows)[number]) => Object.fromEntries(r.changes.map((c) => [c.field, [c.old, c.new]]));
    expect(changes(rows[0])).toEqual({ password_reset: [null, true], must_change_password: [null, true] });
    expect(changes(rows[1])).toMatchObject({ role: ['admin', 'viewer'], is_active: [true, false], areas: ['T-GAS', 'T-GAS, T-IC'] });
    expect(changes(rows[2])).toMatchObject({ role: [null, 'admin'], areas: [null, 'T-GAS'] });
    const stored = JSON.stringify(
      await ctx.prisma.activity_log.findMany({ where: { subject_type: 'App\\Models\\User', subject_id: BigInt(spv.id) } }),
      (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value),
    );
    expect(stored).not.toMatch(/Secret2026x|View12345|\$2[aby]\$|"password"/);

    await b.delete(`/api/v1/users/${spv.id}`).expect(204);
    expect(((await history(b, spv.id).expect(200)).body.data as { event: string }[])[0].event).toBe('deleted');

    // Admin and Viewer cannot read the history of an account
    await b.post('/api/v1/users', account({ email: 'adm@ptfi.demo', role: 'admin', area_ids: [gas] })).expect(201);
    await seedViewer(ctx.prisma, { areaIds: [gas] });
    for (const [email, password] of [
      ['adm@ptfi.demo', 'View12345'],
      ['viewer@example.test', VIEWER_PASSWORD],
    ]) {
      await (await login(email, password)).get(`/api/v1/activity-log?filter[subject_type]=users&filter[subject_id]=${ownerId}`).expect(403);
    }
  });

  it('PUT /users/{id} without a role keeps the stored role (a custom role is not overwritten with viewer)', async () => {
    const b = await asOwner();
    const user = (await b.post('/api/v1/users', account({ role: 'viewer', area_ids: [gas] })).expect(201)).body.data;
    await ctx.prisma.auth_user.update({ where: { id: user.id }, data: { role: 'techdoc-editor' } });
    await b.put(`/api/v1/users/${user.id}`, { name: 'Renamed', email: 'sari@ptfi.demo', area_ids: [gas] }).expect(200);
    const row = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row).toMatchObject({ role: 'techdoc-editor', name: 'Renamed' });
    // an update that changes nothing writes no history row beyond the creation
    await b.put(`/api/v1/users/${user.id}`, { name: 'Renamed', email: 'sari@ptfi.demo', area_ids: [gas] }).expect(200);
    const count = await ctx.prisma.activity_log.count({
      where: { subject_type: 'App\\Models\\User', subject_id: BigInt(user.id), event: 'updated' },
    });
    expect(count).toBe(1);
  });
});

describe('PUT /me and PUT /me/password budget (L1)', () => {
  let ctx: TestContext;
  let restoreEnv: () => void;
  beforeAll(async () => {
    restoreEnv = withEnv({ THROTTLE_ACCOUNT_UPDATES_PER_MINUTE: '6' });
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await ctx.app.close();
    restoreEnv();
  });

  it('shares 6 requests per minute per user between both routes, then answers 429 { message: "Too Many Attempts." }', async () => {
    await resetAuthState(ctx.prisma);
    await seedOwner(ctx.prisma);
    const b = new Browser(ctx.app);
    await b.login(OWNER_EMAIL, OWNER_PASSWORD);
    for (const i of [1, 2, 3]) {
      await b.put('/api/v1/me', { name: `Faiz ${i}`, email: OWNER_EMAIL }).expect(200);
      await b.put('/api/v1/me/password', {}).expect(422);
    }
    const blocked = await b.put('/api/v1/me', { name: 'Faiz 7', email: OWNER_EMAIL }).expect(429);
    expect(blocked.body).toEqual({ message: 'Too Many Attempts.' });
    expect(blocked.headers['retry-after']).toBeDefined();
    await b.put('/api/v1/me/password', {}).expect(429);
    await b.get('/api/v1/me').expect(200); // other routes are not affected
  });
});
