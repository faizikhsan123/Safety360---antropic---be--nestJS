/**
 * M11c benchmark, database step. Two THROWAWAY databases, never the dev ones:
 *   safety360_bench_laravel  (migrated + seeded by Laravel, see README.md)
 *   safety360_bench_nest     (CREATE DATABASE ... TEMPLATE safety360_bench_laravel, + nest-owned SQL + users -> auth_user)
 *
 *   npx ts-node scripts/bench/setup-db.ts --create   # empty safety360_bench_laravel (drops an old one)
 *   npx ts-node scripts/bench/setup-db.ts --clone    # enrich + clone to safety360_bench_nest + copy users
 *   npx ts-node scripts/bench/setup-db.ts --drop     # drop both
 *   npx ts-node scripts/bench/setup-db.ts --log=on|off   # per-database statement logging (used for the query-count pass)
 *
 * The admin connection (host, user, password) comes from BENCH_ADMIN_URL or DATABASE_URL (.env). Only those two names are ever touched.
 */
import { config } from 'dotenv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { applyNestSql } from '../apply-nest-sql';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true });

export const LARAVEL_DB = 'safety360_bench_laravel';
export const NEST_DB = 'safety360_bench_nest';

export function adminUrl(db: string): string {
  const base = process.env.BENCH_ADMIN_URL ?? process.env.DATABASE_URL;
  if (!base) throw new Error('Set BENCH_ADMIN_URL or DATABASE_URL (host, user and password are taken from it).');
  const url = new URL(base);
  url.pathname = `/${db}`;
  url.search = '';
  return url.toString();
}

function assertBench(name: string): void {
  if (!/^safety360_bench_(laravel|nest)$/.test(name)) throw new Error(`Refusing to touch database "${name}".`);
}

async function withClient<T>(db: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: adminUrl(db) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function main(): Promise<void> {
  assertBench(LARAVEL_DB);
  assertBench(NEST_DB);
  const flag = (name: string): string | undefined => process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));

  if (flag('drop')) {
    await withClient('postgres', async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${NEST_DB} WITH (FORCE)`);
      await c.query(`DROP DATABASE IF EXISTS ${LARAVEL_DB} WITH (FORCE)`);
    });
    console.log('Dropped the benchmark databases.');
    return;
  }
  const log = flag('log');
  if (log) {
    const mode = log.endsWith('=on') ? '0' : 'DEFAULT';
    await withClient('postgres', async (c) => {
      for (const db of [LARAVEL_DB, NEST_DB]) {
        const exists = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [db]);
        if (exists.rowCount)
          await c.query(
            `ALTER DATABASE ${db} ${mode === 'DEFAULT' ? 'RESET log_min_duration_statement' : `SET log_min_duration_statement = ${mode}`}`,
          );
      }
    });
    console.log(
      `log_min_duration_statement for the benchmark databases: ${mode === 'DEFAULT' ? 'default' : '0 (every statement with its duration)'}`,
    );
    return;
  }
  if (flag('create')) {
    await withClient('postgres', async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${NEST_DB} WITH (FORCE)`);
      await c.query(`DROP DATABASE IF EXISTS ${LARAVEL_DB} WITH (FORCE)`);
      await c.query(`CREATE DATABASE ${LARAVEL_DB}`);
    });
    console.log(`Created empty ${LARAVEL_DB}.`);
    return;
  }
  if (!flag('clone')) throw new Error('Use --create, --clone, --log=on|off or --drop.');

  await withClient('postgres', async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${NEST_DB} WITH (FORCE)`);
  });
  await withClient(LARAVEL_DB, async (c) => {
    // Same decimal enrichment as the golden diff, so both servers return identical bodies.
    await c.query(readFileSync(join(__dirname, '..', 'golden', 'enrich.sql'), 'utf8'));
    await c.query("UPDATE users SET email = 'owner@bench.test', must_change_password = false WHERE id = (SELECT min(id) FROM users)");
  });
  await withClient('postgres', async (c) => {
    await c.query(`CREATE DATABASE ${NEST_DB} TEMPLATE ${LARAVEL_DB}`);
  });
  const nestUrl = adminUrl(NEST_DB);
  const applied = await applyNestSql(nestUrl);
  console.log(`Applied ${applied.length} nest-owned SQL file(s).`);

  const source = new Client({ connectionString: adminUrl(LARAVEL_DB) });
  const target = new Client({ connectionString: nestUrl });
  await source.connect();
  await target.connect();
  try {
    const users = await source.query<{
      id: string;
      name: string;
      email: string;
      password: string;
      is_active: boolean;
      must_change_password: boolean;
      password_changed_at: Date | null;
      deleted_at: Date | null;
      role: string | null;
    }>(`SELECT u.id, u.name, u.email, u.password, u.is_active, u.must_change_password, u.password_changed_at, u.deleted_at,
               (SELECT r.name FROM model_has_roles m JOIN roles r ON r.id = m.role_id
                 WHERE m.model_id = u.id AND m.model_type = 'App\\Models\\User' LIMIT 1) AS role
          FROM users u ORDER BY u.id`);
    for (const u of users.rows) {
      await target.query(
        `INSERT INTO auth_user (id, name, email, "emailVerified", role, "isActive", "mustChangePassword", "passwordChangedAt", "deletedAt")
         OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8)`,
        [u.id, u.name, u.email, u.role ?? 'viewer', u.is_active, u.must_change_password, u.password_changed_at, u.deleted_at],
      );
      await target.query(`INSERT INTO auth_account ("userId", "accountId", "providerId", password) VALUES ($1, $2, 'credential', $3)`, [
        u.id,
        String(u.id),
        u.password,
      ]);
    }
    await target.query(`SELECT setval(pg_get_serial_sequence('auth_user', 'id'), COALESCE((SELECT max(id) FROM auth_user), 1))`);
    console.log(`Copied ${users.rowCount} user(s) into auth_user.`);
  } finally {
    await source.end();
    await target.end();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
