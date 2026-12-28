import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { admin } from 'better-auth/plugins';
import { createAccessControl } from 'better-auth/plugins/access';
import { adminAc, defaultStatements } from 'better-auth/plugins/admin/access';
import type { PrismaClient } from '../generated/prisma/client';
import type { AppEnv } from '../config/env';
import { hashPassword, verifyPassword } from './password';

// Better Auth's admin plugin needs role definitions. These only govern ITS admin API (not mounted);
// app permissions (module.action) are checked by our own PermissionsGuard (M1).
// M12 security note: the app role `admin` (SPV) is deliberately NOT defined here and is NOT in BETTER_AUTH_ADMIN_ROLES, so it has no
// Better Auth plugin rights (no user listing / banning / impersonation) even if its handler were ever mounted. Only `owner` may.
// Do not add `admin` here: a test (auth-roles) pins both lists.
const ac = createAccessControl(defaultStatements);
export const BETTER_AUTH_ROLES = { owner: ac.newRole(adminAc.statements), viewer: ac.newRole({ user: [], session: [] }) };
export const BETTER_AUTH_ADMIN_ROLES: string[] = ['owner'];

export const SESSION_IDLE_SECONDS = 120 * 60; // Laravel SESSION_LIFETIME=120 (idle timeout, sliding)
export const SESSION_COOKIE_PREFIX = 's360';
export const ACCOUNT_DEACTIVATED = 'ACCOUNT_DEACTIVATED';

/**
 * Better Auth only stores identity and sessions. Authorization (roles -> permissions, area scoping) lives in our own guards.
 * Better Auth's HTTP handler is NOT mounted (AuthModule disableControllers): everything goes through the Laravel-shaped facade.
 */
export function createAuth(prisma: PrismaClient, env: AppEnv) {
  return betterAuth({
    appName: 'SAFETY360',
    baseURL: env.authUrl,
    secret: env.authSecret,
    database: prismaAdapter(prisma, { provider: 'postgresql' }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      autoSignIn: false,
      minPasswordLength: 8,
      maxPasswordLength: 255,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    user: {
      modelName: 'auth_user',
      additionalFields: {
        isActive: { type: 'boolean', required: false, defaultValue: true, input: false },
        mustChangePassword: { type: 'boolean', required: false, defaultValue: false, input: false },
        lastLoginAt: { type: 'date', required: false, input: false },
      },
    },
    session: { modelName: 'auth_session', expiresIn: SESSION_IDLE_SECONDS, updateAge: 5 * 60 },
    account: { modelName: 'auth_account' },
    verification: { modelName: 'auth_verification' },
    advanced: {
      cookiePrefix: SESSION_COOKIE_PREFIX,
      useSecureCookies: env.cookieSecure,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' },
      database: { generateId: 'serial' },
    },
    // We own the throttling (Laravel-compatible, see LoginThrottle); Better Auth's own limiter would double count.
    rateLimit: { enabled: false },
    plugins: [admin({ ac, roles: BETTER_AUTH_ROLES, defaultRole: 'viewer', adminRoles: BETTER_AUTH_ADMIN_ROLES })],
    databaseHooks: {
      session: {
        create: {
          // One source of truth for "active": no session can ever be created for a deactivated account.
          before: async (session) => {
            const user = await prisma.auth_user.findUnique({
              where: { id: Number(session.userId) },
              select: { isActive: true },
            });
            if (user && !user.isActive) {
              // eslint-disable-next-line @typescript-eslint/only-throw-error -- better-auth APIError is the documented way to abort a hook
              throw new APIError('FORBIDDEN', { message: ACCOUNT_DEACTIVATED, code: ACCOUNT_DEACTIVATED });
            }
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
