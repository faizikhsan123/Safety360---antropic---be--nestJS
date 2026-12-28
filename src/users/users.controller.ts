import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { APP_ENV } from '../config/tokens';
import type { AppEnv } from '../config/env';
import { publicPath } from '../common/http/public-url';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import type { Paginated } from '../common/pagination/paginator';
import { parseListQuery } from '../common/query/list-query';
import type { UserResource } from './user.resource';
import { AccountRequests, type UserCreate } from './users.requests';
import { USER_ALLOWED_FILTERS, USER_ALLOWED_SORTS, UsersService } from './users.service';

const actorOf = (req: Request): { id: number } => ({ id: (req as AuthedRequest).authUser!.id });

/**
 * Master Data -> Users. Super Admin only (`user.manage`, enforced by the global PermissionsGuard before anything runs; an Admin
 * or Viewer gets 403). Accounts have a role: "owner" (Super Admin, several allowed), "admin" (SPV) or "viewer". Your own
 * account cannot be edited / reset / deleted here (403 or 422), and the last active Super Admin cannot be demoted,
 * deactivated or deleted (422). Every `{id}` is looked up through UsersService.findManaged (404 unknown / deleted).
 */
@ApiTags('Users')
@Controller('users')
@RequirePermission('user.manage')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly requests: AccountRequests,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * List accounts (paginated): the main account first, then read-only users.
   * Query: filter[search] (name / email), filter[is_active]=1|0, sort (name, email, last_login_at, created_at, id), page,
   * per_page (default 25, max 100).
   */
  @Get()
  @ApiOkResponse({ description: '{ data: User[], links, meta }' })
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<UserResource>> {
    const parsed = parseListQuery(query, { allowedFilters: USER_ALLOWED_FILTERS, allowedSorts: USER_ALLOWED_SORTS });
    return this.users.list(parsed, publicPath(this.env, req));
  }

  /** Add an account. Body: name, email, password, role (owner | admin | viewer, default viewer), area_ids (min 1 unless owner). */
  @Post()
  @HttpCode(201)
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: UserResource }> {
    const input = (await this.requests.userInput(body)) as UserCreate;
    const id = await this.users.createUser(actorOf(req), input);
    return { data: await this.users.userResource(id) };
  }

  /** Edit an account (name, email, role, areas, active). Deactivating or changing role / areas signs the user out at once. */
  @Put(':id')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: UserResource }> {
    // Laravel order: the Form Request validates (422) before the controller looks the record up (404 / 403 self)
    const input = await this.requests.userInput(body, id);
    await this.users.updateUser(actorOf(req), id, input);
    return { data: await this.users.userResource(id) };
  }

  /** Delete an account (can no longer sign in; history keeps the name). Not yourself, not the last active Super Admin. */
  @Delete(':id')
  @HttpCode(204)
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.users.deleteUser(actorOf(req), id);
  }

  /** Set a new password for another account (must_change_password defaults to true). */
  @Post(':id/reset-password')
  @HttpCode(200)
  async resetPassword(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: UserResource }> {
    const input = await this.requests.resetPasswordInput(body);
    await this.users.resetUserPassword(actorOf(req), id, input.password, input.must_change_password);
    return { data: await this.users.userResource(id) };
  }
}
