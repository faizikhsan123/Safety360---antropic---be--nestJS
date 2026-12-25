/**
 * Applies the idempotent Nest-owned SQL files (prisma/sql/nest-owned/*.sql, in name order) to the database in
 * DATABASE_URL. Refuses the Laravel dev database. The test run does it for safety360_nest_test automatically.
 *   npm run db:apply-nest-sql                (uses .env)
 *   npm run db:apply-nest-sql -- --test      (uses .env.test)
 */
import { config } from 'dotenv';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { assertNotLaravelDevDb, databaseName } from '../src/config/env';

export async function applyNestSql(url: string): Promise<string[]> {
  assertNotLaravelDevDb(url);
  const dir = join(__dirname, '..', 'prisma', 'sql', 'nest-owned');
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    for (const file of files) await client.query(readFileSync(join(dir, file), 'utf8'));
  } finally {
    await client.end();
  }
  return files;
}

if (require.main === module) {
  config({ path: join(__dirname, '..', process.argv.includes('--test') ? '.env.test' : '.env'), quiet: true });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  applyNestSql(url)
    .then((files) => console.log(`Applied ${files.length} file(s) to ${databaseName(url)}: ${files.join(', ')}`))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    });
}
