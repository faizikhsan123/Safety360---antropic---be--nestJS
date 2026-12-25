import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Limiter } from '../common/http/limiters';
import { AccountRequests } from '../users/users.requests';
import { UsersService } from '../users/users.service';
import { MeService, type Me } from './me.service';
import { RequireGate } from './require-permission.decorator';
import type { AuthedRequest } from './session.guard';

@ApiTags('Auth')
@Controller('me')
export class MeController {
  constructor(
    private readonly me: MeService,
    private readonly users: UsersService,
    private readonly requests: AccountRequests,
  ) {}

  /** The signed-in account, its areas and permission names. Route: GET /api/v1/me (same path as Laravel). */
  @Get()
  @ApiOkResponse({ description: '{ data: Me }' })
  async show(@Req() req: AuthedRequest): Promise<{ data: Me }> {
    return { data: await this.me.build(req.authUser!.id) };
  }

  /**
   * Change own name / email (main account only; read-only users get 403 from the `update-profile` gate).
   * Body: name, email, current_password (required only when the email changes; 422 errors.current_password).
   * A new email signs out every other session of the account and sends a notice to the old address.
   * 429 after 6 profile / password changes per minute (shared budget with PUT /me/password).
   */
  @Put()
  @Limiter('account-update')
  @RequireGate('update-profile')
  async update(@Req() req: AuthedRequest, @Body() body: unknown): Promise<{ data: Me }> {
    const user = req.authUser!;
    const input = await this.requests.profileInput(body, user.id, user.email);
    return { data: await this.users.updateProfile(user.id, input, user.sessionId) };
  }

  /** Change own password (any account). Clears must_change_password and signs out every other session of the account. */
  @Put('password')
  @Limiter('account-update')
  async updatePassword(@Req() req: AuthedRequest, @Body() body: unknown): Promise<{ data: Me }> {
    const user = req.authUser!;
    const input = await this.requests.changePasswordInput(body, user.id);
    return { data: await this.users.changeOwnPassword(user.id, input.password, user.sessionId) };
  }
}
