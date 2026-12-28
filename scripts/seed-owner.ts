/**
 * Dev seed: creates ONE account (default: Super Admin, internal role "owner") with a random password that is printed once to the
 * console (never stored in git).
 *   npm run db:seed                       (uses .env)
 *   npm run db:seed -- --email=me@x.test  (optional email; default owner@safety360.local)
 *   npm run db:seed -- --reset-password   (new random password for an existing account)
 *   npm run db:seed -- --password=...     (local dev only: use this password instead of a random one)
 *   npm run db:seed -- --email=a@x.test --role=admin --areas=GAS,IC   (role owner | admin | viewer; admin / viewer need --areas=CODE,...)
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
  const role = process.argv.find((arg) => arg.startsWith('--role='))?.slice('--role='.length) ?? 'owner';
  if (role !== 'owner' && role !== 'admin' && role !== 'viewer') throw new Error('--role must be owner, admin or viewer.');
  const areaCodes = (process.argv.find((arg) => arg.startsWith('--areas='))?.slice('--areas='.length) ?? '')
    .split(',')
    .map((code) => code.trim())
    .filter((code) => code !== '');
  if (process.env.NODE_ENV === 'production' && (role !== 'owner' || areaCodes.length > 0)) {
    throw new Error('--role= / --areas= are for local development only (create accounts through the Users screen in production).');
  }
  if (role !== 'owner' && areaCodes.length === 0) throw new Error(`--role=${role} needs --areas=CODE,CODE (area codes).`);
  if (role === 'owner' && areaCodes.length > 0) throw new Error('A Super Admin sees every area; do not pass --areas for --role=owner.');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: env.databaseUrl }) });
  try {
    // 24 random bytes -> 32 url-safe chars (ample entropy, no ambiguous punctuation).
    // Optional fixed password for a throwaway local database only (never in production).
    const passwordArg = process.argv.find((arg) => arg.startsWith('--password='))?.slice('--password='.length);
    if (passwordArg !== undefined && process.env.NODE_ENV === 'production') {
      throw new Error('--password= is for local development only.');
    }
    const password = passwordArg ?? randomBytes(24).toString('base64url');
    const areas = areaCodes.length === 0 ? [] : await prisma.areas.findMany({ where: { code: { in: areaCodes }, deleted_at: null } });
    const unknown = areaCodes.filter((code) => !areas.some((a) => a.code === code));
    if (unknown.length > 0) throw new Error(`Unknown area code(s): ${unknown.join(', ')}. Nothing created.`);
    const name = role === 'owner' ? 'Super Admin' : role === 'admin' ? `Admin ${areaCodes.join('/')}` : `Viewer ${areaCodes.join('/')}`;
    const created = await createUserWithPassword(prisma, { email, name, password, role, areaIds: areas.map((a) => Number(a.id)) });
    if (!created && process.argv.includes('--reset-password')) {
      await resetPassword(prisma, email, password);
      console.log(`Password of ${email} reset.\n  password: ${password}\nShown ONCE; not stored anywhere.`);
      return;
    }
    if (!created) {
      console.log(`User ${email} already exists. Nothing changed.`);
      return;
    }
    console.log(
      `${role === 'owner' ? 'Super Admin' : role === 'admin' ? 'Admin' : 'Viewer'} created (id ${created.id})${areaCodes.length > 0 ? `, areas ${areaCodes.join(', ')}` : ''}.`,
    );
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
