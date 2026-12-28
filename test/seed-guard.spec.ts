import { loadEnv } from '../src/config/env';
import { assertSeedOptionsAllowed } from '../src/config/seed-guard';

const url = (db: string) => `postgresql://u:p@127.0.0.1:5432/${db}?schema=public`;
const base = { role: 'owner', areaCodes: [] as string[], databaseUrl: url('safety360_nest') };

describe('seed-owner guard (fail closed)', () => {
  it('treats an empty / missing NODE_ENV as production', () => {
    const env = { BETTER_AUTH_SECRET: 'x'.repeat(40), DATABASE_URL: url('safety360_nest') };
    expect(() => assertSeedOptionsAllowed({ ...base, password: 'pw', nodeEnv: 'production' })).toThrow(/local development only/);
    // loadEnv itself falls back to production for an empty NODE_ENV (and then refuses the unsafe config)
    expect(() => loadEnv({ ...env, NODE_ENV: '' })).toThrow();
  });

  it('refuses --password, --role and --areas in production', () => {
    expect(() => assertSeedOptionsAllowed({ ...base, nodeEnv: 'production', password: 'pw' })).toThrow(/argv/);
    expect(() => assertSeedOptionsAllowed({ ...base, nodeEnv: 'production', role: 'admin', areaCodes: ['GAS'] })).toThrow(/Users screen/);
    expect(() => assertSeedOptionsAllowed({ ...base, nodeEnv: 'production', areaCodes: ['GAS'] })).toThrow(/Users screen/);
  });

  it('allows a random-password Super Admin in production', () => {
    expect(() => assertSeedOptionsAllowed({ ...base, nodeEnv: 'production' })).not.toThrow();
  });

  it('allows the options in development and test on dev / test / throwaway databases', () => {
    for (const db of ['safety360_nest', 'safety360_nest_test', 'safety360_golden_laravel', 'safety360_bench', 'safety360_demo', 'x_tmp']) {
      for (const nodeEnv of ['development', 'test'] as const) {
        expect(() =>
          assertSeedOptionsAllowed({ role: 'admin', areaCodes: ['GAS'], password: 'pw', databaseUrl: url(db), nodeEnv }),
        ).not.toThrow();
      }
    }
  });

  it('refuses a fixed password on any other database', () => {
    for (const db of ['safety360_prod', 'safety360', 'customer_live', 'safety360_nest_old']) {
      expect(() => assertSeedOptionsAllowed({ ...base, nodeEnv: 'development', password: 'pw', databaseUrl: url(db) })).toThrow(
        /refused for database/,
      );
    }
  });
});
