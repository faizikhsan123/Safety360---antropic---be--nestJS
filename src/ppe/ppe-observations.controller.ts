import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import type { Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { PpeObservationsService, type Json } from './ppe-observations.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** PPE compliance observations (area scoped; only the owner can see / restore / permanently delete deleted ones). */
@ApiTags('ppe-observations')
@Controller('ppe-observations')
export class PpeObservationsController {
  constructor(
    private readonly observations: PpeObservationsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** List (paginated, newest first). Query: filter[area_id], filter[worker_id], filter[period]=YYYY-MM, filter[result]=compliant|non_compliant|unsafe, filter[search], filter[trashed]=only|with (owner only), page, per_page (max 100). */
  @Get()
  @RequirePermission('ppe.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.observations.list(userOf(req), query, publicPath(this.env, req));
  }

  /** Compliance statistics per worker and in total (`filter[area_id]`, `filter[period]` only). */
  @Get('stats')
  @RequirePermission('ppe.view')
  async stats(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    return { data: await this.observations.stats(userOf(req), query) };
  }

  @Get(':id')
  @RequirePermission('ppe.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.observations.show(userOf(req), id) };
  }

  /** Record an observation. `is_compliant` is derived from `not_worn`. */
  @Post()
  @HttpCode(201)
  @RequirePermission('ppe.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.observations.create(userOf(req), body) };
  }

  @Put(':id')
  @RequirePermission('ppe.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.observations.update(userOf(req), id, body) };
  }

  /** Soft delete. Body: `{reason}` (5-1000 characters). */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('ppe.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.observations.destroy(userOf(req), id, body);
  }

  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('ppe.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.observations.restore(userOf(req), id) };
  }

  /** Permanently delete an already soft-deleted observation. Body: `{reason}`. 409 when not soft-deleted yet. */
  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('ppe.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.observations.forceDestroy(userOf(req), id, body);
  }
}
