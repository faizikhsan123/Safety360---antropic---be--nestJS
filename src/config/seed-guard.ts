import { databaseName, type AppEnv } from './env';

/** Databases a fixed password may be written to: the dev / test / throwaway databases of this project. */
const THROWAWAY_DB = /(_nest|_nest_test|_tmp)$|_(golden|bench|demo)/;

export interface SeedOptions {
  role: string;
  areaCodes: string[];
  password?: string;
  databaseUrl: string;
  nodeEnv: AppEnv['nodeEnv'];
}

/**
 * Guard of `scripts/seed-owner.ts` (fail closed). `nodeEnv` comes from `loadEnv()`, where an empty NODE_ENV means production.
 * `--password`, `--role` (other than owner) and `--areas` exist for local development and tests only: in production the
 * password would end up in shell history / the process list, and accounts are created on the Users screen. A fixed password is
 * also refused for a database that is not a known dev / test / throwaway one.
 */
export function assertSeedOptionsAllowed(options: SeedOptions): void {
  const local = options.nodeEnv === 'development' || options.nodeEnv === 'test';
  if (!local && (options.role !== 'owner' || options.areaCodes.length > 0)) {
    throw new Error('--role= / --areas= are for local development only (create accounts through the Users screen in production).');
  }
  if (options.password !== undefined) {
    if (!local) throw new Error('--password= is for local development only (it would leak through argv).');
    const name = databaseName(options.databaseUrl);
    if (!THROWAWAY_DB.test(name)) {
      throw new Error(
        `--password= is refused for database "${name}": only *_nest, *_nest_test, *_tmp, *_golden*, *_bench* and *_demo* databases.`,
      );
    }
  }
}
