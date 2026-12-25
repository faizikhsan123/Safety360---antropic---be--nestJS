import { loadEnv } from '../config/env';
import { MailService } from './mail.service';
import { resetPasswordMail, resetPasswordUrl, signInEmailChangedMail } from './notifications';

describe('mail', () => {
  const base = { NODE_ENV: 'test', DATABASE_URL: 'postgresql://x/safety360_nest_test', BETTER_AUTH_SECRET: 'x'.repeat(40) };

  it('the log mailer renders through Nodemailer without a network and never logs the body by default', async () => {
    const url = 'http://localhost:5173/reset-password?token=abc&email=owner%40x.test';
    const record = (service: MailService) => {
      const log = jest.fn();
      (service as unknown as { logger: { log: jest.Mock } }).logger = { log };
      return log;
    };

    const plain = new MailService(loadEnv({ ...base }));
    const plainLog = record(plain);
    await plain.send(resetPasswordMail('owner@x.test', url, 60));
    expect(plainLog.mock.calls[0][0]).toContain('owner@x.test');
    expect(plainLog.mock.calls[0][0]).toContain('Reset Password Notification');
    expect(plainLog.mock.calls[0][0]).not.toContain('abc'); // no token, no link
    expect(plainLog.mock.calls[0][0]).not.toContain('reset-password?');

    const optIn = new MailService(loadEnv({ ...base, MAIL_LOG_BODY: 'true' }));
    const optInLog = record(optIn);
    await optIn.send(resetPasswordMail('owner@x.test', url, 60));
    expect(optInLog.mock.calls[0][0]).toContain('token=abc'); // explicit development opt-in only
  });

  it('NODE_ENV defaults to production (fails closed) and production refuses an unsafe configuration', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      MAIL_MAILER: 'smtp',
      MAIL_HOST: 'smtp.x.test',
      BETTER_AUTH_SECRET: 'r4nd0m'.repeat(8),
      BETTER_AUTH_URL: 'https://api.x.test',
      FRONTEND_ORIGIN: 'https://app.x.test',
      FRONTEND_URL: 'https://app.x.test',
      TRUST_PROXY_HOPS: '2',
    };
    const ok = loadEnv(prod);
    expect(ok).toMatchObject({ nodeEnv: 'production', cookieSecure: true, trustProxy: 2 });
    const withoutNodeEnv = { ...prod, NODE_ENV: undefined };
    expect(loadEnv(withoutNodeEnv).nodeEnv).toBe('production');
    expect(() => loadEnv({ ...withoutNodeEnv, MAIL_MAILER: 'log', MAIL_HOST: undefined })).toThrow('MAIL_MAILER=log');
    expect(() => loadEnv({ ...prod, BETTER_AUTH_SECRET: 'CHANGE_ME_'.repeat(4) })).toThrow('CHANGE_ME');
    expect(() => loadEnv({ ...prod, BETTER_AUTH_URL: 'http://api.x.test' })).toThrow('BETTER_AUTH_URL must be an https');
    expect(() => loadEnv({ ...prod, FRONTEND_ORIGIN: 'http://app.x.test' })).toThrow('FRONTEND_ORIGIN must be an https');
    expect(() => loadEnv({ ...prod, MAIL_LOG_BODY: 'true' })).toThrow('MAIL_LOG_BODY');
    expect(() => loadEnv({ ...prod, TRUST_PROXY_HOPS: undefined })).toThrow('TRUST_PROXY_HOPS');
    expect(() => loadEnv({ ...prod, TRUST_PROXY_HOPS: '0' })).toThrow('inconsistent');
    expect(() => loadEnv({ ...prod, TRUST_PROXY_HOPS: undefined, TRUST_PROXY: 'true' })).toThrow('TRUST_PROXY_HOPS'); // legacy flag is not enough
  });

  it('TRUST_PROXY_HOPS / TRUST_PROXY_CIDRS are validated and map to Express values', () => {
    expect(loadEnv({ ...base }).trustProxy).toBe(false);
    expect(loadEnv({ ...base, TRUST_PROXY_HOPS: '2' }).trustProxy).toBe(2);
    expect(loadEnv({ ...base, TRUST_PROXY_HOPS: '0' }).trustProxy).toBe(false);
    expect(loadEnv({ ...base, TRUST_PROXY: 'true' }).trustProxy).toBe(1); // legacy alias, development only
    expect(loadEnv({ ...base, TRUST_PROXY_CIDRS: '10.0.0.0/8, 172.16.0.1,loopback' }).trustProxy).toEqual([
      '10.0.0.0/8',
      '172.16.0.1',
      'loopback',
    ]);
    expect(() => loadEnv({ ...base, TRUST_PROXY_HOPS: '9' })).toThrow('TRUST_PROXY_HOPS');
    expect(() => loadEnv({ ...base, TRUST_PROXY_HOPS: 'two' })).toThrow('TRUST_PROXY_HOPS');
    expect(() => loadEnv({ ...base, TRUST_PROXY_CIDRS: 'not-an-ip!' })).toThrow('TRUST_PROXY_CIDRS');
    expect(() => loadEnv({ ...base, TRUST_PROXY_HOPS: '1', TRUST_PROXY_CIDRS: '10.0.0.0/8' })).toThrow('only one');
  });

  it('the reset URL and the two notifications match the Laravel wording', () => {
    expect(resetPasswordUrl('http://localhost:5173', 'tok', 'faiz@vando.demo')).toBe(
      'http://localhost:5173/reset-password?token=tok&email=faiz%40vando.demo',
    );
    const reset = resetPasswordMail('a@x.test', 'http://u', 60);
    expect(reset.text).toContain('This password reset link will expire in 60 minutes.');
    const changed = signInEmailChangedMail('old@x.test', 'new@x.test');
    expect(changed).toMatchObject({ to: 'old@x.test', subject: 'Your SAFETY360 sign-in email was changed' });
    expect(changed.text).toContain('Your SAFETY360 sign-in email was changed to new@x.test.');
    expect(changed.html).not.toContain('<script');
  });

  it('MAIL_* env: smtp needs a host, unknown values are refused', () => {
    expect(() => loadEnv({ ...base, MAIL_MAILER: 'smtp' })).toThrow('MAIL_HOST');
    expect(() => loadEnv({ ...base, MAIL_MAILER: 'sendmail' })).toThrow('MAIL_MAILER');
    expect(loadEnv({ ...base, MAIL_MAILER: 'smtp', MAIL_HOST: 'smtp.x.test', MAIL_PORT: '2525' }).mail).toMatchObject({
      mailer: 'smtp',
      host: 'smtp.x.test',
      port: 2525,
    });
  });
});
