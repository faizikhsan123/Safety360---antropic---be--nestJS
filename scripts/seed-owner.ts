/**
 * Dev seed: creates ONE owner account with a random password that is printed once to the console (never stored in git).
 *   npm run db:seed                       (uses .env)
 *   npm run db:seed -- --email=me@x.test  (optional email; default owner@safety360.local)
 *   npm run db:seed -- --reset-password   (new random password for an existing account)
 *   npm run db:seed -- --password=...     (local dev only: use this password instead of a random one)
 * Refuses to run against the Laravel dev database "safety360". Existing emails are left untouched.
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { createUserWithPassword, resetPassword } from '../src/auth/seed';
import { assertNotLaravelDevDb, loadEnv } from '../src/config/env';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

async function main(): Promise<void> {
  const env = loadEnv();
  assertNotLaravelDevDb(env.databaseUrl);
  const emailArg = process.argv.find((arg) => arg.startsWith('--email='))?.slice('--email='.length);
  const email = emailArg ?? 'owner@safety360.local';

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.databaseUrl }) });
  try {
    // 24 random bytes -> 32 url-safe chars (ample entropy, no ambiguous punctuation).
    // Optional fixed password for a throwaway local database only (never in production).
    const passwordArg = process.argv.find((arg) => arg.startsWith('--password='))?.slice('--password='.length);
    if (passwordArg !== undefined && process.env.NODE_ENV === 'production') {
      throw new Error('--password= is for local development only.');
    }
    const password = passwordArg ?? randomBytes(24).toString('base64url');
    const created = await createUserWithPassword(prisma, { email, name: 'Super Admin', password, role: 'owner' });
    if (!created && process.argv.includes('--reset-password')) {
      await resetPassword(prisma, email, password);
      console.log(`Password of ${email} reset.\n  password: ${password}\nShown ONCE; not stored anywhere.`);
      return;
    }
    if (!created) {
      console.log(`User ${email} already exists. Nothing changed.`);
      return;
    }
    console.log(`Owner created (id ${created.id}).`);
    console.log(`  email:    ${email}`);
    console.log(`  password: ${password}`);
    console.log('This password is shown ONCE. Store it in your password manager; it is not saved anywhere.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
