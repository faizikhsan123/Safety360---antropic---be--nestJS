import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';

export const XSRF_COOKIE = 'XSRF-TOKEN';
export const XSRF_HEADER = 'x-xsrf-token';
export const CSRF_MISMATCH_MESSAGE = 'CSRF token mismatch.';

/**
 * Signed double-submit token: `${random}.${hmac(random)}`. The cookie is JS-readable (axios copies it into the
 * X-XSRF-TOKEN header). The HMAC stops a sibling subdomain from planting a token of its own choice.
 */
export function issueCsrfToken(secret: string): string {
  const random = randomBytes(24).toString('base64url');
  return `${random}.${sign(random, secret)}`;
}

const sign = (value: string, secret: string): string => createHmac('sha256', secret).update(`xsrf|${value}`).digest('base64url');

const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

export function csrfTokenMatches(cookie: unknown, header: unknown, secret: string): boolean {
  if (typeof cookie !== 'string' || typeof header !== 'string' || cookie === '' || !safeEqual(cookie, header)) {
    return false;
  }
  const [random, signature] = cookie.split('.');
  return !!random && !!signature && safeEqual(signature, sign(random, secret));
}
