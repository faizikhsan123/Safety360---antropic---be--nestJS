import { createHmac, timingSafeEqual } from 'node:crypto';

/** Mirrors config/safety360.php 'login' (K17, M2, security round 2). */
export const LOGIN_LIMITS = {
  maxAttempts: 5,
  decaySeconds: 60,
  accountMaxAttempts: 20,
  accountWindowSeconds: 3600,
  accountLockSeconds: 900,
  perIpPerMinute: 30,
  deviceCookie: 's360_device',
  deviceCookieDays: 180,
} as const;

/** login|{email}|{ip}  (5 failures -> 60 s) */
export const ipKey = (email: string, ip: string | undefined): string => `login|${email.toLowerCase()}|${ip ?? ''}`;

/** login-account|user:{id}, or login-account|{email} for an unknown email (so guessing emails is limited too). */
export const accountKey = (userId: number | null, email: string): string =>
  userId !== null ? `login-account|user:${userId}` : `login-account|${email.toLowerCase()}`;

/** HMAC of the user id (known-device cookie, OWASP "device cookie"). */
export const deviceToken = (userId: number, secret: string): string =>
  createHmac('sha256', secret).update(`known-device|${userId}`).digest('hex');

export const isKnownDevice = (cookie: unknown, userId: number, secret: string): boolean => {
  if (typeof cookie !== 'string') return false;
  const expected = Buffer.from(deviceToken(userId, secret));
  const given = Buffer.from(cookie);
  return given.length === expected.length && timingSafeEqual(given, expected);
};

/**
 * LoginThrottle::clearFor: after a successful password reset the account counters and locks (id and email based) and the
 * email + IP lock of the requesting browser are cleared, so whoever proved control of the mailbox is not kept out.
 */
export function clearKeysFor(userId: number, requestEmail: string, userEmail: string, ip: string | undefined): string[] {
  const keys = new Set([
    accountKey(userId, requestEmail),
    accountKey(null, requestEmail),
    accountKey(null, userEmail),
    ipKey(requestEmail, ip),
    ipKey(userEmail, ip),
  ]);
  return [...keys].flatMap((key) => [key, `${key}|lock`]);
}
