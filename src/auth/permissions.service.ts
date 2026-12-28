import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { GUARD, ROLE_DEFINITIONS } from './permissions';

const CACHE_TTL_MS = 60_000;

/**
 * RBAC over the spatie tables (roles, permissions, role_has_permissions): the database rows are the source of truth,
 * exactly like Laravel, and the role of a user is auth_user.role (what Laravel keeps in model_has_roles).
 *
 * - There is NO owner bypass: like Laravel (no Gate::before) the owner simply holds all 55 permissions through its role (M12: the admin role holds 47).
 *   An unknown permission name is denied for everybody, including the owner.
 * - A user whose role has no rows gets no permissions (fail closed).
 * - Boot runs RolesAndPermissionsSeeder's sync (idempotent), so the rows can never drift from permissions.ts.
 * - The role -> permissions map is cached per process for 60 s (spatie caches too); `sync()` clears it.
 *
 * Not ported: direct per-user permissions (model_has_permissions): Laravel never assigns any.
 */
@Injectable()
export class PermissionsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PermissionsService.name);
  private cache: { at: number; byRole: Map<string, Set<string>> } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.sync();
  }

  /** Port of RolesAndPermissionsSeeder: findOrCreate the 55 permissions and the 3 roles (owner, admin, viewer), then sync each role's permissions. */
  async sync(): Promise<void> {
    const now = new Date();
    const names = [...new Set(Object.values(ROLE_DEFINITIONS).flat())];
    await this.prisma.$transaction(async (tx) => {
      await tx.permissions.createMany({
        data: names.map((name) => ({ name, guard_name: GUARD, created_at: now, updated_at: now })),
        skipDuplicates: true,
      });
      await tx.roles.createMany({
        data: Object.keys(ROLE_DEFINITIONS).map((name) => ({ name, guard_name: GUARD, created_at: now, updated_at: now })),
        skipDuplicates: true,
      });
      const permissions = await tx.permissions.findMany({ where: { guard_name: GUARD, name: { in: names } } });
      const idByName = new Map(permissions.map((permission) => [permission.name, permission.id]));
      for (const [roleName, wanted] of Object.entries(ROLE_DEFINITIONS)) {
        const role = await tx.roles.findFirstOrThrow({ where: { name: roleName, guard_name: GUARD } });
        const wantedIds = wanted.map((name) => idByName.get(name)!);
        await tx.role_has_permissions.deleteMany({ where: { role_id: role.id, permission_id: { notIn: wantedIds } } });
        await tx.role_has_permissions.createMany({
          data: wantedIds.map((permission_id) => ({ role_id: role.id, permission_id })),
          skipDuplicates: true,
        });
      }
    });
    this.cache = null;
    this.logger.log('Roles and permissions synced');
  }

  /** Sorted permission names of a role, like `getAllPermissions()->pluck('name')->sort()->values()`. */
  async forRole(role: string | null | undefined): Promise<string[]> {
    if (!role) return [];
    return [...((await this.load()).get(role) ?? [])].sort();
  }

  async can(role: string | null | undefined, permission: string): Promise<boolean> {
    if (!role) return false;
    return (await this.load()).get(role)?.has(permission) ?? false;
  }

  private async load(): Promise<Map<string, Set<string>>> {
    if (this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) return this.cache.byRole;
    const rows = await this.prisma.role_has_permissions.findMany({
      where: { roles: { guard_name: GUARD }, permissions: { guard_name: GUARD } },
      select: { roles: { select: { name: true } }, permissions: { select: { name: true } } },
    });
    const byRole = new Map<string, Set<string>>();
    for (const row of rows) {
      const set = byRole.get(row.roles.name) ?? new Set<string>();
      set.add(row.permissions.name);
      byRole.set(row.roles.name, set);
    }
    this.cache = { at: Date.now(), byRole };
    return byRole;
  }
}
