import { Injectable } from '@nestjs/common';
import { ROLE_NAMES, ROLE_OWNER, ROLE_VIEWER, roleNameOf, type RoleName } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from './users.service';
import {
  PASSWORD_MESSAGES,
  boolInput,
  inList,
  passwordDefaults,
  requiredIf,
  validate,
  type Input,
  type Messages,
  type RuleFn,
} from '../common/validation/rules';

/** Laravel prepareForValidation: `email` is trimmed and lower-cased when it is a string. */
export const lowerEmail = (body: unknown): Input => {
  const input: Input = body !== null && typeof body === 'object' && !Array.isArray(body) ? { ...(body as Input) } : {};
  if (typeof input.email === 'string') input.email = input.email.trim().toLowerCase();
  return input;
};

const EMAIL_TAKEN: Messages = { 'email.unique': 'Email already used by another account' };

export interface UserWrite {
  name: string;
  email: string;
  /** Absent on an update = the account keeps its role. */
  role?: RoleName;
  area_ids: number[];
  is_active?: boolean;
}
export interface UserCreate extends UserWrite {
  role: RoleName;
  password: string;
  must_change_password: boolean;
  is_active: boolean;
}

/** The Form Requests of the users / me / password-reset routes (rules and messages ported 1:1). */
@Injectable()
export class AccountRequests {
  private readonly areaCache = new WeakMap<Input, Promise<Set<string>>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
  ) {}

  /** `Rule::unique('users','email')->withoutTrashed()->ignore($id)`; case-insensitive like the lower(email) index. */
  private uniqueEmail(ignoreId?: number): RuleFn {
    return async (value, ctx) => {
      if (typeof value !== 'string') return null;
      const taken = await this.prisma.auth_user.findFirst({
        where: {
          email: { equals: value, mode: 'insensitive' },
          deletedAt: null,
          ...(ignoreId === undefined ? {} : { NOT: { id: ignoreId } }),
        },
        select: { id: true },
      });
      return taken ? ctx.message('unique', 'The email has already been taken.') : null;
    };
  }

  /** `Rule::exists('areas','id')->withoutTrashed()`; one query for the whole array. */
  private existingArea(): RuleFn {
    return async (value, ctx) => {
      if (!/^[+-]?\d+$/.test(String(value))) return null; // `integer` reports it (Laravel's exists would hit the database with it)
      let set = this.areaCache.get(ctx.input);
      if (!set) {
        const raw = Array.isArray(ctx.input.area_ids) ? ctx.input.area_ids : [];
        const candidates = raw.filter((v) => /^\d{1,18}$/.test(String(v))).map((v) => BigInt(String(v)));
        set = this.prisma.areas
          .findMany({ where: { id: { in: candidates }, deleted_at: null }, select: { id: true } })
          .then((rows) => new Set(rows.map((r) => String(r.id))));
        this.areaCache.set(ctx.input, set);
      }
      return (await set).has(String(BigInt(String(value))))
        ? null
        : ctx.message('exists', `The selected ${ctx.path.replace(/_/g, ' ')} is invalid.`);
    };
  }

  /**
   * POST /users (UserRequest, creating) and PUT /users/{id} (updating). Returns only the whitelisted fields.
   * M12: `role` is owner | admin | viewer (default: viewer when creating, the current role when updating). Admin and Viewer need
   * at least one area; a Super Admin sees every area, so `area_ids` is optional for it and ignored.
   */
  async userInput(body: unknown, updatingId?: number): Promise<UserCreate | UserWrite> {
    const input = lowerEmail(body);
    const creating = updatingId === undefined;
    let current: RoleName = ROLE_VIEWER;
    if (!creating) {
      const row = await this.prisma.auth_user.findFirst({ where: { id: updatingId, deletedAt: null }, select: { role: true } });
      current = roleNameOf(row?.role); // an unknown id fails later with 404; validation (422) answers first like Laravel
    }
    const requested = typeof input.role === 'string' ? input.role : undefined;
    // an invalid role is reported by the `role` rule below; the area rule then follows the role that is in effect
    const role: RoleName =
      requested !== undefined && (ROLE_NAMES as readonly string[]).includes(requested) ? (requested as RoleName) : current;
    const needsAreas = role !== ROLE_OWNER;
    await validate(
      input,
      {
        name: ['required', 'string', 'max:255'],
        email: ['required', 'string', 'email', 'max:255', this.uniqueEmail(updatingId)],
        role: ['sometimes', 'string', inList(ROLE_NAMES)],
        area_ids: needsAreas ? ['required', 'array', 'min:1'] : ['nullable', 'array'],
        'area_ids.*': ['integer', 'distinct', this.existingArea()],
        is_active: ['sometimes', 'boolean'],
        ...(creating
          ? { password: ['required', 'string', 'max:255', passwordDefaults()], must_change_password: ['sometimes', 'boolean'] }
          : {}),
      },
      {
        ...PASSWORD_MESSAGES,
        ...EMAIL_TAKEN,
        'area_ids.required': 'Pick at least one area',
        'area_ids.min': 'Pick at least one area',
      },
    );
    const base: UserWrite = {
      name: input.name as string,
      email: input.email as string,
      ...(requested === undefined ? {} : { role }),
      area_ids: Array.isArray(input.area_ids) ? (input.area_ids as unknown[]).map((v) => Number(v)) : [],
      ...(input.is_active === undefined ? {} : { is_active: boolInput(input.is_active, true) }),
    };
    if (!creating) return base;
    return {
      ...base,
      role,
      password: input.password as string,
      must_change_password: boolInput(input.must_change_password, true),
      is_active: boolInput(input.is_active, true),
    };
  }

  /** POST /users/{id}/reset-password (ResetUserPasswordRequest). */
  async resetPasswordInput(body: unknown): Promise<{ password: string; must_change_password: boolean }> {
    const input = lowerEmail(body);
    await validate(
      input,
      { password: ['required', 'string', 'max:255', passwordDefaults()], must_change_password: ['sometimes', 'boolean'] },
      PASSWORD_MESSAGES,
    );
    return { password: input.password as string, must_change_password: boolInput(input.must_change_password, true) };
  }

  /** PUT /me (UpdateProfileRequest). The `update-profile` gate already ran (403 for a viewer). */
  async profileInput(body: unknown, userId: number, currentEmail: string): Promise<{ name: string; email: string }> {
    const input = lowerEmail(body);
    const emailChanges = (i: Input) => typeof i.email === 'string' && i.email !== currentEmail.toLowerCase();
    const currentPasswordRule: RuleFn = async (value, ctx) =>
      (await this.users.passwordMatches(userId, value)) ? null : ctx.message('current_password', 'The password is incorrect.');
    await validate(
      input,
      {
        name: ['required', 'string', 'max:255'],
        email: ['required', 'string', 'email', 'max:255', this.uniqueEmail(userId)],
        current_password: [requiredIf(emailChanges), 'nullable', 'string', currentPasswordRule],
      },
      {
        ...EMAIL_TAKEN,
        'current_password.required': 'Enter your current password to change the email.',
        'current_password.current_password': 'Current password is incorrect',
      },
    );
    return { name: input.name as string, email: input.email as string };
  }

  /** PUT /me/password (ChangePasswordRequest). */
  async changePasswordInput(body: unknown, userId: number): Promise<{ password: string }> {
    const input = lowerEmail(body);
    const currentOk: RuleFn = async (value, ctx) =>
      typeof value === 'string' && (await this.users.passwordMatches(userId, value))
        ? null
        : ctx.message('current_password', 'Current password is incorrect');
    await validate(
      input,
      {
        current_password: ['required', 'string', currentOk],
        password: ['required', 'string', 'max:255', 'confirmed', 'different:current_password', passwordDefaults()],
      },
      { ...PASSWORD_MESSAGES, 'password.different': 'Must be different from the old password' },
    );
    return { password: input.password as string };
  }

  /** POST /forgot-password (ForgotPasswordRequest). */
  async forgotInput(body: unknown): Promise<{ email: string }> {
    const input = lowerEmail(body);
    await validate(input, { email: ['required', 'string', 'email', 'max:255'] });
    return { email: input.email as string };
  }

  /** POST /reset-password (ResetPasswordRequest). */
  async resetInput(body: unknown): Promise<{ token: string; email: string; password: string }> {
    const input = lowerEmail(body);
    await validate(
      input,
      {
        token: ['required', 'string', 'max:128'],
        email: ['required', 'string', 'email', 'max:255'],
        password: ['required', 'string', 'max:255', 'confirmed', passwordDefaults()],
      },
      PASSWORD_MESSAGES,
    );
    return { token: input.token as string, email: input.email as string, password: input.password as string };
  }
}
