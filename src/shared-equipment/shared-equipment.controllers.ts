import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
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
import { PeriodPipe } from './period.pipe';
import { SharedEquipmentSubmissionsService } from './shared-equipment-submissions.service';
import { SharedEquipmentService } from './shared-equipment.service';
import type { Json } from '../tools/tools.support';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Monthly submission of the shared equipment check and its history. Declared BEFORE the unit controller so
 * `shared-equipment/submissions` wins over `shared-equipment/:id`.
 */
@ApiTags('shared-equipment-submissions')
@Controller('shared-equipment/submissions')
export class SharedEquipmentSubmissionsController {
  constructor(
    private readonly submissions: SharedEquipmentSubmissionsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** History. Query: filter[area_id], filter[year], filter[status], sort, page, per_page. */
  @Get()
  @RequirePermission('shared_equipment.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.submissions.index(userOf(req), query, publicPath(this.env, req));
  }

  /** Submit the month of one area (200; idempotent). Body: `{area_id, period, note?}`. */
  @Post()
  @HttpCode(200)
  @Limiter('create')
  @Idempotent()
  @RequirePermission('shared_equipment.update')
  async submit(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.submissions.submit(userOf(req), body) };
  }

  @Get(':id')
  @RequirePermission('shared_equipment.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.submissions.detail(userOf(req), id) };
  }

  /** Reopen a submitted month. Body: `{reason}`. 409 when it is not submitted. */
  @Post(':id/reopen')
  @OwnerOnly()
  @HttpCode(200)
  @Limiter('create')
  @RequirePermission('shared_equipment.update')
  async reopen(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.submissions.reopen(userOf(req), id, body) };
  }
}

/** Shared equipment units per area and their monthly availability check (module `shared_equipment`; area scoped). */
@ApiTags('shared-equipment')
@Controller('shared-equipment')
export class SharedEquipmentController {
  constructor(
    private readonly units: SharedEquipmentService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Query: filter[area_id|category_id|status|search|trashed], sort, page, per_page. */
  @Get()
  @RequirePermission('shared_equipment.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.units.list(userOf(req), query, publicPath(this.env, req));
  }

  /** The monthly view. Query: filter[area_id], filter[period] (default this month), filter[category_id]. */
  @Get('checks')
  @RequirePermission('shared_equipment.view')
  async checks(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json[]; meta: Json }> {
    return this.units.checks(userOf(req), await this.units.viewFilters(query));
  }

  @Post()
  @HttpCode(201)
  @Limiter('create')
  @RequirePermission('shared_equipment.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.units.create(userOf(req), body) };
  }

  @Get(':id')
  @RequirePermission('shared_equipment.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.units.find(userOf(req), id) };
  }

  /** 422 on `area_id` when the unit has a check in a submitted month. */
  @Put(':id')
  @RequirePermission('shared_equipment.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.units.update(userOf(req), id, body) };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('shared_equipment.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.units.destroy(userOf(req), id);
  }

  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('shared_equipment.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.units.restore(userOf(req), id) };
  }

  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('shared_equipment.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.units.forceDestroy(userOf(req), id, body);
  }

  /** Record or replace the check of one month (201 when new, 200 when replaced). Body: `{result, note?, checked_on?}`. */
  @Put(':id/checks/:period')
  @Limiter('create')
  @RequirePermission('shared_equipment.update')
  async saveCheck(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param('id', NumericIdPipe) id: number,
    @Param('period', PeriodPipe) period: string,
    @Body() body: unknown,
  ): Promise<{ data: Json }> {
    const saved = await this.units.saveCheck(userOf(req), id, period, body);
    res.status(saved.created ? 201 : 200);
    return { data: saved.data };
  }

  @Delete(':id/checks/:period')
  @HttpCode(204)
  @RequirePermission('shared_equipment.update')
  async clearCheck(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Param('period', PeriodPipe) period: string,
  ): Promise<void> {
    await this.units.clearCheck(userOf(req), id, period);
  }
}
