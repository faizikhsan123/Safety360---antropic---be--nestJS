import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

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

/**
 * The email part of a throttle key is hashed: emails can be 254 characters, which would not fit nest_rate_limits.key
 * (varchar 255) once prefixes, the IP and the `|lock` suffix are added, and raw addresses do not belong in a counter table.
 */
const emailDigest = (email: string): string => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');

/** login|sha256({email})|{ip}  (5 failures -> 60 s). The longest key is about 130 characters. */
export const ipKey = (email: string, ip: string | undefined): string => `login|${emailDigest(email)}|${(ip ?? '').slice(0, 64)}`;

/** login-account|user:{id}, or login-account|sha256({email}) for an unknown email (so guessing emails is limited too). */
export const accountKey = (userId: number | null, email: string): string =>
  userId !== null ? `login-account|user:${userId}` : `login-account|${emailDigest(email)}`;

/** What the known-device cookie is bound to. A password change / reset moves `passwordChangedAt` and so kills old cookies. */
export interface DeviceSubject {
  id: number;
  passwordChangedAt: Date | null;
}

const epochSeconds = (date: Date | null): number => (date ? Math.floor(date.getTime() / 1000) : 0);
const deviceMac = (payload: string, secret: string): string =>
  createHmac('sha256', secret).update(`known-device|v2|${payload}`).digest('hex');

/**
 * Known-device cookie (OWASP "device cookie"): `{userId}.{expiresAtEpoch}.{passwordChangedAtEpoch}.{hmac}`. The HMAC covers
 * all three fields, so the cookie is tied to one user, expires on its own (180 days, same as the cookie Max-Age) and stops
 * working the moment that user's password changes. Cookie-safe characters only.
 */
export const deviceToken = (subject: DeviceSubject, secret: string, nowMs: number = Date.now()): string => {
  const expires = Math.floor(nowMs / 1000) + LOGIN_LIMITS.deviceCookieDays * 24 * 60 * 60;
  const payload = `${subject.id}.${expires}.${epochSeconds(subject.passwordChangedAt)}`;
  return `${payload}.${deviceMac(payload, secret)}`;
};

export const isKnownDevice = (cookie: unknown, subject: DeviceSubject, secret: string, nowMs: number = Date.now()): boolean => {
  if (typeof cookie !== 'string' || cookie.length > 200) return false;
  const match = /^(\d+)\.(\d+)\.(\d+)\.([0-9a-f]{64})$/.exec(cookie);
  if (!match) return false;
  const [, id, expires, changed, mac] = match;
  const expected = Buffer.from(deviceMac(`${id}.${expires}.${changed}`, secret));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  return Number(id) === subject.id && Number(expires) > nowMs / 1000 && Number(changed) === epochSeconds(subject.passwordChangedAt);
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
