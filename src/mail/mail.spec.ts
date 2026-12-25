import { loadEnv } from '../config/env';
import { MailService } from './mail.service';
import { resetPasswordMail, resetPasswordUrl, signInEmailChangedMail } from './notifications';

describe('mail', () => {
  const base = { NODE_ENV: 'test', DATABASE_URL: 'postgresql://x/safety360_nest_test', BETTER_AUTH_SECRET: 'x'.repeat(40) };

  it('the log mailer renders through Nodemailer without a network and keeps the body out of production logs', async () => {
    const log = jest.fn();
    const service = new MailService(loadEnv({ ...base }));
    (service as unknown as { logger: { log: jest.Mock } }).logger = { log };
    await service.send(resetPasswordMail('owner@x.test', 'http://localhost:5173/reset-password?token=abc&email=owner%40x.test', 60));
    expect(log.mock.calls[0][0]).toContain('owner@x.test');
    expect(log.mock.calls[0][0]).toContain('token=abc'); // development / test only

    const prod = new MailService(loadEnv({ ...base, NODE_ENV: 'production' }));
    const prodLog = jest.fn();
    (prod as unknown as { logger: { log: jest.Mock } }).logger = { log: prodLog };
    await prod.send(resetPasswordMail('owner@x.test', 'http://localhost:5173/reset-password?token=abc&email=owner%40x.test', 60));
    expect(prodLog.mock.calls[0][0]).not.toContain('abc');
    expect(prodLog.mock.calls[0][0]).toContain('Reset Password Notification');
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
