import { join, resolve } from 'node:path';

export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  /** Connections of the pg pool (DB_POOL_MAX, default 10, 2..50). */
  dbPoolMax: number;
  authSecret: string;
  authUrl: string;
  frontendOrigin: string;
  /**
   * Express `trust proxy` value: `false` (no proxy, req.ip is the socket peer), a hop count (TRUST_PROXY_HOPS, e.g. 2 for
   * Cloudflare + Caddy) or a list of proxy CIDRs / addresses (TRUST_PROXY_CIDRS).
   */
  trustProxy: false | number | string[];
  cookieSecure: boolean;
  /** MAIL_LOG_BODY=true prints the rendered mail text (it holds the reset link) with the log mailer. Never allowed in production. */
  mailLogBody: boolean;
  /** React app URL, used to build the reset-password link in the email (Laravel FRONTEND_URL). */
  frontendUrl: string;
  /** Requests per minute per signed-in user on every authenticated route (Laravel THROTTLE_API_PER_MINUTE). */
  apiPerMinute: number;
  /** PUT /me + PUT /me/password budget per signed-in user per minute (Laravel config safety360.account_updates_per_minute = 6). */
  accountUpdatesPerMinute: number;
  /** POST /forgot-password + /reset-password budget per IP per minute (Laravel limiter password-reset = 6). */
  passwordResetPerMinute: number;
  /** POST routes that create rows or upload files, per signed-in user and route (Laravel limiter `create`, THROTTLE_CREATE_PER_MINUTE = 30). */
  createPerMinute: number;
  /** Tech Docs uploads per signed-in user (Laravel limiter `uploads`, THROTTLE_UPLOAD_PER_MINUTE = 10). Used from M10. */
  uploadPerMinute: number;
  /** Heavy reads (analytics, statistics, dashboard) per signed-in user and route (Laravel limiter `heavy-read`, THROTTLE_HEAVY_PER_MINUTE = 60). */
  heavyPerMinute: number;
  /** Exports (M10b): Laravel `config safety360.exports` plus the Chromium settings of the PDF renderer. */
  exports: ExportsEnv;
  /** Private file root (STORAGE_ROOT). Same relative layout as Laravel storage/app/private; default `<cwd>/storage/private`. */
  storageRoot: string;
  mail: MailEnv;
}

export interface ExportsEnv {
  /** Rows of an xlsx export (EXPORT_MAX_ROWS, Laravel 20,000). */
  maxRows: number;
  /** Rows of a PDF export (EXPORT_PDF_MAX_ROWS, Laravel 1,000). */
  pdfMaxRows: number;
  /** Exports per signed-in user per minute (Laravel limiter `exports`, THROTTLE_EXPORT_PER_MINUTE = 5). */
  perMinute: number;
  /** Seconds the one-export-at-a-time lock of a user lives at most (Laravel lock_seconds = 60). */
  lockSeconds: number;
  /** PDF renders at the same time in this process (EXPORT_PDF_CONCURRENCY, default 2). */
  pdfConcurrency: number;
  /** Hard time limit of one PDF render in milliseconds (EXPORT_PDF_TIMEOUT_MS, default 30,000). */
  pdfTimeoutMs: number;
  /** Chromium / Chrome / Edge binary (CHROMIUM_PATH); unset = the browser Puppeteer downloaded. */
  chromiumPath: string | undefined;
  /** CHROMIUM_NO_SANDBOX=true adds --no-sandbox. Only for containers that cannot give Chromium a sandbox; see README. */
  chromiumNoSandbox: boolean;
}

/** Laravel MAIL_* names. "log" (default) renders the mail with Nodemailer's JSON transport and logs it; "smtp" sends it. */
export interface MailEnv {
  mailer: 'log' | 'smtp';
  host: string;
  port: number;
  /** none = plain / STARTTLS when offered, ssl = implicit TLS (port 465). */
  encryption: 'none' | 'tls' | 'ssl';
  username?: string;
  password?: string;
  fromAddress: string;
  fromName: string;
}

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
};

const positiveInt = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

function loadMailEnv(get: (name: string) => string | undefined): MailEnv {
  const mailer = get('MAIL_MAILER') ?? 'log';
  if (mailer !== 'log' && mailer !== 'smtp') throw new Error(`MAIL_MAILER must be log or smtp (got ${mailer})`);
  const encryption = get('MAIL_ENCRYPTION') ?? 'none';
  if (!['none', 'tls', 'ssl'].includes(encryption)) throw new Error('MAIL_ENCRYPTION must be none, tls or ssl');
  const host = get('MAIL_HOST') ?? '127.0.0.1';
  if (mailer === 'smtp' && !get('MAIL_HOST')) throw new Error('MAIL_HOST is required when MAIL_MAILER=smtp');
  return {
    mailer,
    host,
    port: positiveInt(get('MAIL_PORT'), 587),
    encryption: encryption as MailEnv['encryption'],
    username: get('MAIL_USERNAME'),
    password: get('MAIL_PASSWORD'),
    fromAddress: get('MAIL_FROM_ADDRESS') ?? 'no-reply@example.com',
    fromName: get('MAIL_FROM_NAME') ?? 'SAFETY360',
  };
}

const MAX_PROXY_HOPS = 5;
const CIDR = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]+)(?:\/\d{1,3})?$/;
const PROXY_KEYWORDS = ['loopback', 'linklocal', 'uniquelocal'];

/**
 * TRUST_PROXY_HOPS (integer 0..5) or TRUST_PROXY_CIDRS (comma separated addresses / CIDRs / loopback|linklocal|uniquelocal),
 * not both. The legacy TRUST_PROXY=true means one hop. A bare `true` for Express would trust every X-Forwarded-For entry, so
 * it is never produced.
 */
function loadTrustProxy(get: (name: string) => string | undefined): { value: AppEnv['trustProxy']; explicit: boolean } {
  const hopsRaw = get('TRUST_PROXY_HOPS');
  const cidrRaw = get('TRUST_PROXY_CIDRS');
  if (hopsRaw !== undefined && cidrRaw !== undefined) throw new Error('Set only one of TRUST_PROXY_HOPS and TRUST_PROXY_CIDRS');
  if (cidrRaw !== undefined) {
    const list = cidrRaw
      .split(',')
      .map((v) => v.trim())
      .filter((v) => v !== '');
    if (list.length === 0 || list.some((v) => !PROXY_KEYWORDS.includes(v) && !CIDR.test(v))) {
      throw new Error('TRUST_PROXY_CIDRS must be a comma separated list of IP addresses / CIDRs');
    }
    return { value: list, explicit: true };
  }
  if (hopsRaw !== undefined) {
    const hops = Number(hopsRaw);
    if (!/^\d+$/.test(hopsRaw) || hops > MAX_PROXY_HOPS) throw new Error(`TRUST_PROXY_HOPS must be an integer from 0 to ${MAX_PROXY_HOPS}`);
    return { value: hops === 0 ? false : hops, explicit: true };
  }
  const legacy = get('TRUST_PROXY');
  if (legacy !== undefined) return { value: legacy === 'true' ? 1 : false, explicit: false };
  return { value: false, explicit: false };
}

const isHttps = (url: string): boolean => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

/** Production refuses to boot on a configuration that is unsafe or clearly inconsistent. All problems are listed at once. */
function assertProductionSafe(env: AppEnv, trust: { explicit: boolean }): void {
  const problems: string[] = [];
  if (env.mail.mailer === 'log') problems.push('MAIL_MAILER=log does not deliver mail (reset links would never arrive); use smtp');
  if (env.mailLogBody) problems.push('MAIL_LOG_BODY must not be enabled');
  if (env.authSecret.includes('CHANGE_ME')) problems.push('BETTER_AUTH_SECRET still contains the CHANGE_ME placeholder');
  for (const [name, value] of [
    ['BETTER_AUTH_URL', env.authUrl],
    ['FRONTEND_ORIGIN', env.frontendOrigin],
    ['FRONTEND_URL', env.frontendUrl],
  ] as const) {
    if (!isHttps(value)) problems.push(`${name} must be an https:// URL`);
  }
  if (!trust.explicit) {
    problems.push('set TRUST_PROXY_HOPS (e.g. 2 for Cloudflare + Caddy) or TRUST_PROXY_CIDRS: without it every client shares the proxy IP');
  } else if (env.trustProxy === false) {
    problems.push(
      'TRUST_PROXY_HOPS=0 behind an https front is inconsistent: the API speaks plain HTTP, so a proxy terminates TLS and every client would share its IP',
    );
  }
  if (problems.length > 0) throw new Error(`Refusing to start in production:\n - ${problems.join('\n - ')}`);
}

/** Reads and validates process.env once. Never log the result (it holds secrets). */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const get = (name: string) => source[name]?.trim() || undefined;
  // Fail closed: a missing NODE_ENV is production (strict checks, secure cookies, no Swagger), never development.
  const nodeEnv = (get('NODE_ENV') ?? 'production') as AppEnv['nodeEnv'];
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error(`NODE_ENV must be development, test or production (got ${nodeEnv})`);
  }
  const authSecret = get('BETTER_AUTH_SECRET') ?? required('BETTER_AUTH_SECRET');
  if (authSecret.length < 32) {
    throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');
  }
  const trust = loadTrustProxy(get);
  const env: AppEnv = {
    nodeEnv,
    port: Number(get('PORT') ?? 8004),
    databaseUrl: get('DATABASE_URL') ?? required('DATABASE_URL'),
    dbPoolMax: Math.min(Math.max(positiveInt(get('DB_POOL_MAX'), 10), 2), 50),
    authSecret,
    authUrl: get('BETTER_AUTH_URL') ?? `http://localhost:${get('PORT') ?? 8004}`,
    frontendOrigin: get('FRONTEND_ORIGIN') ?? 'http://localhost:5173',
    trustProxy: trust.value,
    cookieSecure: nodeEnv === 'production',
    mailLogBody: get('MAIL_LOG_BODY') === 'true',
    frontendUrl: (get('FRONTEND_URL') ?? 'http://localhost:5173').replace(/\/+$/, ''),
    apiPerMinute: positiveInt(get('THROTTLE_API_PER_MINUTE'), 120),
    accountUpdatesPerMinute: positiveInt(get('THROTTLE_ACCOUNT_UPDATES_PER_MINUTE'), 6),
    passwordResetPerMinute: positiveInt(get('THROTTLE_PASSWORD_RESET_PER_MINUTE'), 6),
    createPerMinute: positiveInt(get('THROTTLE_CREATE_PER_MINUTE'), 30),
    uploadPerMinute: positiveInt(get('THROTTLE_UPLOAD_PER_MINUTE'), 10),
    heavyPerMinute: positiveInt(get('THROTTLE_HEAVY_PER_MINUTE'), 60),
    exports: {
      maxRows: positiveInt(get('EXPORT_MAX_ROWS'), 20000),
      pdfMaxRows: positiveInt(get('EXPORT_PDF_MAX_ROWS'), 1000),
      perMinute: positiveInt(get('THROTTLE_EXPORT_PER_MINUTE'), 5),
      lockSeconds: positiveInt(get('EXPORT_LOCK_SECONDS'), 60),
      pdfConcurrency: positiveInt(get('EXPORT_PDF_CONCURRENCY'), 2),
      pdfTimeoutMs: positiveInt(get('EXPORT_PDF_TIMEOUT_MS'), 30_000),
      chromiumPath: get('CHROMIUM_PATH'),
      chromiumNoSandbox: get('CHROMIUM_NO_SANDBOX') === 'true',
    },
    storageRoot: resolve(get('STORAGE_ROOT') ?? join(process.cwd(), 'storage', 'private')),
    mail: loadMailEnv(get),
  };
  if (nodeEnv === 'production') assertProductionSafe(env, trust);
  return env;
}

/** Name of the database in a postgres URL (used by safety guards). */
export function databaseName(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
}

/**
 * The Laravel dev database must never be used by this app. Guard used by the seed script, tests and boot.
 */
export function assertNotLaravelDevDb(url: string): void {
  if (databaseName(url) === 'safety360') {
    throw new Error('Refusing to use the Laravel dev database "safety360". Use safety360_nest.');
  }
}
