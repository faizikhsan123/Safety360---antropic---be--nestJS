export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  authSecret: string;
  authUrl: string;
  frontendOrigin: string;
  trustProxy: boolean;
  cookieSecure: boolean;
  /** React app URL, used to build the reset-password link in the email (Laravel FRONTEND_URL). */
  frontendUrl: string;
  /** Requests per minute per signed-in user on every authenticated route (Laravel THROTTLE_API_PER_MINUTE). */
  apiPerMinute: number;
  /** PUT /me + PUT /me/password budget per signed-in user per minute (Laravel config safety360.account_updates_per_minute = 6). */
  accountUpdatesPerMinute: number;
  /** POST /forgot-password + /reset-password budget per IP per minute (Laravel limiter password-reset = 6). */
  passwordResetPerMinute: number;
  mail: MailEnv;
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

/** Reads and validates process.env once. Never log the result (it holds secrets). */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const get = (name: string) => source[name]?.trim() || undefined;
  const nodeEnv = (get('NODE_ENV') ?? 'development') as AppEnv['nodeEnv'];
  if (!['development', 'test', 'production'].includes(nodeEnv)) {
    throw new Error(`NODE_ENV must be development, test or production (got ${nodeEnv})`);
  }
  const authSecret = get('BETTER_AUTH_SECRET') ?? required('BETTER_AUTH_SECRET');
  if (authSecret.length < 32) {
    throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');
  }
  return {
    nodeEnv,
    port: Number(get('PORT') ?? 8004),
    databaseUrl: get('DATABASE_URL') ?? required('DATABASE_URL'),
    authSecret,
    authUrl: get('BETTER_AUTH_URL') ?? `http://localhost:${get('PORT') ?? 8004}`,
    frontendOrigin: get('FRONTEND_ORIGIN') ?? 'http://localhost:5173',
    trustProxy: get('TRUST_PROXY') === 'true',
    cookieSecure: nodeEnv === 'production',
    frontendUrl: (get('FRONTEND_URL') ?? 'http://localhost:5173').replace(/\/+$/, ''),
    apiPerMinute: positiveInt(get('THROTTLE_API_PER_MINUTE'), 120),
    accountUpdatesPerMinute: positiveInt(get('THROTTLE_ACCOUNT_UPDATES_PER_MINUTE'), 6),
    passwordResetPerMinute: positiveInt(get('THROTTLE_PASSWORD_RESET_PER_MINUTE'), 6),
    mail: loadMailEnv(get),
  };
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
