/**
 * Lists the partial (WHERE ...) indexes of the connected database and compares them with prisma/sql/partial-indexes.sql
 * (the Laravel schema snapshot). Prisma cannot model all of them, so they must never be lost:
 *   npm run db:check-indexes
 * Exit code 1 when an index from the SQL file is missing or its definition differs.
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { assertNotLaravelDevDb } from '../src/config/env';

const normalize = (sql: string): string =>
  sql
    .replace(/^CREATE (UNIQUE )?INDEX (IF NOT EXISTS )?/i, 'CREATE $1INDEX ')
    .replace(/ ON public\./i, ' ON ')
    .replace(/;\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  assertNotLaravelDevDb(url);

  const expected = readFileSync(join(__dirname, '..', 'prisma', 'sql', 'partial-indexes.sql'), 'utf8')
    .split('\n')
    .filter((line) => /^CREATE (UNIQUE )?INDEX/i.test(line))
    .map(normalize);

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '% WHERE %' ORDER BY indexname`,
    );
    const actual = new Map(rows.map((row) => [row.indexname, normalize(row.indexdef)]));
    console.log(`Partial indexes in database: ${rows.length}; in prisma/sql/partial-indexes.sql: ${expected.length}`);
    let problems = 0;
    for (const def of expected) {
      const name = /INDEX (\S+) ON/i.exec(def)?.[1] ?? def;
      const found = actual.get(name);
      if (found === undefined) {
        console.error(`MISSING  ${name}`);
        problems++;
      } else if (found !== def) {
        console.error(`DIFFERS  ${name}\n  expected: ${def}\n  actual:   ${found}`);
        problems++;
      } else {
        console.log(`ok       ${name}`);
      }
    }
    if (problems > 0) process.exit(1);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
