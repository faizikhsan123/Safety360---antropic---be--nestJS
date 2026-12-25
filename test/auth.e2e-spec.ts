import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ALL_PERMISSIONS, VIEWER_PERMISSIONS } from '../src/auth/permissions';
import { Browser, OWNER_EMAIL, OWNER_PASSWORD, createTestApp, resetAuthState, seedOwner, type TestContext } from './helpers/app';

describe('Laravel-compatible auth facade', () => {
  let ctx: TestContext;
  let app: INestApplication;

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await app.close();
  });
  beforeEach(async () => {
    await resetAuthState(ctx.prisma);
    await ctx.prisma.areas.deleteMany({ where: { code: { in: ['T-GAS', 'T-IC'] } } });
    await ctx.prisma.areas.createMany({
      data: [
        { code: 'T-IC', name: 'I&C test' },
        { code: 'T-GAS', name: 'Gas test' },
      ],
    });
    await seedOwner(ctx.prisma);
  });
  afterEach(async () => {
    await ctx.prisma.areas.deleteMany({ where: { code: { in: ['T-GAS', 'T-IC'] } } });
  });

  it('GET /sanctum/csrf-cookie answers 204 with a JS-readable XSRF-TOKEN cookie (Lax)', async () => {
    const res = await request(app.getHttpServer()).get('/sanctum/csrf-cookie').expect(204);
    const cookie = ([] as string[]).concat(res.headers['set-cookie']).find((c) => c.startsWith('XSRF-TOKEN='))!;
    expect(cookie).toBeDefined();
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('POST /login without the CSRF header answers 419 "CSRF token mismatch."', async () => {
    const browser = new Browser(app);
    await browser.csrfCookie();
    const res = await browser.post('/login', { email: OWNER_EMAIL, password: OWNER_PASSWORD }, false).expect(419);
    expect(res.body).toEqual({ message: 'CSRF token mismatch.' });
  });

  it('POST /login with a forged (unsigned) double-submit token answers 419', async () => {
    const res = await request(app.getHttpServer())
      .post('/login')
      .set('Cookie', 'XSRF-TOKEN=forged.value')
      .set('X-XSRF-TOKEN', 'forged.value')
      .send({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
    expect(res.status).toBe(419);
  });

  it('logs the owner in, returns { data: Me } with the Laravel MeResource shape, and /api/v1/me works', async () => {
    const browser = new Browser(app);
    await browser.csrfCookie();
    const login = await browser.post('/login', { email: `  ${OWNER_EMAIL.toUpperCase()} `, password: OWNER_PASSWORD }).expect(200);

    expect(Object.keys(login.body)).toEqual(['data']);
    const me = login.body.data;
    expect(Object.keys(me)).toEqual([
      'id',
      'name',
      'email',
      'role',
      'is_active',
      'must_change_password',
      'last_login_at',
      'areas',
      'permissions',
    ]);
    expect(me).toMatchObject({ email: OWNER_EMAIL, role: 'owner', is_active: true, must_change_password: false });
    expect(typeof me.id).toBe('number');
    expect(me.last_login_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(me.areas.map((a: { code: string }) => a.code)).toEqual(['T-GAS', 'T-IC']); // sorted by code
    expect(Object.keys(me.areas[0])).toEqual(['id', 'code', 'name']);
    expect(me.permissions).toEqual([...ALL_PERMISSIONS].sort());
    expect(me.permissions).toHaveLength(13 * 4 + 3);

    const cookies = ([] as string[]).concat(login.headers['set-cookie']);
    const session = cookies.find((c) => c.startsWith('s360.session_token='))!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
    expect(cookies.find((c) => c.startsWith('s360_device='))).toMatch(/HttpOnly/i);

    const again = await browser.get('/api/v1/me').expect(200);
    expect(again.body.data.email).toBe(OWNER_EMAIL);
    expect(again.body.data.permissions).toEqual(me.permissions);
  });

  it('GET /api/v1/me without a session answers 401 { message: "Unauthenticated." }', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/me').set('Accept', 'application/json').expect(401);
    expect(res.body).toEqual({ message: 'Unauthenticated.' });
  });

  it('wrong password and unknown email give the same 422 message', async () => {
    const browser = new Browser(app);
    await browser.csrfCookie();
    const wrong = await browser.post('/login', { email: OWNER_EMAIL, password: 'nope-nope-1' }).expect(422);
    expect(wrong.body).toEqual({ message: 'Incorrect email or password.', errors: { email: ['Incorrect email or password.'] } });
    const unknown = await browser.post('/login', { email: 'nobody@example.test', password: 'nope-nope-1' }).expect(422);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('validation errors are Laravel-shaped 422s', async () => {
    const browser = new Browser(app);
    await browser.csrfCookie();
    const empty = await browser.post('/login', {}).expect(422);
    expect(empty.body).toEqual({
      message: 'The email field is required. (and 1 more error)',
      errors: { email: ['The email field is required.'], password: ['The password field is required.'] },
    });
    const bad = await browser.post('/login', { email: 'not-an-email', password: 'x' }).expect(422);
    expect(bad.body).toEqual({
      message: 'The email field must be a valid email address.',
      errors: { email: ['The email field must be a valid email address.'] },
    });
  });

  it('rejects a deactivated account with the Laravel message (after the password check) and creates no session', async () => {
    await ctx.prisma.auth_user.updateMany({ where: {}, data: { isActive: false } });
    const browser = new Browser(app);
    await browser.csrfCookie();
    const res = await browser.post('/login', { email: OWNER_EMAIL, password: OWNER_PASSWORD }).expect(422);
    expect(res.body.errors.email).toEqual(['This account has been deactivated. Contact the Super Admin (Safety Officer).']);
    expect(await ctx.prisma.auth_session.count()).toBe(0);
  });

  it('locks sign-in after 5 failures per email + IP: 5th answers 429 with retry_after and Retry-After', async () => {
    const browser = new Browser(app);
    await browser.csrfCookie();
    for (let i = 1; i <= 4; i++) {
      await browser.post('/login', { email: OWNER_EMAIL, password: `wrong-${i}-pass` }).expect(422);
    }
    const fifth = await browser.post('/login', { email: OWNER_EMAIL, password: 'wrong-5-pass' }).expect(429);
    expect(fifth.body.retry_after).toBeGreaterThan(55);
    expect(fifth.body.retry_after).toBeLessThanOrEqual(60);
    expect(fifth.body.message).toBe(`Too many failed attempts. Try again in ${fifth.body.retry_after} seconds.`);
    expect(fifth.headers['retry-after']).toBe(String(fifth.body.retry_after));

    // even the right password is refused while locked
    await browser.post('/login', { email: OWNER_EMAIL, password: OWNER_PASSWORD }).expect(429);
  });

  it('POST /logout ends the session (204) and /me is 401 afterwards', async () => {
    const browser = new Browser(app);
    await browser.csrfCookie();
    await browser.post('/login', { email: OWNER_EMAIL, password: OWNER_PASSWORD }).expect(200);
    await browser.get('/api/v1/me').expect(200);
    await browser.csrfCookie();
    await browser.post('/logout').expect(204);
    const res = await browser.get('/api/v1/me').expect(401);
    expect(res.body).toEqual({ message: 'Unauthenticated.' });
    expect(await ctx.prisma.auth_session.count()).toBe(0);
  });

  it('signs in with a $2y$ bcrypt hash copied from Laravel (cut-over compatibility)', async () => {
    // password_hash('laravel-compat-check-1', PASSWORD_BCRYPT, ['cost' => 10]) produced by PHP
    const laravelHash = '$2y$10$o5.FXcM2sCtONxmyVzpLdeuONHFHuptfs8wnQ7sZxS3tGWcikEnYC';
    await ctx.prisma.auth_account.updateMany({ data: { password: laravelHash } });
    const browser = new Browser(app);
    await browser.csrfCookie();
    await browser.post('/login', { email: OWNER_EMAIL, password: 'laravel-compat-check-1' }).expect(200);
  });

  it('a viewer gets only *.view permissions (never user.view) and no admin role', async () => {
    await seedOwner(ctx.prisma, { email: 'viewer@example.test', password: 'viewer-pass-123' });
    await ctx.prisma.auth_user.update({
      where: { id: (await ctx.prisma.auth_user.findFirstOrThrow({ where: { email: 'viewer@example.test' } })).id },
      data: { role: 'viewer' },
    });
    const browser = new Browser(app);
    await browser.csrfCookie();
    const res = await browser.post('/login', { email: 'viewer@example.test', password: 'viewer-pass-123' }).expect(200);
    expect(res.body.data.role).toBe('viewer');
    expect(res.body.data.permissions).toEqual([...VIEWER_PERMISSIONS].sort());
    expect(res.body.data.permissions).not.toContain('user.view');
    expect(res.body.data.areas).toEqual([]); // no user_areas rows
  });

  it('keeps Better Auth native HTTP routes unreachable (strictly 404, not 401 / 419)', async () => {
    await request(app.getHttpServer()).get('/api/auth/ok').expect(404);
    await request(app.getHttpServer()).get('/api/auth/get-session').expect(404);
    const browser = new Browser(app);
    await browser.csrfCookie(); // a valid CSRF cookie + header, so only the missing route can answer
    await browser.post('/api/auth/sign-in/email', { email: OWNER_EMAIL, password: OWNER_PASSWORD }).expect(404);
    expect(await ctx.prisma.auth_session.count()).toBe(0);
  });
});
