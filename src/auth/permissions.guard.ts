import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLE_OWNER } from './permissions';
import { PermissionsService } from './permissions.service';
import { REQUIRE_GATE, REQUIRE_PERMISSION, type GateName } from './require-permission.decorator';
import type { AuthedRequest, SessionUser } from './session.guard';

/** Gate::define(...) equivalents that are not a permission name. */
const GATES: Record<GateName, (user: SessionUser) => boolean> = {
  // Only the main account may change its own name / email.
  'update-profile': (user) => user.role === ROLE_OWNER,
};

/**
 * Global guard, after the session + active checks and the throttles. Handlers without @RequirePermission / @RequireGate
 * pass (they are still authenticated). Denied => 403 `{message:"This action is unauthorized."}` like Laravel.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissions: PermissionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const required = this.reflector.getAllAndOverride<string[] | undefined>(REQUIRE_PERMISSION, targets);
    const gate = this.reflector.getAllAndOverride<GateName | undefined>(REQUIRE_GATE, targets);
    if (!required?.length && !gate) return true;

    const user = context.switchToHttp().getRequest<AuthedRequest>().authUser;
    if (!user) throw new ForbiddenException(); // @Public routes must not carry permissions; fail closed

    if (gate && !GATES[gate](user)) throw new ForbiddenException();
    for (const permission of required ?? []) {
      if (!(await this.permissions.can(user.role, permission))) throw new ForbiddenException();
    }
    return true;
  }
}
