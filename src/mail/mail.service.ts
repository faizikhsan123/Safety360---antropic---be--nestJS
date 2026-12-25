import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Nodemailer behind one small interface (Laravel Mail / Notification equivalent).
 *  MAIL_MAILER=log   (default) renders the mail with the JSON transport and logs recipient + subject only. The body holds
 *                    the reset link, so it is logged only with the explicit dev opt-in MAIL_LOG_BODY=true (refused at boot
 *                    in production, and ignored here as a second guard).
 *  MAIL_MAILER=smtp  sends through MAIL_HOST / MAIL_PORT / MAIL_ENCRYPTION / MAIL_USERNAME / MAIL_PASSWORD.
 * Tests replace this provider with a recorder.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  private readonly transport: Transporter;

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {
    const { mail } = env;
    this.transport =
      mail.mailer === 'smtp'
        ? createTransport({
            host: mail.host,
            port: mail.port,
            secure: mail.encryption === 'ssl',
            requireTLS: mail.encryption === 'tls',
            auth: mail.username ? { user: mail.username, pass: mail.password } : undefined,
          })
        : createTransport({ jsonTransport: true });
  }

  async send(message: MailMessage): Promise<void> {
    const { mail } = this.env;
    const info = (await this.transport.sendMail({
      from: { name: mail.fromName, address: mail.fromAddress },
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    })) as { message?: unknown };
    if (mail.mailer === 'log') {
      const rendered = typeof info.message === 'string' ? info.message.length : 0;
      const line = `(log mailer) mail to ${message.to}: ${message.subject} [rendered ${rendered} bytes, body not logged]`;
      this.logger.log(this.env.mailLogBody && this.env.nodeEnv !== 'production' ? `${line}\n${message.text}` : line);
    }
  }
}
