import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { hashPassword, verifyPassword } from '../auth/password';
import { ROLE_OWNER, roleNameOf, type RoleName } from '../auth/permissions';
import { paginate, type Paginated } from '../common/pagination/paginator';
import type { ParsedListQuery } from '../common/query/list-query';
import { ClockService } from '../common/clock/clock.service';
import { MORPH_PREFIX } from '../prisma/extensions/audit-registry';
import { MailService } from '../mail/mail.service';
import { signInEmailChangedMail } from '../mail/notifications';
import { validationException } from '../common/validation/validation-factory';
import { PrismaService } from '../prisma/prisma.service';
import { USER_SELECT, UserPresenter, type MeResource, type UserResource, type UserRow } from './user.resource';
import { PermissionsService } from '../auth/permissions.service';

export const OWNER_LOCKED = 'The Super Admin account cannot be changed here. Use My account instead.';

export const USER_SORTS = {
  name: '"name"',
  email: '"email"',
  last_login_at: '"lastLoginAt"',
  created_at: '"createdAt"',
  id: '"id"',
} as const;
export const USER_ALLOWED_SORTS = Object.keys(USER_SORTS);
export const USER_ALLOWED_FILTERS = ['search', 'is_active'] as const;

export const LAST_SUPER_ADMIN = 'There must always be at least one active Super Admin.';
export const OWN_ROLE_LOCKED = 'You cannot change your own role.';
export const OWN_ACTIVE_LOCKED = 'You cannot deactivate your own account.';
export const OWN_DELETE_LOCKED = 'You cannot delete your own account.';

/** The account that performs a management call (taken from the session, never from the body). */
export interface Actor {
  id: number;
}

const notFound = (id: number | string): NotFoundException =>
  new NotFoundException(`No query results for model [App\\Models\\User] ${String(id)}`);

/**
 * Account rules (K08, K17, K18; M12): Super Admins (role "owner", several allowed), Admins (SPV, write inside their areas) and
 * read-only Viewers, all managed by a Super Admin only. Port of App\Services\UserService
 * and of UserController's list query. Identity rows are auth_user + auth_account (Better Auth); the role is auth_user.role.
 * Mass assignment: every write copies named fields from validated input; request bodies are never spread into Prisma.
 */
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly presenter: UserPresenter,
    private readonly permissions: PermissionsService,
    private readonly mail: MailService,
    private readonly clock: ClockService,
  ) {}

  // ---------- reads ----------

  /**
   * Accounts, paginated: the main account first, then the rest. With an explicit `sort` the requested order comes first,
   * then owner-first, then id (spatie applies requested sorts before the controller's orderByRaw); without it: owner, name, id.
   */
  async list(query: ParsedListQuery, path: string): Promise<Paginated<UserResource>> {
    const where: Prisma.Sql[] = [Prisma.sql`"deletedAt" IS NULL`];

    const search = (query.filters.search ?? []).join(',').trim();
    if (search !== '') {
      const like = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
      where.push(Prisma.sql`("name" ILIKE ${like} OR "email" ILIKE ${like})`);
    }
    const active = (query.filters.is_active ?? []).filter((v) => v !== '');
    if (active.length > 0) {
      const flags = active.flatMap((v) => (['1', 'true'].includes(v) ? [true] : ['0', 'false'].includes(v) ? [false] : []));
      where.push(flags.length > 0 ? Prisma.sql`"isActive" IN (${Prisma.join(flags)})` : Prisma.sql`FALSE`);
    }
    const whereSql = Prisma.join(where, ' AND ');

    const requested = query.sorts.map((s) =>
      Prisma.raw(`${USER_SORTS[s.field as keyof typeof USER_SORTS]} ${s.direction === 'desc' ? 'DESC' : 'ASC'}`),
    );
    const ownerFirst = Prisma.sql`(CASE WHEN "role" = ${ROLE_OWNER} THEN 0 ELSE 1 END)`;
    const orderBy = Prisma.join(
      requested.length > 0 ? [...requested, ownerFirst, Prisma.sql`"id"`] : [ownerFirst, Prisma.sql`"name"`, Prisma.sql`"id"`],
    );

    const [{ total }] = await this.prisma.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) AS total FROM auth_user WHERE ${whereSql}`;
    const offset = (query.page - 1) * query.perPage;
    const ids = (
      await this.prisma.$queryRaw<
        { id: number }[]
      >`SELECT "id" FROM auth_user WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ${query.perPage} OFFSET ${offset}`
    ).map((row) => row.id);

    const rows = await this.prisma.auth_user.findMany({ where: { id: { in: ids } }, select: USER_SELECT });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = ids.map((id) => byId.get(id)).filter((row): row is UserRow => row !== undefined);

    return paginate({
      items: await this.presenter.present(ordered),
      total: Number(total),
      page: query.page,
      perPage: query.perPage,
      path,
      query: query.raw,
    });
  }

  /** An account the Super Admin manages (any role). 404 when unknown / deleted. */
  async findManaged(id: number): Promise<UserRow> {
    const user = await this.prisma.auth_user.findFirst({ where: { id, deletedAt: null }, select: USER_SELECT });
    if (!user) throw notFound(id);
    return user;
  }

  async userResource(id: number): Promise<UserResource> {
    const [resource] = await this.presenter.present([await this.findManaged(id)]);
    return resource;
  }

  // ---------- user management (Super Admin only) ----------

  async createUser(
    actor: Actor,
    data: {
      name: string;
      email: string;
      password: string;
      role: RoleName;
      area_ids: number[];
      must_change_password: boolean;
      is_active: boolean;
    },
  ): Promise<number> {
    const hash = await hashPassword(data.password);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.auth_user.create({
        data: {
          name: data.name,
          email: data.email,
          emailVerified: true,
          role: data.role,
          isActive: data.is_active,
          mustChangePassword: data.must_change_password,
          passwordChangedAt: now,
        },
        select: { id: true },
      });
      await tx.auth_account.create({ data: { userId: user.id, providerId: 'credential', accountId: String(user.id), password: hash } });
      // a Super Admin sees every area, so it carries no assignments; Admin and Viewer must have at least one (validated)
      const areaIds = data.role === ROLE_OWNER ? [] : [...new Set(data.area_ids)];
      await this.syncAreas(tx, user.id, areaIds);
      await this.audit(
        tx,
        actor,
        'created',
        user.id,
        {},
        {
          name: data.name,
          email: data.email,
          role: data.role,
          is_active: data.is_active,
          must_change_password: data.must_change_password,
          areas: await this.areaCodes(tx, areaIds),
        },
      );
      return user.id;
    });
  }

  /**
   * Name, email, role, areas, active flag. Rules (M12): you cannot change your own role, deactivate yourself or edit yourself here
   * (use My account); the last active Super Admin cannot be demoted or deactivated. A deactivated user is signed out everywhere;
   * so is a user whose role or areas changed (the old session would otherwise keep working with stale expectations).
   */
  async updateUser(
    actor: Actor,
    id: number,
    data: { name: string; email: string; role?: RoleName; area_ids: number[]; is_active?: boolean },
  ): Promise<void> {
    const user = await this.findManaged(id);
    const currentRole = roleNameOf(user.role);
    const role = data.role ?? currentRole;
    const isActive = data.is_active ?? user.isActive;
    if (id === actor.id) {
      if (role !== currentRole) throw validationException({ role: [OWN_ROLE_LOCKED] });
      if (!isActive) throw validationException({ is_active: [OWN_ACTIVE_LOCKED] });
      throw new ForbiddenException(OWNER_LOCKED); // name / email / password of your own account: My account
    }
    const revoke = await this.prisma.$transaction(async (tx) => {
      if (currentRole === ROLE_OWNER && (role !== ROLE_OWNER || !isActive))
        await this.assertNotLastSuperAdmin(tx, id, role !== ROLE_OWNER ? 'role' : 'is_active');
      const beforeIds = (await tx.user_areas.findMany({ where: { user_id: BigInt(id) }, select: { area_id: true } })).map((r) => r.area_id);
      const before = new Set(beforeIds.map(String));
      const wantedAreas = role === ROLE_OWNER ? [] : [...new Set(data.area_ids)];
      const areasChanged = wantedAreas.length !== before.size || wantedAreas.some((a) => !before.has(String(a)));
      // role is only written when the request carries one: an account with a custom role keeps it (roleNameOf shows it as viewer)
      await tx.auth_user.update({
        where: { id },
        data: {
          name: data.name,
          email: data.email,
          ...(data.role === undefined ? {} : { role: data.role }),
          isActive,
          updatedAt: new Date(),
        },
      });
      await this.syncAreas(tx, id, wantedAreas);
      const old: Record<string, unknown> = {};
      const now: Record<string, unknown> = {};
      const track = (field: string, from: unknown, to: unknown) => {
        if (from === to) return;
        old[field] = from;
        now[field] = to;
      };
      track('name', user.name, data.name);
      track('email', user.email, data.email);
      if (data.role !== undefined) track('role', user.role ?? null, data.role);
      track('is_active', user.isActive, isActive);
      if (areasChanged) {
        old.areas = await this.areaCodes(tx, beforeIds.map(Number));
        now.areas = await this.areaCodes(tx, wantedAreas);
      }
      if (Object.keys(now).length > 0) await this.audit(tx, actor, 'updated', id, old, now);
      return role !== currentRole || areasChanged || !isActive;
    });
    if (revoke) await this.endSessions(id);
  }

  async resetUserPassword(actor: Actor, id: number, password: string, mustChange: boolean): Promise<void> {
    await this.findManaged(id);
    if (id === actor.id) throw new ForbiddenException(OWNER_LOCKED);
    await this.prisma.$transaction(async (tx) => {
      await this.setPassword(id, password, mustChange, tx);
      // never the password or its hash: only the fact and the flag
      await this.audit(tx, actor, 'updated', id, {}, { password_reset: true, must_change_password: mustChange }, 'password reset');
    });
    await this.endSessions(id);
  }

  /** Soft delete: the account can no longer sign in; its name stays in history, its email can be used again. */
  async deleteUser(actor: Actor, id: number): Promise<void> {
    const user = await this.findManaged(id);
    if (id === actor.id) throw validationException({ user: [OWN_DELETE_LOCKED] });
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (user.role === ROLE_OWNER) await this.assertNotLastSuperAdmin(tx, id, 'user');
      // The email is replaced by an unroutable tombstone so Better Auth can never match a deleted account by email
      // and the address is free again (Laravel only has its partial unique index for that).
      await tx.auth_user.update({
        where: { id },
        data: { isActive: false, deletedAt: now, updatedAt: now, email: `deleted+${id}.${now.getTime()}@deleted.invalid` },
      });
      await tx.auth_account.deleteMany({ where: { userId: id } });
      await this.audit(tx, actor, 'deleted', id, { role: user.role ?? null, is_active: user.isActive }, {});
    });
    await this.endSessions(id);
  }

  /**
   * Locks every active Super Admin row (so two Super Admins demoting each other at the same moment serialise) and refuses when
   * `targetId` is the only one left.
   */
  private async assertNotLastSuperAdmin(tx: Prisma.TransactionClient, targetId: number, field: string): Promise<void> {
    const active = await tx.$queryRaw<{ id: number }[]>`SELECT "id" FROM auth_user
      WHERE "role" = ${ROLE_OWNER} AND "isActive" = TRUE AND "deletedAt" IS NULL ORDER BY "id" FOR UPDATE`;
    if (active.some((row) => row.id === targetId) && active.length <= 1) throw validationException({ [field]: [LAST_SUPER_ADMIN] });
  }

  // ---------- own account ----------

  /** Own password change (owner or viewer); clears must_change_password. Every OTHER session of the account ends. */
  async changeOwnPassword(userId: number, password: string, currentSessionId: number): Promise<MeResource> {
    await this.setPassword(userId, password, false);
    await this.endSessions(userId, currentSessionId);
    return this.meOf(userId);
  }

  /** Is `candidate` the account's current password? (Hash::check against the credential row; false when none.) */
  async passwordMatches(userId: number, candidate: unknown): Promise<boolean> {
    if (typeof candidate !== 'string') return false;
    const account = await this.prisma.auth_account.findFirst({ where: { userId, providerId: 'credential' }, select: { password: true } });
    return account?.password ? verifyPassword({ hash: account.password, password: candidate }) : false;
  }

  /** Owner's own name / email. A new email ends the other sessions and notifies the OLD address (security round 2, L4). */
  async updateProfile(userId: number, data: { name: string; email: string }, currentSessionId: number): Promise<MeResource> {
    const before = await this.prisma.auth_user.findFirstOrThrow({ where: { id: userId, deletedAt: null }, select: { email: true } });
    await this.prisma.auth_user.update({ where: { id: userId }, data: { name: data.name, email: data.email, updatedAt: new Date() } });
    if (before.email !== data.email) {
      await this.endSessions(userId, currentSessionId);
      try {
        await this.mail.send(signInEmailChangedMail(before.email, data.email));
      } catch (error) {
        // the change is already saved; a mail outage must not undo it or reveal anything
        this.logger.error(`SignInEmailChanged mail failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return this.meOf(userId);
  }

  // ---------- shared ----------

  async meOf(userId: number): Promise<MeResource> {
    const user = await this.prisma.auth_user.findFirstOrThrow({ where: { id: userId, deletedAt: null }, select: USER_SELECT });
    const [resource] = await this.presenter.present([user]);
    return { ...resource, permissions: await this.permissions.forRole(user.role) };
  }

  /** Replaces the credential hash, sets the flags and stamps password_changed_at. Does not touch sessions. */
  async setPassword(userId: number, password: string, mustChange: boolean, client?: Prisma.TransactionClient): Promise<void> {
    const hash = await hashPassword(password);
    const now = new Date();
    const run = (work: (tx: Prisma.TransactionClient) => Promise<void>) => (client ? work(client) : this.prisma.$transaction(work));
    await run(async (tx) => {
      const updated = await tx.auth_account.updateMany({
        where: { userId, providerId: 'credential' },
        data: { password: hash, updatedAt: now },
      });
      if (updated.count === 0) {
        await tx.auth_account.create({ data: { userId, providerId: 'credential', accountId: String(userId), password: hash } });
      }
      await tx.auth_user.update({
        where: { id: userId },
        data: { mustChangePassword: mustChange, passwordChangedAt: now, updatedAt: now },
      });
    });
  }

  /** `User::endSessions($except)`: signs the user out everywhere, optionally keeping the current session. */
  async endSessions(userId: number, exceptSessionId?: number): Promise<void> {
    await this.prisma.auth_session.deleteMany({
      where: { userId, ...(exceptSessionId === undefined ? {} : { id: { not: exceptSessionId } }) },
    });
  }

  /** History row of an account change (subject "users" -> activity_log; only a Super Admin can read it). Never carries a password, hash or token. */
  private async audit(
    tx: Prisma.TransactionClient,
    actor: Actor,
    event: 'created' | 'updated' | 'deleted',
    subjectId: number,
    old: Record<string, unknown>,
    attributes: Record<string, unknown>,
    description: string = event,
  ): Promise<void> {
    const now = this.clock.nowSeconds();
    await tx.activity_log.create({
      data: {
        log_name: 'default',
        description,
        subject_type: `${MORPH_PREFIX}User`,
        subject_id: BigInt(subjectId),
        event,
        causer_type: `${MORPH_PREFIX}User`,
        causer_id: BigInt(actor.id),
        attribute_changes: { old, attributes } as Prisma.InputJsonValue,
        properties: [],
        created_at: now,
        updated_at: now,
      },
    });
  }

  /** Sorted area codes of area ids (history shows names, not ids). */
  private async areaCodes(tx: Prisma.TransactionClient, ids: (number | bigint)[]): Promise<string> {
    if (ids.length === 0) return '';
    const rows = await tx.areas.findMany({ where: { id: { in: ids.map(BigInt) } }, select: { code: true } });
    return rows
      .map((r) => r.code)
      .sort()
      .join(', ');
  }

  /** `$user->areas()->sync($ids)`. Callers validated the ids; an id that vanished since fails on the areas FK (-> 5xx, not silent). */
  private async syncAreas(tx: Prisma.TransactionClient, userId: number, areaIds: number[]): Promise<void> {
    const wanted = [...new Set(areaIds)].map((id) => BigInt(id));
    await tx.user_areas.deleteMany({ where: { user_id: BigInt(userId), area_id: { notIn: wanted } } });
    const now = new Date();
    await tx.user_areas.createMany({
      data: wanted.map((area_id) => ({ user_id: BigInt(userId), area_id, created_at: now, updated_at: now })),
      skipDuplicates: true,
    });
  }
}
