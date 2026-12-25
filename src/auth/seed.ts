import type { PrismaClient } from '../generated/prisma/client';
import { hashPassword } from './password';

export interface SeedUserInput {
  email: string;
  name: string;
  password: string;
  role?: 'owner' | 'viewer';
}

/**
 * Creates a Better Auth user + credential account (password hashed with our Laravel-compatible bcrypt).
 * Returns null when the email already exists (never overwrites a password). Used by the dev seed script and the tests.
 */
export async function createUserWithPassword(prisma: PrismaClient, input: SeedUserInput): Promise<{ id: number } | null> {
  const email = input.email.trim().toLowerCase();
  const exists = await prisma.auth_user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
  if (exists) return null;
  const password = await hashPassword(input.password);
  return prisma.$transaction(async (tx) => {
    const user = await tx.auth_user.create({
      data: { email, name: input.name, emailVerified: true, role: input.role ?? 'viewer', isActive: true, mustChangePassword: false },
      select: { id: true },
    });
    await tx.auth_account.create({ data: { userId: user.id, providerId: 'credential', accountId: String(user.id), password } });
    return user;
  });
}

/** Replaces the password of an existing credential account (dev convenience; ends the user's sessions). */
export async function resetPassword(prisma: PrismaClient, email: string, password: string): Promise<boolean> {
  const user = await prisma.auth_user.findFirst({ where: { email: { equals: email.trim(), mode: 'insensitive' } }, select: { id: true } });
  if (!user) return false;
  const hash = await hashPassword(password);
  await prisma.$transaction([
    prisma.auth_account.updateMany({
      where: { userId: user.id, providerId: 'credential' },
      data: { password: hash, updatedAt: new Date() },
    }),
    prisma.auth_session.deleteMany({ where: { userId: user.id } }),
  ]);
  return true;
}
