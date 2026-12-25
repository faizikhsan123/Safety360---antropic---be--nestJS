/**
 * Port (by intent) of Laravel AuthTest (sign-in throttles, known device, deactivation), SessionFlowTest (3) and the
 * sign-in parts of SecurityRound2Test (M2 lockout). Time is moved with `travel()` (shifts the throttle expiries).
 */
import type { INestApplication } from '@nestjs/common';
import type { Auth } from '../src/auth/auth';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { ALL_PERMISSIONS } from '../src/auth/permissions';
import { LOGIN_LIMITS, accountKey, deviceToken, ipKey, isKnownDevice } from '../src/auth/facade/login-throttle';
import { loadEnv } from '../src/config/env';
import { RateLimiterService } from '../src/auth/facade/rate-limiter.service';
import { UsersService } from '../src/users/users.service';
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
  travel,
  withEnv,
  type TestContext,
} from './helpers/app';

describe('Sign-in throttles, sessions and deactivation', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let gas: number;
  let restoreEnv: () => void;
  let ownerId: number;

  beforeAll(async () => {
    restoreEnv = withEnv({ TRUST_PROXY_HOPS: '1', THROTTLE_API_PER_MINUTE: '1000' });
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
    ({ gas } = await seedTestAreas(ctx.prisma));
    ownerId = (await seedOwner(ctx.prisma))!.id;
  });

  /** One sign-in attempt from `ip` (a fresh browser, like another device). */
  const attempt = async (email: string, password: string, ip = '10.0.0.1', cookie?: string) => {
    const b = new Browser(app, ip);
    await b.csrfCookie();
    if (cookie) b.agent.jar.setCookie(`${LOGIN_LIMITS.deviceCookie}=${cookie}; Path=/`);
    return b.post('/login', { email, password });
  };

  it('owner signs in with a case-insensitive email; permissions are exactly the 55 of Permissions::all()', async () => {
    const res = await attempt(`  ${OWNER_EMAIL.toUpperCase()} `, OWNER_PASSWORD).then((r) => r.status === 200 && r);
    if (!res) throw new Error('login failed');
    expect(res.body.data.areas.map((a: { code: string }) => a.code)).toEqual(['T-GAS', 'T-IC']);
    expect([...res.body.data.permissions].sort()).toEqual([...ALL_PERMISSIONS].sort());
    expect(res.body.data.permissions).toHaveLength(55);
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } })).lastLoginAt).not.toBeNull();
  });

  it('login validates input with Laravel 422 bodies', async () => {
    const empty = await attempt('', '');
    expect(empty.status).toBe(422);
    expect(Object.keys(empty.body.errors).sort()).toEqual(['email', 'password']);
    const bad = await attempt('not-an-email', 'x');
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.errors)).toEqual(['email']);
  });

  it('an unknown email still pays for a password hash, so timing does not reveal which emails exist (L6, Better Auth hashes a dummy)', async () => {
    const started = Date.now();
    const res = await attempt('nobody@example.test', 'wrong123');
    expect(res.status).toBe(422);
    expect(res.body.errors.email).toEqual(['Incorrect email or password.']);
    expect(Date.now() - started).toBeGreaterThan(60); // bcrypt cost 12 is ~200 ms; a skipped hash would be a few ms
  });

  it('5 failures lock sign-in for one minute per email + IP; another IP is not locked; the minute passes', async () => {
    for (const i of [1, 2, 3, 4]) expect((await attempt(OWNER_EMAIL, `wrong${i}`)).status).toBe(422);
    const fifth = await attempt(OWNER_EMAIL, 'wrong5');
    expect(fifth.status).toBe(429);
    expect(fifth.headers['retry-after']).toBe('60');
    expect(fifth.body).toEqual({ message: 'Too many failed attempts. Try again in 60 seconds.', retry_after: 60 });

    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD)).status).toBe(429); // even the right password is refused while locked
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.0.0.2')).status).toBe(200); // another IP

    await travel(ctx.prisma, 61);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD)).status).toBe(200);
  });

  it('the lock lasts a full minute from the 5th failure (B5), not from the first', async () => {
    for (const i of [1, 2, 3, 4]) {
      expect((await attempt(OWNER_EMAIL, `wrong${i}`)).status).toBe(422);
      await travel(ctx.prisma, 10);
    }
    const fifth = await attempt(OWNER_EMAIL, 'wrong5');
    expect(fifth.status).toBe(429);
    expect(fifth.body.retry_after).toBe(60);

    await travel(ctx.prisma, 30);
    const half = await attempt(OWNER_EMAIL, OWNER_PASSWORD);
    expect([half.status, half.body.retry_after]).toEqual([429, expect.any(Number)]);
    expect(half.body.retry_after).toBeGreaterThanOrEqual(29);
    expect(half.body.retry_after).toBeLessThanOrEqual(30);
    await travel(ctx.prisma, 29);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD)).status).toBe(429);
    await travel(ctx.prisma, 2);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD)).status).toBe(200);
  });

  it('a successful sign-in resets the failure counters (email + IP and account)', async () => {
    for (const i of [1, 2, 3, 4]) expect((await attempt(OWNER_EMAIL, `wrong${i}`)).status).toBe(422);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD)).status).toBe(200);
    for (const i of [1, 2, 3, 4]) expect((await attempt(OWNER_EMAIL, `wrong${i}`)).status).toBe(422); // counting started again

    await resetAuthState(ctx.prisma);
    ownerId = (await seedOwner(ctx.prisma))!.id;
    for (const i of Array.from({ length: 19 }, (_, k) => k + 1)) {
      expect((await attempt(OWNER_EMAIL, 'wrong', `10.0.3.${Math.floor(i / 4)}`)).status).toBe(422);
    }
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.0.4.1')).status).toBe(200);
    expect((await attempt(OWNER_EMAIL, 'wrong', '10.0.4.2')).status).toBe(422); // account counter started again
  });

  it('20 failures from any IP lock the account for 15 minutes; other accounts are not affected', async () => {
    let failures = 0;
    for (const n of [1, 2, 3, 4, 5]) {
      for (const i of [1, 2, 3, 4]) {
        const res = await attempt(OWNER_EMAIL, `wrong${i}`, `10.0.1.${n}`);
        failures++;
        if (failures < 20) expect(res.status).toBe(422);
        else {
          expect(res.status).toBe(429);
          expect(res.body).toEqual({ message: 'Too many failed attempts. Try again in 900 seconds.', retry_after: 900 });
        }
      }
    }
    const locked = await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.0.2.1');
    expect(locked.status).toBe(429);
    expect(locked.headers['retry-after']).toBe('900');
    await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo' });
    expect((await attempt('budi@ptfi.demo', VIEWER_PASSWORD, '10.0.2.1')).status).toBe(200);

    await travel(ctx.prisma, 14 * 60);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.0.2.2')).status).toBe(429);
    await travel(ctx.prisma, 61);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.0.2.2')).status).toBe(200);
  });

  it('unknown emails count towards the account lock too (guessing emails is limited)', async () => {
    for (const i of Array.from({ length: 19 }, (_, k) => k + 1)) {
      expect((await attempt('nobody@example.test', 'wrong', `10.0.5.${Math.floor(i / 4)}`)).status).toBe(422);
    }
    expect((await attempt('nobody@example.test', 'wrong', '10.0.6.1')).status).toBe(429);
  });

  it('POST /login is limited to 30 requests per minute per IP', async () => {
    for (const i of Array.from({ length: 30 }, (_, k) => k + 1)) {
      expect((await attempt(`user${i}@example.test`, 'wrong', '10.0.7.1')).status).toBe(422);
    }
    const blocked = await attempt('user31@example.test', 'wrong', '10.0.7.1');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ message: 'Too Many Attempts.' });
    expect((await attempt('user31@example.test', 'wrong', '10.0.7.2')).status).toBe(422); // another IP
  });

  it('a successful sign-in sets the known-device cookie (HttpOnly, Lax, 180 days, not Secure outside production)', async () => {
    const res = await attempt(OWNER_EMAIL, OWNER_PASSWORD);
    const cookie = ([] as string[]).concat(res.headers['set-cookie']).find((c) => c.startsWith(`${LOGIN_LIMITS.deviceCookie}=`))!;
    const value = decodeURIComponent(/^s360_device=([^;]+)/.exec(cookie)![1]);
    const owner = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } });
    expect(isKnownDevice(value, owner, loadEnv().authSecret)).toBe(true);
    expect(value).toMatch(/^\d+\.\d+\.\d+\.[0-9a-f]{64}$/); // userId.expiry.passwordChangedAt.hmac
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/Secure/i);
    const maxAge = Number(/Max-Age=(\d+)/i.exec(cookie)![1]);
    expect(maxAge).toBe(180 * 24 * 60 * 60);
  });

  it('the device cookie is Secure in production', () => {
    const prod = {
      ...process.env,
      NODE_ENV: 'production',
      MAIL_MAILER: 'smtp',
      MAIL_HOST: 'smtp.x.test',
      BETTER_AUTH_URL: 'https://api.x.test',
      FRONTEND_ORIGIN: 'https://app.x.test',
      FRONTEND_URL: 'https://app.x.test',
      TRUST_PROXY_HOPS: '2',
    };
    expect(loadEnv(prod).cookieSecure).toBe(true);
    expect(loadEnv({ ...process.env, NODE_ENV: 'test' }).cookieSecure).toBe(false);
  });

  it('a known device skips the account lock but not the email + IP lock; forged / foreign cookies do not help', async () => {
    const viewerId = (await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo' }))!.id;
    const secret = loadEnv().authSecret;
    for (const n of [1, 2, 3, 4, 5]) for (const i of [1, 2, 3, 4]) await attempt(OWNER_EMAIL, `wrong${i}`, `10.8.${n}.1`);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.7.0.1')).status).toBe(429); // account locked

    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.7.0.2')).status).toBe(429);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.7.0.2', 'forged')).status).toBe(429);
    expect(
      (await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.7.0.2', deviceToken({ id: viewerId, passwordChangedAt: null }, secret))).status,
    ).toBe(429);

    const device = deviceToken(await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } }), secret);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.7.0.3', device)).status).toBe(200); // the owner's own browser

    for (const i of [1, 2, 3, 4]) expect((await attempt(OWNER_EMAIL, `wrong${i}`, '10.7.0.4', device)).status).toBe(422);
    const fifth = await attempt(OWNER_EMAIL, 'wrong5', '10.7.0.4', device);
    expect([fifth.status, fifth.body.retry_after]).toEqual([429, 60]); // ... but email + IP still applies
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.7.0.4', device)).status).toBe(429);
  });

  it('a deactivated account loses access with an open session (401) and its sessions are revoked', async () => {
    await seedViewer(ctx.prisma, { areaIds: [gas] });
    const b = new Browser(app, '10.9.0.1');
    await b.login('viewer@example.test', VIEWER_PASSWORD);
    await b.get('/api/v1/me').expect(200);
    const other = new Browser(app, '10.9.0.2'); // a second device of the same account
    await other.login('viewer@example.test', VIEWER_PASSWORD);

    await ctx.prisma.auth_user.updateMany({ where: { email: 'viewer@example.test' }, data: { isActive: false } });

    const res = await b.get('/api/v1/me').expect(401);
    expect(res.body).toEqual({ message: 'Unauthenticated.' });
    await other.get('/api/v1/me').expect(401);
    expect(await ctx.prisma.auth_session.count({ where: { auth_user: { email: 'viewer@example.test' } } })).toBe(0);
  });

  it('SessionFlow: the SPA session needs CSRF, and logout ends it on the server', async () => {
    const b = new Browser(app);
    await b.post('/login', { email: OWNER_EMAIL, password: OWNER_PASSWORD }, false).expect(419);
    await b.login(OWNER_EMAIL, OWNER_PASSWORD);
    expect((await b.get('/api/v1/me').expect(200)).body.data.id).toBe(ownerId);
    await b.post('/logout', {}, false).expect(419); // logout is a POST: CSRF applies
    await b.csrfCookie();
    await b.post('/logout').expect(204);
    await b.get('/api/v1/me').expect(401);
    expect(await ctx.prisma.auth_session.count()).toBe(0);
  });

  it('SessionFlow: an own password change ends the other sessions but keeps the current one (L4)', async () => {
    const other = (await seedViewer(ctx.prisma, { email: 'other@example.test' }))!;
    const here = new Browser(app, '10.1.0.1');
    await here.login(OWNER_EMAIL, OWNER_PASSWORD);
    const elsewhere = new Browser(app, '10.1.0.2');
    await elsewhere.login(OWNER_EMAIL, OWNER_PASSWORD);
    const someoneElse = new Browser(app, '10.1.0.3');
    await someoneElse.login('other@example.test', VIEWER_PASSWORD);

    await here
      .put('/api/v1/me/password', { current_password: OWNER_PASSWORD, password: 'Changed2026', password_confirmation: 'Changed2026' })
      .expect(200);

    await elsewhere.get('/api/v1/me').expect(401);
    await here.get('/api/v1/me').expect(200);
    await someoneElse.get('/api/v1/me').expect(200);
    expect(await ctx.prisma.auth_session.count({ where: { userId: other.id } })).toBe(1);
  });

  it('SessionFlow: the owner creates a viewer who signs in, changes the password and stays read-only', async () => {
    const owner = new Browser(app, '10.2.0.1');
    await owner.login(OWNER_EMAIL, OWNER_PASSWORD);
    await owner
      .post('/api/v1/users', { name: 'Viewer', email: 'viewer@example.test', password: 'Initial2026', area_ids: [gas] })
      .expect(201);

    const viewer = new Browser(app, '10.2.0.2');
    const login = await viewer.login('viewer@example.test', 'Initial2026');
    expect(login.body.data.must_change_password).toBe(true);
    const changed = await viewer
      .put('/api/v1/me/password', { current_password: 'Initial2026', password: 'Changed2026', password_confirmation: 'Changed2026' })
      .expect(200);
    expect(changed.body.data.must_change_password).toBe(false);
    await viewer.post('/api/v1/users', { name: 'X', email: 'x@x.test', password: 'Initial2026', area_ids: [gas] }).expect(403);

    const again = new Browser(app, '10.2.0.3');
    await again.csrfCookie();
    await again.post('/login', { email: 'viewer@example.test', password: 'Initial2026' }).expect(422);
    expect((await again.post('/login', { email: 'viewer@example.test', password: 'Changed2026' }).expect(200)).body.data.role).toBe(
      'viewer',
    );
  });

  // ---- security hardening round 3 ----

  it('the device cookie is bound to the user, expires, and dies with a password change (L1)', async () => {
    const secret = loadEnv().authSecret;
    const res = await attempt(OWNER_EMAIL, OWNER_PASSWORD);
    const raw = ([] as string[]).concat(res.headers['set-cookie']).find((c) => c.startsWith(`${LOGIN_LIMITS.deviceCookie}=`))!;
    const cookie = decodeURIComponent(/^s360_device=([^;]+)/.exec(raw)![1]);
    const before = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } });
    expect(isKnownDevice(cookie, before, secret)).toBe(true);
    expect(isKnownDevice(cookie, { id: ownerId + 1, passwordChangedAt: before.passwordChangedAt }, secret)).toBe(false); // other user
    expect(isKnownDevice(cookie, before, secret, Date.now() + 181 * 24 * 3600 * 1000)).toBe(false); // expired
    expect(isKnownDevice(`${cookie.slice(0, -1)}${cookie.endsWith('0') ? '1' : '0'}`, before, secret)).toBe(false); // tampered mac
    expect(isKnownDevice(cookie.replace(/^\d+/, String(ownerId + 1)), before, secret)).toBe(false); // edited id

    await new Promise((resolve) => setTimeout(resolve, 1100)); // passwordChangedAt has second resolution in the cookie
    await ctx.app.get(UsersService).setPassword(ownerId, 'Changed2026x', false);
    const after = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } });
    expect(isKnownDevice(cookie, after, secret)).toBe(false); // the old cookie no longer proves anything

    // ... so it no longer skips the account lock either
    for (const n of [1, 2, 3, 4, 5]) for (const i of [1, 2, 3, 4]) await attempt(OWNER_EMAIL, `wrong${i}`, `10.18.${n}.1`);
    expect((await attempt(OWNER_EMAIL, 'Changed2026x', '10.18.9.1', cookie)).status).toBe(429);
  });

  it('a deactivated account gets its device cookie cleared on sign-in', async () => {
    const viewer = (await seedViewer(ctx.prisma, { email: 'gone@example.test', areaIds: [gas] }))!;
    const cookie = deviceToken(await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: viewer.id } }), loadEnv().authSecret);
    await ctx.prisma.auth_user.update({ where: { id: viewer.id }, data: { isActive: false } });
    const res = await attempt('gone@example.test', VIEWER_PASSWORD, '10.19.0.1', cookie);
    expect(res.status).toBe(422);
    const cleared = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${LOGIN_LIMITS.deviceCookie}=`));
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it('a parallel burst of wrong passwords cannot overshoot the 5-attempt budget (reserve-then-refund, L2)', async () => {
    const signIn = jest.spyOn(ctx.app.get(AuthService<Auth>).api, 'signInEmail');
    try {
      const results = await Promise.all(Array.from({ length: 16 }, () => attempt(OWNER_EMAIL, 'wrong-password-1', '10.20.0.1')));
      const statuses = results.map((r) => r.status);
      expect(statuses.filter((s) => s === 422)).toHaveLength(4);
      expect(statuses.filter((s) => s === 429)).toHaveLength(12);
      expect(signIn).toHaveBeenCalledTimes(5); // only the budget's worth of password checks ever ran
    } finally {
      signIn.mockRestore();
    }
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.20.0.1')).status).toBe(429); // locked, even with the right password
    await travel(ctx.prisma, 61);
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.20.0.1')).status).toBe(200);
  });

  it('a deactivated account or a successful sign-in gives its reserved hit back / clears the counters', async () => {
    await seedViewer(ctx.prisma, { email: 'off@example.test', isActive: false });
    for (let i = 0; i < 8; i++) expect((await attempt('off@example.test', VIEWER_PASSWORD, '10.21.0.1')).status).toBe(422);
    expect(await ctx.app.get(RateLimiterService).attempts(ipKey('off@example.test', '10.21.0.1'))).toBe(0);
    await attempt(OWNER_EMAIL, 'wrong-1', '10.21.0.2');
    expect((await attempt(OWNER_EMAIL, OWNER_PASSWORD, '10.21.0.2')).status).toBe(200);
    expect(await ctx.app.get(RateLimiterService).attempts(ipKey(OWNER_EMAIL, '10.21.0.2'))).toBe(0);
  });

  it('a 254 character email fits the throttle table: keys hash the email part (L5)', async () => {
    const email = `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.com`;
    expect(email).toHaveLength(254);
    const ip = '2001:0db8:85a3:0000:0000:8a2e:0370:7334';
    expect(ipKey(email, ip).length).toBeLessThan(200);
    expect(`${accountKey(null, email)}|lock`.length).toBeLessThan(120);
    expect(ipKey(email, ip)).not.toContain('aaaa');
    expect(ipKey(email.toUpperCase(), ip)).toBe(ipKey(email, ip)); // case-insensitive like the login itself
    const res = await attempt(email, 'wrong-password-1', '10.22.0.1');
    expect(res.status).toBe(422);
    expect(res.body.errors.email).toEqual(['Incorrect email or password.']);
    const keys = (await ctx.prisma.nest_rate_limits.findMany()).map((r) => r.key);
    expect(keys.some((k) => k.startsWith('login|'))).toBe(true);
    expect(keys.every((k) => !k.includes(email))).toBe(true);
  });
});
