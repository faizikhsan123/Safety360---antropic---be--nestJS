/**
 * Fills the Nest dev database (DATABASE_URL, normally safety360_nest) with the full Laravel demo data set, so every screen
 * can be tried against the new backend. Repeatable: it REPLACES the data of the target database each time.
 *
 *   npx ts-node scripts/seed-demo.ts --yes            (or: npm run db:seed-demo -- --yes)
 *
 * Steps
 *   1. creates the throwaway database safety360_demo_tmp, runs `php artisan migrate` and the Laravel seeders against it through
 *      environment overrides only (the Laravel .env and the Laravel dev database "safety360" are never touched). Seeded:
 *      ProductionSeeder + every demo seeder in full (not the small DemoSeeder samples), i.e. the August 2026 reference data.
 *   2. applies prisma/sql/nest-owned/*.sql to the target,
 *   3. empties the target's Laravel-owned tables and copies the throwaway data over (data only, same ids, JSON round trip),
 *      users -> auth_user / auth_account with the same ids and role, then resets every sequence / identity (setval),
 *   4. drops the throwaway database (unless --keep-tmp, e.g. to compare row counts).
 * Accounts: the seeder's owner becomes OWNER_EMAIL (default owner@safety360.local) and keeps the password hash of the owner
 * account that already exists in the target. Every other demo account gets that same hash. When the target has no owner yet,
 * set DEMO_PASSWORD (local database only). Nothing here prints or stores a password.
 *
 * Environment: DATABASE_URL (.env; host, user and password also go to the Laravel overrides), LARAVEL_DIR (default ../backend),
 * PHP_BIN (default php). Refuses the Laravel dev database "safety360", safety360_nest_test and safety360_bench_*.
 * Not copied: files (storage/ attachments), sessions, rate limits, idempotency keys.
 */
import { config } from 'dotenv';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { hashPassword } from '../src/auth/password';
import { assertNotLaravelDevDb, databaseName } from '../src/config/env';
import { applyNestSql } from './apply-nest-sql';

config({ path: join(__dirname, '..', '.env'), quiet: true });

export const TMP_DB = 'safety360_demo_tmp';
const OWNER_EMAIL = (process.env.OWNER_EMAIL ?? 'owner@safety360.local').toLowerCase();
const BATCH = 1000;

/** Full (non-sample) seeders in DemoSeeder order; ProductionSeeder runs first through artisan. */
const DEMO_SEEDERS = [
  'RelatedPeopleSeeder',
  'RelatedEquipmentPpeSeeder',
  'TnaExceptionSeeder',
  'TrainingRecordSeeder',
  'TechActivitySeeder',
  'PpeInventorySeeder',
  'PpeObservationSeeder',
  'IncidentStatisticsSeeder',
  'WorkInspectionSeeder',
  'PpeInspectionSeeder',
  'PpeApplicabilitySeeder',
  'SharedEquipmentDemoSeeder',
  'ToolDemoSeeder',
  'TbmSessionSeeder',
  'SocialHrDemoSeeder',
];

function urlFor(base: string, db: string): string {
  const url = new URL(base);
  url.pathname = `/${db}`;
  url.search = '';
  return url.toString();
}

function assertTarget(url: string): string {
  assertNotLaravelDevDb(url);
  const name = databaseName(url);
  if (name === 'safety360_nest_test' || name.startsWith('safety360_bench_') || name === TMP_DB || !/^safety360_[a-z0-9_]+$/.test(name)) {
    throw new Error(`Refusing to seed database "${name}".`);
  }
  return name;
}

function runPhp(php: string, laravelDir: string, args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(php, args, { cwd: laravelDir, env, stdio: ['ignore', 'ignore', 'inherit'] });
  if (result.status !== 0) throw new Error(`php ${args.slice(0, 2).join(' ')} failed (exit ${result.status}).`);
}

function seedLaravel(base: string, ownerPassword: string): void {
  const laravelDir = resolve(process.env.LARAVEL_DIR ?? join(__dirname, '..', '..', 'backend'));
  const php = process.env.PHP_BIN ?? 'php';
  const u = new URL(base);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DB_CONNECTION: 'pgsql',
    DB_URL: '',
    DB_HOST: u.hostname,
    DB_PORT: u.port || '5432',
    DB_DATABASE: TMP_DB,
    DB_USERNAME: decodeURIComponent(u.username),
    DB_PASSWORD: decodeURIComponent(u.password),
    APP_ENV: 'local',
    CACHE_STORE: 'array',
    SESSION_DRIVER: 'array',
    QUEUE_CONNECTION: 'sync',
    OWNER_INITIAL_PASSWORD: ownerPassword,
  };
  runPhp(php, laravelDir, ['artisan', 'migrate', '--force'], env);
  runPhp(php, laravelDir, ['artisan', 'db:seed', '--class=ProductionSeeder', '--force'], env);
  const dir = mkdtempSync(join(tmpdir(), 'seed-demo-'));
  const file = join(dir, 'run.php');
  const classes = DEMO_SEEDERS.map((s) => `'Database\\\\Seeders\\\\${s}'`).join(',');
  writeFileSync(
    file,
    `<?php\nrequire ${JSON.stringify(join(laravelDir, 'vendor', 'autoload.php'))};\n` +
      `$app = require ${JSON.stringify(join(laravelDir, 'bootstrap', 'app.php'))};\n` +
      `$app->make(Illuminate\\Contracts\\Console\\Kernel::class)->bootstrap();\n` +
      `app(\\Spatie\\Activitylog\\Support\\ActivityLogger::class)->withoutLogging(function () {\n` +
      `  (new \\Database\\Seeders\\DatabaseSeeder)->setContainer(app())->call([${classes}]);\n});\n`,
  );
  try {
    runPhp(php, laravelDir, [file], env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function copyData(source: Client, target: Client, ownerHash: string, demoHash: string): Promise<Map<string, number>> {
  const tablesOf = async (c: Client): Promise<string[]> =>
    (
      await c.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      )
    ).rows.map((r) => r.table_name);
  const targetTables = new Set(await tablesOf(target));
  const tables = (await tablesOf(source)).filter((t) => targetTables.has(t) && t !== 'users').sort();

  await target.query('BEGIN');
  await target.query(`SET LOCAL session_replication_role = replica`); // no FK / trigger checks while copying
  await target.query(
    `TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')}, auth_session, auth_account, auth_user, auth_verification RESTART IDENTITY`,
  );
  const counts = new Map<string, number>();
  for (const table of tables) {
    const cols = (
      await target.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`,
        [table],
      )
    ).rows.map((r) => `"${r.column_name}"`);
    const list = cols.join(', ');
    let total = 0;
    for (let offset = 0; ; offset += BATCH) {
      const batch = await source.query<{ doc: string }>(
        `SELECT COALESCE(json_agg(x), '[]'::json)::text AS doc FROM (SELECT ${list} FROM "${table}" ORDER BY ctid LIMIT ${BATCH} OFFSET ${offset}) x`,
      );
      const doc = batch.rows[0].doc;
      if (doc === '[]') break;
      const res = await target.query(
        `INSERT INTO "${table}" (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM json_populate_recordset(null::"${table}", $1::json)`,
        [doc],
      );
      total += res.rowCount ?? 0;
    }
    counts.set(table, total);
  }

  const users = await source.query<{
    id: string;
    name: string;
    email: string;
    is_active: boolean;
    must_change_password: boolean;
    password_changed_at: Date | null;
    deleted_at: Date | null;
    role: string | null;
  }>(`SELECT u.id, u.name, u.email, u.is_active, u.must_change_password, u.password_changed_at, u.deleted_at,
             (SELECT r.name FROM model_has_roles m JOIN roles r ON r.id = m.role_id WHERE m.model_id = u.id AND m.model_type = 'App\\Models\\User' LIMIT 1) AS role
        FROM users u ORDER BY u.id`);
  let ownerAssigned = false;
  for (const u of users.rows) {
    const isOwner = u.role === 'owner' && !ownerAssigned;
    if (isOwner) ownerAssigned = true;
    await target.query(
      `INSERT INTO auth_user (id, name, email, "emailVerified", role, "isActive", "mustChangePassword", "passwordChangedAt", "deletedAt")
       OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8)`,
      [
        u.id,
        u.name,
        isOwner ? OWNER_EMAIL : u.email.toLowerCase(),
        u.role ?? 'viewer',
        u.is_active,
        isOwner ? false : u.must_change_password,
        u.password_changed_at,
        u.deleted_at,
      ],
    );
    await target.query(`INSERT INTO auth_account ("userId", "accountId", "providerId", password) VALUES ($1, $2, 'credential', $3)`, [
      u.id,
      String(u.id),
      isOwner ? ownerHash : demoHash,
    ]);
  }
  counts.set('auth_user', users.rowCount ?? 0);

  // Sequences / identities: setval to max(id) so the next insert does not collide with the copied rows.
  const seqs = await target.query<{ tbl: string; col: string; seq: string }>(
    `SELECT c.table_name AS tbl, c.column_name AS col, pg_get_serial_sequence(format('%I.%I', c.table_schema, c.table_name), c.column_name) AS seq
       FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public'`,
  );
  for (const s of seqs.rows.filter((r) => r.seq)) {
    await target.query(`SELECT setval($1, COALESCE((SELECT max("${s.col}") FROM "${s.tbl}"), 1), (SELECT count(*) > 0 FROM "${s.tbl}"))`, [
      s.seq,
    ]);
  }
  await target.query('COMMIT');
  return counts;
}

async function main(): Promise<void> {
  if (!process.argv.includes('--yes')) throw new Error('This replaces the data of the target database. Re-run with --yes.');
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL is not set.');
  const targetName = assertTarget(base);
  const targetUrl = urlFor(base, targetName);

  const target = new Client({ connectionString: targetUrl });
  await target.connect();
  let ownerHash: string | undefined;
  try {
    const row = await target.query<{ password: string }>(
      `SELECT a.password FROM auth_account a JOIN auth_user u ON u.id = a."userId"
        WHERE a."providerId" = 'credential' AND u.role = 'owner' AND lower(u.email) = $1`,
      [OWNER_EMAIL],
    );
    ownerHash = row.rows[0]?.password ?? undefined;
  } catch {
    ownerHash = undefined; // auth tables not created yet: nest-owned SQL below creates them
  } finally {
    await target.end();
  }
  const fallback = process.env.DEMO_PASSWORD;
  if (!ownerHash && !fallback)
    throw new Error(`No existing ${OWNER_EMAIL} account to inherit the password from: set DEMO_PASSWORD (local database only).`);
  const demoHash = ownerHash ?? (await hashPassword(fallback as string));

  const admin = new Client({ connectionString: urlFor(base, 'postgres') });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TMP_DB}`);
    try {
      seedLaravel(base, 'unused-local-throwaway');
      await applyNestSql(targetUrl);
      const source = new Client({ connectionString: urlFor(base, TMP_DB) });
      const dest = new Client({ connectionString: targetUrl });
      await source.connect();
      await dest.connect();
      try {
        const counts = await copyData(source, dest, demoHash, demoHash);
        const nonEmpty = [...counts].filter(([, n]) => n > 0);
        console.log(
          `Copied ${nonEmpty.length} non-empty tables into ${targetName}, ${[...counts.values()].reduce((a, b) => a + b, 0)} rows.`,
        );
      } catch (error) {
        await dest.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        await source.end();
        await dest.end();
      }
    } finally {
      if (!process.argv.includes('--keep-tmp')) await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB} WITH (FORCE)`);
    }
  } finally {
    await admin.end();
  }
  console.log(`Done. Owner login: ${OWNER_EMAIL} (password unchanged). Other demo accounts share the same password.`);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
