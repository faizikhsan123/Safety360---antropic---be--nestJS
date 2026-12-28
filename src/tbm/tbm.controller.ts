import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import { Idempotent } from '../common/idempotency/idempotent.interceptor';
import type { Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { TbmService, type Json } from './tbm.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Safety Sharing (TBM) sessions (area scoped; only the owner can see / restore / permanently delete deleted ones). */
@ApiTags('tbm-sessions')
@Controller('tbm-sessions')
export class TbmController {
  constructor(
    private readonly tbm: TbmService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** List, newest first. Query: filter[area_id|from|to|q|trashed=only|with] (the same names without `filter[]` also work), page, per_page (max 100). */
  @Get()
  @RequirePermission('tbm.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.tbm.list(userOf(req), query, publicPath(this.env, req));
  }

  /** Sessions, average attendees per session and unique topics (same filters as the list). */
  @Get('summary')
  @Limiter('heavy-read')
  @RequirePermission('tbm.view')
  async summary(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    return { data: await this.tbm.summary(userOf(req), query) };
  }

  /** Active workers of an area, for the attendee picker. Query: `area_id` (required). */
  @Get('options')
  @RequirePermission('tbm.view')
  async options(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json[] }> {
    return { data: await this.tbm.options(userOf(req), query) };
  }

  /** Was this topic used in the same area within `tbm_repeat_days` before the date? Query: area_id, topic, date, exclude_id. NOT wrapped in `data`. */
  @Get('repeat-check')
  @RequirePermission('tbm.view')
  repeatCheck(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Json> {
    return this.tbm.repeatCheck(userOf(req), query);
  }

  /** Monthly recap of one area. Query: area_id, month (YYYY-MM). NOT wrapped in `data`. */
  @Get('recap')
  @Limiter('heavy-read')
  @RequirePermission('tbm.view')
  recap(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Json> {
    return this.tbm.recap(userOf(req), query);
  }

  @Get(':id')
  @RequirePermission('tbm.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.tbm.show(userOf(req), id) };
  }

  /** Create a session. 422 on `confirm_repeat` when the topic repeats and `confirm_repeat` is not true. Optional `Idempotency-Key`. */
  @Post()
  @HttpCode(201)
  @Limiter('create')
  @Idempotent()
  @RequirePermission('tbm.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.tbm.create(userOf(req), body) };
  }

  @Put(':id')
  @RequirePermission('tbm.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.tbm.update(userOf(req), id, body) };
  }

  /** Soft delete. Body: `{reason}` (5-1000 characters). */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('tbm.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.tbm.destroy(userOf(req), id, body);
  }

  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('tbm.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.tbm.restore(userOf(req), id) };
  }

  /** Permanently delete an already soft-deleted session. Body: `{reason}`. 409 when not soft-deleted yet. */
  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('tbm.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.tbm.forceDestroy(userOf(req), id, body);
  }
}
