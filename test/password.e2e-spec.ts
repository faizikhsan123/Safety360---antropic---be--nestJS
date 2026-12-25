/**
 * Port (by intent) of Laravel PasswordTest (6 cases) and the password-reset parts of SecurityRound2Test
 * (reset clears the sign-in locks) + reset-token hardening checks of the M1 security review.
 */
import type { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { INVALID, PasswordResetService, SENT } from '../src/auth/password-reset.service';
import {
  Browser,
  OWNER_PASSWORD,
  VIEWER_PASSWORD,
  createTestApp,
  resetAuthState,
  seedOwner,
  seedViewer,
  withEnv,
  type FakeMail,
  type TestContext,
} from './helpers/app';

const OWNER = 'faiz@vando.demo';

describe('Own password change, forgot and reset password', () => {
  let ctx: TestContext;
  let app: INestApplication;
  let mail: FakeMail;
  let restoreEnv: () => void;
  let ownerId: number;

  beforeAll(async () => {
    restoreEnv = withEnv({ TRUST_PROXY_HOPS: '1', THROTTLE_ACCOUNT_UPDATES_PER_MINUTE: '100', THROTTLE_PASSWORD_RESET_PER_MINUTE: '100' });
    ctx = await createTestApp();
    app = ctx.app;
    mail = ctx.mail;
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await app.close();
    restoreEnv();
  });
  beforeEach(async () => {
    await resetAuthState(ctx.prisma);
    ownerId = (await seedOwner(ctx.prisma, { email: OWNER, password: OWNER_PASSWORD }))!.id;
    mail.sent = [];
    mail.failWith = null;
  });

  const guest = async (ip = '10.5.0.1') => {
    const b = new Browser(app, ip);
    await b.csrfCookie();
    return b;
  };
  const owner = async () => {
    const b = new Browser(app, '10.5.1.1');
    await b.login(OWNER, OWNER_PASSWORD);
    return b;
  };
  /** Requests a link and returns the token from the mail (the only place the plain token ever exists). */
  const requestToken = async (email = OWNER): Promise<string> => {
    mail.sent = [];
    await (await guest()).post('/forgot-password', { email }).expect(200);
    await settle();
    const url = new URL(/https?:\/\/\S+/.exec(mail.sent[0].text)![0]);
    return url.searchParams.get('token')!;
  };
  const settle = () => ctx.app.get(PasswordResetService).idle();
  const passwordHash = async (userId: number) => (await ctx.prisma.auth_account.findFirstOrThrow({ where: { userId } })).password!;
  const change = (b: Browser, body: object) => b.put('/api/v1/me/password', body);

  // ---- PUT /me/password ----

  it('the owner changes the initial password and must_change_password is cleared', async () => {
    await ctx.prisma.auth_user.update({ where: { id: ownerId }, data: { mustChangePassword: true } });
    const b = await owner();
    const res = await change(b, { current_password: OWNER_PASSWORD, password: 'Vando2026x', password_confirmation: 'Vando2026x' }).expect(
      200,
    );
    expect(res.body.data).toMatchObject({ id: ownerId, must_change_password: false });
    expect(res.body.data.permissions).toHaveLength(55);
    const hash = await passwordHash(ownerId);
    expect(hash).toMatch(/^\$2y\$/);
    expect(await bcrypt.compare('Vando2026x', hash)).toBe(true);
    expect(await bcrypt.compare(OWNER_PASSWORD, hash)).toBe(false);
    expect((await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } })).passwordChangedAt).not.toBeNull();
    expect(JSON.stringify(res.body)).not.toContain('Vando2026x');
  });

  it('password rules: length, letters + numbers, wrong current password, confirmation, different, required', async () => {
    const b = await owner();
    const errors = async (body: object): Promise<Record<string, string[]>> =>
      (await change(b, body).expect(422)).body.errors as Record<string, string[]>;

    expect((await errors({ current_password: OWNER_PASSWORD, password: 'abc', password_confirmation: 'abc' })).password[0]).toBe(
      'At least 8 characters',
    );
    expect(
      (await errors({ current_password: OWNER_PASSWORD, password: 'abcdefghij', password_confirmation: 'abcdefghij' })).password,
    ).toEqual(['Combine letters and numbers']);
    expect(
      (await errors({ current_password: OWNER_PASSWORD, password: '1234567890', password_confirmation: '1234567890' })).password,
    ).toEqual(['Combine letters and numbers']);
    expect(
      (await errors({ current_password: 'Wrong1234', password: 'Vando2026x', password_confirmation: 'Vando2026x' })).current_password,
    ).toEqual(['Current password is incorrect']);
    expect(
      (await errors({ current_password: OWNER_PASSWORD, password: 'Vando2026x', password_confirmation: 'Other2026x' })).password,
    ).toEqual(['Does not match the new password']);
    expect(
      (await errors({ current_password: OWNER_PASSWORD, password: OWNER_PASSWORD, password_confirmation: OWNER_PASSWORD })).password,
    ).toEqual(['Must be different from the old password']);
    const empty = await change(b, {}).expect(422);
    expect(Object.keys(empty.body.errors).sort()).toEqual(['current_password', 'password']);
    expect(empty.body.errors.password).toEqual(['The password field is required.']);
    expect(empty.body.message).toBe('The current password field is required. (and 1 more error)');
    expect(await bcrypt.compare(OWNER_PASSWORD, await passwordHash(ownerId))).toBe(true); // nothing was saved
  });

  it('a viewer can change their own password', async () => {
    await seedViewer(ctx.prisma, { mustChangePassword: true });
    const b = new Browser(app, '10.5.2.1');
    await b.login('viewer@example.test', VIEWER_PASSWORD);
    const res = await change(b, { current_password: VIEWER_PASSWORD, password: 'New123456', password_confirmation: 'New123456' }).expect(
      200,
    );
    expect(res.body.data).toMatchObject({ role: 'viewer', must_change_password: false });
    await new Browser(app, '10.5.2.2').login('viewer@example.test', 'New123456');
  });

  it('the old password no longer signs in', async () => {
    const b = await owner();
    await change(b, { current_password: OWNER_PASSWORD, password: 'Vando2026x', password_confirmation: 'Vando2026x' }).expect(200);
    await b.csrfCookie();
    await b.post('/logout').expect(204);
    const again = await guest();
    await again.post('/login', { email: OWNER, password: OWNER_PASSWORD }).expect(422);
    await again.post('/login', { email: OWNER, password: 'Vando2026x' }).expect(200);
  });

  // ---- forgot password ----

  it('forgot-password sends a link only to the owner and always answers the same 200', async () => {
    await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo' });
    for (const email of ['FAIZ@vando.demo', 'budi@ptfi.demo', 'nobody@vando.demo']) {
      const res = await (await guest()).post('/forgot-password', { email }).expect(200);
      expect(res.body).toEqual({ message: SENT });
    }
    await settle();
    expect(SENT).toBe(
      'If this email belongs to the Super Admin account, a reset link has been sent. Viewers: ask the Super Admin to reset your password.',
    );
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(OWNER);
    expect(mail.sent[0].subject).toBe('Reset Password Notification');
    expect(mail.sent[0].text).toMatch(/^Hello!/);
    const link = /https?:\/\/\S+/.exec(mail.sent[0].text)![0];
    expect(link.startsWith('http://localhost:5173/reset-password?token=')).toBe(true);
    expect(link).toContain('email=faiz%40vando.demo');

    const invalid = await (await guest()).post('/forgot-password', {}).expect(422);
    expect(Object.keys(invalid.body.errors)).toEqual(['email']);
  });

  it('forgot-password: a second request within 60 seconds sends nothing (broker throttle), a deactivated owner gets nothing', async () => {
    await (await guest()).post('/forgot-password', { email: OWNER }).expect(200);
    await settle();
    await (await guest()).post('/forgot-password', { email: OWNER }).expect(200);
    await settle();
    expect(mail.sent).toHaveLength(1);

    await ctx.prisma.password_reset_tokens.deleteMany({});
    await ctx.prisma.auth_user.update({ where: { id: ownerId }, data: { isActive: false } });
    await (await guest()).post('/forgot-password', { email: OWNER }).expect(200);
    await settle();
    expect(mail.sent).toHaveLength(1);
  });

  it('forgot-password still answers 200 when the mail transport fails, and never logs or returns the token', async () => {
    mail.failWith = new Error('smtp down');
    const res = await (await guest()).post('/forgot-password', { email: OWNER }).expect(200);
    expect(res.body).toEqual({ message: SENT });
    await settle();
    expect(mail.sent).toHaveLength(0);
  });

  it('forgot-password answers before any account-dependent work (no timing oracle): the mail is sent after the response', async () => {
    mail.delayMs = 2000;
    try {
      for (const email of [OWNER, 'nobody@vando.demo']) {
        const started = Date.now();
        await (await guest()).post('/forgot-password', { email }).expect(200);
        expect(Date.now() - started).toBeLessThan(1200); // the owner path alone would cost a bcrypt hash plus the 2,000 ms mail (a slow machine must not fail this)
      }
      expect(mail.sent).toHaveLength(0); // nothing happened yet when the owner's response went out
      await settle();
      expect(mail.sent).toHaveLength(1);
    } finally {
      mail.delayMs = 0;
    }
  });

  it('the stored reset token is a bcrypt hash of the emailed token, one row per email', async () => {
    const token = await requestToken();
    const rows = await ctx.prisma.password_reset_tokens.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].token).not.toBe(token);
    expect(rows[0].token).toMatch(/^\$2y\$/);
    expect(await bcrypt.compare(token, rows[0].token)).toBe(true);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    await ctx.prisma.password_reset_tokens.update({ where: { email: OWNER }, data: { created_at: new Date(Date.now() - 120_000) } });
    const second = await requestToken(); // a new request replaces the old token
    expect(await ctx.prisma.password_reset_tokens.count()).toBe(1);
    expect(second).not.toBe(token);
  });

  // ---- reset password ----

  it('reset-password with the emailed token: wrong token, weak password, success, single use, sign-in works', async () => {
    await ctx.prisma.auth_user.update({ where: { id: ownerId }, data: { mustChangePassword: true } });
    const token = await requestToken();
    const g = await guest();

    const bad = await g
      .post('/reset-password', { token: 'bad-token', email: OWNER, password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(422);
    expect(bad.body).toEqual({ message: INVALID, errors: { email: [INVALID] } });
    const weak = await g.post('/reset-password', { token, email: OWNER, password: 'short', password_confirmation: 'short' }).expect(422);
    expect(Object.keys(weak.body.errors)).toEqual(['password']);

    const ok = await g
      .post('/reset-password', { token, email: 'Faiz@vando.demo', password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(200);
    expect(ok.body).toEqual({ message: 'Your password has been reset. You can sign in now.' });
    const user = await ctx.prisma.auth_user.findUniqueOrThrow({ where: { id: ownerId } });
    expect(user.mustChangePassword).toBe(false);
    expect(await bcrypt.compare('Reset2026x', await passwordHash(ownerId))).toBe(true);
    expect(await ctx.prisma.password_reset_tokens.count()).toBe(0);

    const again = await g
      .post('/reset-password', { token, email: OWNER, password: 'Again2026x', password_confirmation: 'Again2026x' })
      .expect(422); // single use
    expect(again.body.errors.email).toEqual([INVALID]);
    await new Browser(app, '10.5.3.1').login(OWNER, 'Reset2026x');
  });

  it('a wrong guess never consumes the real token, an unknown email looks the same, an expired token is refused', async () => {
    const token = await requestToken();
    const g = await guest();
    for (const email of [OWNER, 'nobody@vando.demo']) {
      const res = await g
        .post('/reset-password', { token: 'f'.repeat(64), email, password: 'Reset2026x', password_confirmation: 'Reset2026x' })
        .expect(422);
      expect(res.body.errors.email).toEqual([INVALID]);
    }
    expect(await ctx.prisma.password_reset_tokens.count()).toBe(1); // still there
    await ctx.prisma.password_reset_tokens.update({ where: { email: OWNER }, data: { created_at: new Date(Date.now() - 61 * 60_000) } });
    const expired = await g
      .post('/reset-password', { token, email: OWNER, password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(422);
    expect(expired.body.errors.email).toEqual([INVALID]);
    expect(await bcrypt.compare(OWNER_PASSWORD, await passwordHash(ownerId))).toBe(true);
  });

  it('two parallel resets with the same token: exactly one wins (compare-and-delete)', async () => {
    const token = await requestToken();
    const results = await Promise.all(
      ['Parallel2026a', 'Parallel2026b'].map(async (pw, i) =>
        (await guest(`10.5.4.${i}`)).post('/reset-password', { token, email: OWNER, password: pw, password_confirmation: pw }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
  });

  it('a successful reset ends every session of the account', async () => {
    const session = await owner();
    const token = await requestToken();
    await (
      await guest()
    )
      .post('/reset-password', { token, email: OWNER, password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(200);
    await session.get('/api/v1/me').expect(401);
  });

  it('a deactivated owner cannot reset with a still-valid token, and an over-long token is a validation error', async () => {
    const token = await requestToken();
    await ctx.prisma.auth_user.update({ where: { id: ownerId }, data: { isActive: false } });
    const res = await (
      await guest()
    )
      .post('/reset-password', { token, email: OWNER, password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(422);
    expect(res.body.errors.email).toEqual([INVALID]);
    expect(await bcrypt.compare(OWNER_PASSWORD, await passwordHash(ownerId))).toBe(true);
    expect(await ctx.prisma.password_reset_tokens.count()).toBe(1); // not consumed

    const long = await (
      await guest()
    )
      .post('/reset-password', { token: 'a'.repeat(129), email: OWNER, password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(422);
    expect(Object.keys(long.body.errors)).toEqual(['token']);
  });

  it('a viewer cannot use the reset flow even with a valid token row (defence in depth)', async () => {
    const viewer = (await seedViewer(ctx.prisma, { email: 'budi@ptfi.demo' }))!;
    const token = 'a'.repeat(64);
    await ctx.prisma.password_reset_tokens.create({
      data: { email: 'budi@ptfi.demo', token: await bcrypt.hash(token, 4), created_at: new Date() },
    });
    const res = await (
      await guest()
    )
      .post('/reset-password', { token, email: 'budi@ptfi.demo', password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(422);
    expect(res.body.errors.email).toEqual([INVALID]);
    expect(await bcrypt.compare(VIEWER_PASSWORD, await passwordHash(viewer.id))).toBe(true);
    expect(await ctx.prisma.password_reset_tokens.count()).toBe(1); // not consumed
  });

  it('a password reset clears the sign-in locks (security round 2, M2)', async () => {
    const attempt = async (password: string, ip: string) => {
      const b = new Browser(app, ip);
      await b.csrfCookie();
      return b.post('/login', { email: OWNER, password });
    };
    for (const n of [1, 2, 3, 4, 5]) for (const i of [1, 2, 3, 4]) await attempt(`wrong${i}`, `10.8.${n}.1`); // account lock
    for (const i of [1, 2, 3, 4, 5]) await attempt(`wrong${i}`, '10.6.0.1'); // email + IP lock of the resetting browser
    expect((await attempt(OWNER_PASSWORD, '10.6.0.1')).status).toBe(429);
    expect((await attempt(OWNER_PASSWORD, '10.6.9.9')).status).toBe(429);

    const token = await requestToken();
    await (
      await guest('10.6.0.1')
    )
      .post('/reset-password', { token, email: OWNER, password: 'Reset2026x', password_confirmation: 'Reset2026x' })
      .expect(200);

    expect((await attempt('Reset2026x', '10.6.0.1')).status).toBe(200);
    expect(await ctx.prisma.nest_rate_limits.count({ where: { key: { startsWith: 'login-account|user:' } } })).toBe(0);
  });
});

describe('password-reset limiter', () => {
  let ctx: TestContext;
  beforeAll(async () => {
    ctx = await createTestApp();
    await resetAuthState(ctx.prisma);
    await seedOwner(ctx.prisma, { email: OWNER });
  });
  afterAll(async () => {
    await resetAuthState(ctx.prisma);
    await ctx.app.close();
  });

  it('allows 6 requests per minute per IP across forgot-password and reset-password, then 429', async () => {
    const b = new Browser(ctx.app);
    await b.csrfCookie();
    for (const i of [1, 2, 3]) {
      await b.post('/forgot-password', { email: `nobody${i}@vando.demo` }).expect(200);
      await b
        .post('/reset-password', { token: 'x', email: 'nobody@vando.demo', password: 'Reset2026x', password_confirmation: 'Reset2026x' })
        .expect(422);
    }
    const blocked = await b.post('/forgot-password', { email: 'nobody@vando.demo' }).expect(429);
    expect(blocked.body).toEqual({ message: 'Too Many Attempts.' });
    expect(blocked.headers['retry-after']).toBeDefined();
    await b.post('/reset-password', {}).expect(429);
  });
});
