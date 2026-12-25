import type { Request } from 'express';
import type { AppEnv } from '../../config/env';

/**
 * Absolute URL (no query string) of the current route for pagination links, built from the configured public base
 * (BETTER_AUTH_URL) and NOT from the Host / X-Forwarded-* headers, which a client can set to anything (link poisoning).
 */
export function publicPath(env: Pick<AppEnv, 'authUrl'>, req: Pick<Request, 'originalUrl'>): string {
  return `${env.authUrl.replace(/\/+$/, '')}${req.originalUrl.split('?')[0]}`;
}
