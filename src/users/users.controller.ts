import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { APP_ENV } from '../config/tokens';
import type { AppEnv } from '../config/env';
import { publicPath } from '../common/http/public-url';
import { RequirePermission } from '../auth/require-permission.decorator';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import type { Paginated } from '../common/pagination/paginator';
import { parseListQuery } from '../common/query/list-query';
import type { UserResource } from './user.resource';
import { AccountRequests, type UserCreate } from './users.requests';
import { USER_ALLOWED_FILTERS, USER_ALLOWED_SORTS, UsersService } from './users.service';

/**
 * Master Data -> Users. Main account only (`user.manage`, enforced by the global PermissionsGuard before anything runs).
 * The list includes the main account (role "owner", first) but it cannot be edited, deactivated, deleted or reset here
 * (403): it uses /me instead. Every `{id}` is looked up through UsersService.findViewer (404 unknown / deleted, 403 owner).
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

  /** Add a read-only user. */
  @Post()
  @HttpCode(201)
  async store(@Body() body: unknown): Promise<{ data: UserResource }> {
    const input = (await this.requests.userInput(body)) as UserCreate;
    const id = await this.users.createViewer(input);
    return { data: await this.users.viewerResource(id) };
  }

  /** Edit a read-only user (name, email, areas, active). Deactivating signs them out at once. */
  @Put(':id')
  async update(@Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: UserResource }> {
    // Laravel order: the Form Request validates (422) before the controller looks the record up (404 / 403 owner)
    const input = await this.requests.userInput(body, id);
    await this.users.updateViewer(id, input);
    return { data: await this.users.viewerResource(id) };
  }

  /** Delete a read-only user (can no longer sign in; history keeps the name). */
  @Delete(':id')
  @HttpCode(204)
  async destroy(@Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.users.deleteViewer(id);
  }

  /** Set a new password for a read-only user (must_change_password defaults to true). */
  @Post(':id/reset-password')
  @HttpCode(200)
  async resetPassword(@Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: UserResource }> {
    const input = await this.requests.resetPasswordInput(body);
    await this.users.resetViewerPassword(id, input.password, input.must_change_password);
    return { data: await this.users.viewerResource(id) };
  }
}
