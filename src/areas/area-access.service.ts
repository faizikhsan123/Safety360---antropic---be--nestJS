import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ROLE_OWNER } from '../auth/permissions';
import type { SessionUser } from '../auth/session.guard';
import { PrismaService } from '../prisma/prisma.service';

/** The part of the signed-in user that area scoping needs. */
export type AreaUser = Pick<SessionUser, 'id' | 'role'>;

/** Prisma `where` fragment: `{}` for the owner, `{ [column]: { in: ids } }` for a viewer (empty ids => nothing matches). */
export type AreaWhere = Record<string, never> | Record<string, { in: bigint[] }>;

/**
 * Area scoping, port of the `AreaScoped::visibleTo($user)` scope, the `access-area` gate and the `Visibility` helper.
 *
 * RULES FOR EVERY AREA-SCOPED READ / WRITE (models with an `area_id`; see AREA_SCOPED_MODELS in the architecture test):
 *  - list / count / aggregate / find queries MUST be filtered with `visibleTo()` (the owner is unfiltered);
 *  - a record outside the user's areas behaves as MISSING: use `findVisibleOrFail()` (404, never 403);
 *  - `authorize()` is the `Gate::authorize('access-area')` form (403) for an area id the client sends in a body.
 * `test/architecture/area-scope.spec.ts` fails the build when a repository touches an area-scoped model without this service.
 */
@Injectable()
export class AreaAccessService {
  /** ids resolved once per request user object (the guard creates a new object per request). */
  private readonly memo = new WeakMap<AreaUser, Promise<bigint[]>>();

  constructor(private readonly prisma: PrismaService) {}

  /** Laravel `User::areaIds()`: every (non-deleted) area for the owner, the assigned non-deleted areas for a viewer. */
  areaIds(user: AreaUser): Promise<bigint[]> {
    let ids = this.memo.get(user);
    if (!ids) {
      ids = this.loadAreaIds(user);
      this.memo.set(user, ids);
    }
    return ids;
  }

  private async loadAreaIds(user: AreaUser): Promise<bigint[]> {
    if (user.role === ROLE_OWNER) {
      return (await this.prisma.areas.findMany({ where: { deleted_at: null }, select: { id: true } })).map((a) => a.id);
    }
    const links = await this.prisma.user_areas.findMany({ where: { user_id: BigInt(user.id) }, select: { area_id: true } });
    const areas = await this.prisma.areas.findMany({
      where: { deleted_at: null, id: { in: links.map((l) => l.area_id) } },
      select: { id: true },
    });
    return areas.map((a) => a.id);
  }

  /** Gate `access-area`: owner always; a viewer only for an assigned area; null/unknown => false. */
  async canAccess(user: AreaUser, areaId: bigint | number | null | undefined): Promise<boolean> {
    if (user.role === ROLE_OWNER) return true;
    if (areaId === null || areaId === undefined) return false;
    return (await this.areaIds(user)).includes(BigInt(areaId));
  }

  /** `Gate::authorize('access-area', $id)`: 403 `This action is unauthorized.` */
  async authorize(user: AreaUser, areaId: bigint | number | null | undefined): Promise<void> {
    if (!(await this.canAccess(user, areaId))) throw new ForbiddenException();
  }

  /** `Model::visibleTo($user)` as a Prisma where fragment, to be spread into the query's `where`. */
  async visibleTo(user: AreaUser, column = 'area_id'): Promise<AreaWhere> {
    if (user.role === ROLE_OWNER) return {};
    return { [column]: { in: await this.areaIds(user) } };
  }

  /**
   * `Visibility::find`: one record through the area scope. Out of area or missing => the same 404 as an absent id.
   * `delegate` is a Prisma model delegate (`this.prisma.equipment`).
   */
  async findVisibleOrFail<T>(
    delegate: { findFirst(args: { where: Record<string, unknown> }): Promise<T | null> },
    user: AreaUser,
    id: bigint | number,
    options: { column?: string; where?: Record<string, unknown>; model: string },
  ): Promise<T> {
    const scope = await this.visibleTo(user, options.column);
    const row = await delegate.findFirst({ where: { id: BigInt(id), ...options.where, ...scope } });
    if (!row) throw new NotFoundException(`No query results for model [App\\Models\\${options.model}] ${String(id)}`);
    return row;
  }
}
