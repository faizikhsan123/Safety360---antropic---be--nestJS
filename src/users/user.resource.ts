import { Injectable } from '@nestjs/common';
import type { auth_user } from '../generated/prisma/client';
import { toLaravelIso } from '../common/http/laravel-date';
import { ROLE_OWNER, roleNameOf, type RoleName } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';

export interface ResourceArea {
  id: number;
  code: string;
  name: string;
}

/** Laravel UserResource. */
export interface UserResource {
  id: number;
  name: string;
  email: string;
  role: RoleName;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at: string | null;
  areas: ResourceArea[];
}

/** Laravel MeResource = UserResource + permission names. */
export interface MeResource extends UserResource {
  permissions: string[];
}

/** The auth_user columns a resource needs. */
export type UserRow = Pick<auth_user, 'id' | 'name' | 'email' | 'role' | 'isActive' | 'mustChangePassword' | 'lastLoginAt'>;
export const USER_SELECT = {
  id: true,
  name: true,
  email: true,
  role: true,
  isActive: true,
  mustChangePassword: true,
  lastLoginAt: true,
} as const;

/** Builds UserResource objects for many users with two queries at most (no N+1). */
@Injectable()
export class UserPresenter {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * `areas` = areas the user may view: the owner every non-deleted area ordered by code; a viewer the assigned
   * non-deleted areas sorted by code (PHP `sortBy('code')`, i.e. byte order).
   */
  async present(rows: UserRow[]): Promise<UserResource[]> {
    const viewers = rows.filter((row) => row.role !== ROLE_OWNER);
    const needsAll = rows.some((row) => row.role === ROLE_OWNER);

    const all = needsAll
      ? await this.prisma.areas.findMany({
          where: { deleted_at: null },
          orderBy: { code: 'asc' },
          select: { id: true, code: true, name: true },
        })
      : [];

    const byUser = new Map<number, ResourceArea[]>();
    if (viewers.length > 0) {
      const links = await this.prisma.user_areas.findMany({
        where: { user_id: { in: viewers.map((v) => BigInt(v.id)) } },
        select: { user_id: true, areas: { select: { id: true, code: true, name: true, deleted_at: true } } },
      });
      for (const link of links) {
        if (link.areas.deleted_at !== null) continue; // Area is soft deleted: the belongsToMany scope hides it
        const list = byUser.get(Number(link.user_id)) ?? [];
        list.push({ id: Number(link.areas.id), code: link.areas.code, name: link.areas.name });
        byUser.set(Number(link.user_id), list);
      }
      for (const list of byUser.values()) list.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    }

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: roleNameOf(row.role),
      is_active: row.isActive,
      must_change_password: row.mustChangePassword,
      last_login_at: toLaravelIso(row.lastLoginAt),
      areas: row.role === ROLE_OWNER ? all.map((a) => ({ id: Number(a.id), code: a.code, name: a.name })) : (byUser.get(row.id) ?? []),
    }));
  }
}
