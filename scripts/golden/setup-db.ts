/**
 * M11a golden diff, step 2: builds the Nest golden database from the Laravel golden database.
 *
 *   npx ts-node scripts/golden/setup-db.ts [--drop]
 *
 * Both databases are THROWAWAY and must be named safety360_golden_*. The Laravel one (safety360_golden_laravel) is created
 * by hand and migrated + seeded with the Laravel seeders (see scripts/golden/README.md). This script then
 *   0. runs scripts/golden/enrich.sql on the Laravel golden database (decimal values the demo seeders lack),
 *   1. creates safety360_golden_nest with CREATE DATABASE ... TEMPLATE safety360_golden_laravel (identical schema + data),
 *   2. applies prisma/sql/nest-owned/*.sql,
 *   3. copies Laravel users (same ids, the same $2y$ bcrypt hashes, role from model_has_roles) into auth_user / auth_account.
 * `--drop` only drops the two golden databases. The admin connection comes from GOLDEN_ADMIN_URL or DATABASE_URL (.env);
 * only host, user and password of it are used. It never touches any other database, in particular never "safety360".
 */
import { config } from 'dotenv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { applyNestSql } from '../apply-nest-sql';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true });

export const LARAVEL_DB = 'safety360_golden_laravel';
export const NEST_DB = 'safety360_golden_nest';

function adminUrl(db: string): string {
  const base = process.env.GOLDEN_ADMIN_URL ?? process.env.DATABASE_URL;
  if (!base) throw new Error('Set GOLDEN_ADMIN_URL or DATABASE_URL (host, user and password are taken from it).');
  const url = new URL(base);
  url.pathname = `/${db}`;
  url.search = '';
  return url.toString();
}

function assertGolden(name: string): void {
  if (!/^safety360_golden_[a-z]+$/.test(name)) throw new Error(`Refusing to touch database "${name}".`);
}

async function main(): Promise<void> {
  assertGolden(LARAVEL_DB);
  assertGolden(NEST_DB);
  const admin = new Client({ connectionString: adminUrl('postgres') });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${NEST_DB} WITH (FORCE)`);
    if (process.argv.includes('--drop')) {
      await admin.query(`DROP DATABASE IF EXISTS ${LARAVEL_DB} WITH (FORCE)`);
      console.log('Dropped the golden databases.');
      return;
    }
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [LARAVEL_DB]);
    if (exists.rowCount === 0) throw new Error(`${LARAVEL_DB} does not exist: migrate + seed it with Laravel first.`);
  } finally {
    await admin.end();
  }
  const enrich = new Client({ connectionString: adminUrl(LARAVEL_DB) });
  await enrich.connect();
  try {
    await enrich.query(readFileSync(join(__dirname, 'enrich.sql'), 'utf8'));
  } finally {
    await enrich.end();
  }
  const clone = new Client({ connectionString: adminUrl('postgres') });
  await clone.connect();
  try {
    await clone.query(`CREATE DATABASE ${NEST_DB} TEMPLATE ${LARAVEL_DB}`);
  } finally {
    await clone.end();
  }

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

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
