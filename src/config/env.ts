export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  authSecret: string;
  authUrl: string;
  frontendOrigin: string;
  trustProxy: boolean;
  cookieSecure: boolean;
}

const required = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
};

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
