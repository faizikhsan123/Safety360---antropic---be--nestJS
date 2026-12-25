import { config } from 'dotenv';
import { join } from 'node:path';
import { databaseName } from '../src/config/env';

// Tests ALWAYS use .env.test (safety360_nest_test). Never the dev DB and never Laravel's DBs.
config({ path: join(__dirname, '..', '.env.test'), override: true, quiet: true });
process.env.NODE_ENV = 'test';

const url = process.env.DATABASE_URL ?? '';
if (!databaseName(url).endsWith('_nest_test')) {
  throw new Error(`Tests must run against a *_nest_test database (got "${databaseName(url)}"). Check .env.test.`);
}
