import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import type { Request } from 'express';
import { Inject } from '@nestjs/common';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { validationException } from '../common/validation/validation-factory';
import { MailService } from '../mail/mail.service';
import { resetPasswordMail, resetPasswordUrl } from '../mail/notifications';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { clearKeysFor } from './facade/login-throttle';
import { RateLimiterService } from './facade/rate-limiter.service';
import { hashPassword } from './password';
import { ROLE_OWNER } from './permissions';

export const SENT =
  'If this email belongs to the Super Admin account, a reset link has been sent. Viewers: ask the Super Admin to reset your password.';
export const INVALID = 'This password reset link is invalid or has expired.';
export const RESET_DONE = 'Your password has been reset. You can sign in now.';

/** config/auth.php passwords.users: tokens live 60 minutes, a new link is not sent within 60 seconds of the last one. */
const EXPIRE_MINUTES = 60;
const THROTTLE_SECONDS = 60;

/**
 * "Forgot password?" for the main account only (read-only users ask the owner). Port of PasswordResetController and the
 * Password broker over `password_reset_tokens` (email PK, bcrypt-hashed token, created_at).
 *
 * Token handling: 256 random bits (hex), only the bcrypt hash is stored (a database leak does not give working links), one
 * row per email (a new request replaces the old token), 60 minute expiry, single use: the row is removed with a
 * compare-and-delete inside the same transaction that changes the password, so two parallel resets cannot both win and a
 * failed attempt (wrong token) never consumes the real one.
 */
@Injectable()
export class PasswordResetService implements OnModuleDestroy {
  private readonly logger = new Logger(PasswordResetService.name);
  /** Compared against when the email is unknown so both paths cost one bcrypt check. Computed once. */
  private dummyHash: Promise<string> | null = null;
  private readonly pending = new Set<Promise<void>>();

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly mail: MailService,
    private readonly limiter: RateLimiterService,
  ) {}

  private findByEmail(email: string) {
    return this.prisma.auth_user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' }, deletedAt: null },
      select: { id: true, email: true, role: true, isActive: true },
    });
  }

  /**
   * "Forgot password?" answers before any account-dependent work happens: lookup, throttle check, bcrypt, DB write and mail
   * all run after the response, so owner / viewer / unknown emails have the same latency (no timing oracle). The caller
   * only gets `void`; failures are logged without the address or token.
   */
  requestLink(email: string): void {
    const task = this.deliverLink(email)
      .catch((error: unknown) => this.logger.error(`Reset link delivery failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => this.pending.delete(task));
    this.pending.add(task);
  }

  /** Resolves when every background delivery has finished (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  async onModuleDestroy(): Promise<void> {
    await this.idle();
  }

  /** The actual work of "forgot password"; resolves the same way for every email. */
  private async deliverLink(email: string): Promise<void> {
    const user = await this.findByEmail(email);
    if (!user || !user.isActive || user.role !== ROLE_OWNER) return;

    const recent = await this.prisma.password_reset_tokens.findUnique({ where: { email: user.email } });
    if (recent?.created_at && Date.now() - recent.created_at.getTime() < THROTTLE_SECONDS * 1000) return; // RESET_THROTTLED

    const token = randomBytes(32).toString('hex');
    const hash = await hashPassword(token); // once
    const now = new Date();
    await this.prisma.password_reset_tokens.upsert({
      where: { email: user.email },
      create: { email: user.email, token: hash, created_at: now },
      update: { token: hash, created_at: now },
    });
    try {
      await this.mail.send(resetPasswordMail(user.email, resetPasswordUrl(this.env.frontendUrl, token, user.email), EXPIRE_MINUTES));
    } catch (error) {
      this.logger.error(`Reset mail failed: ${error instanceof Error ? error.message : String(error)}`); // never log the token
    }
  }

  async reset(input: { email: string; token: string; password: string }, req: Pick<Request, 'ip'>): Promise<void> {
    const user = await this.findByEmail(input.email);
    const record = user ? await this.prisma.password_reset_tokens.findUnique({ where: { email: user.email } }) : null;

    const fresh =
      user?.isActive === true && record?.created_at != null && Date.now() < record.created_at.getTime() + EXPIRE_MINUTES * 60_000;
    const hash = fresh && record ? record.token : await this.dummy();
    const tokenOk = await bcrypt.compare(input.token, hash); // one bcrypt check on every path
    if (!user || !user.isActive || !record || !fresh || !tokenOk) throw validationException({ email: [INVALID] });
    if (user.role !== ROLE_OWNER) throw validationException({ email: [INVALID] }); // defence in depth: viewers have no reset flow

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.password_reset_tokens.deleteMany({ where: { email: record.email, token: record.token } });
      if (claimed.count !== 1) throw validationException({ email: [INVALID] }); // somebody else used it first
      await this.users.setPassword(user.id, input.password, false, tx);
    });
    await this.users.endSessions(user.id);

    // Security round 2 (M2): whoever proved control of the mailbox is not kept out by sign-in locks.
    for (const key of clearKeysFor(user.id, input.email, user.email, req.ip)) await this.limiter.clear(key);
  }

  private dummy(): Promise<string> {
    return (this.dummyHash ??= bcrypt.hash(randomBytes(20).toString('hex'), 12));
  }
}
