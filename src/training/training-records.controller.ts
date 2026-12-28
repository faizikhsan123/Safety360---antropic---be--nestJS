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
import { TrainingRecordsService, type Json } from './training-records.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Training records (permission module `training`; writes are Super Admin only through the permission matrix). Area scoping goes
 * through the worker: a viewer only sees records of workers in their areas, another area's record is a 404.
 * Like Laravel, `POST` has no idempotency key and no `create` throttle.
 */
@ApiTags('training-records')
@Controller('training-records')
export class TrainingRecordsController {
  constructor(
    private readonly records: TrainingRecordsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * List training records (paginated). Query: filter[worker_id], filter[training_id], filter[status]=done|scheduled|waiting,
   * filter[area_id] (the worker's area), filter[group] (TNA group title), filter[search] (worker name / UID, training code or
   * name, provider), filter[date_from], filter[date_to] (Y-m-d, matches date or scheduled_date), filter[overdue]=1 (scheduled and
   * scheduled_date before today), filter[trashed]=with|only, sort=date|-date|scheduled_date|-scheduled_date|expiry_date|id|
   * created_at|updated_at (default -updated_at; empty dates last), page, per_page (max 100).
   */
  @Get()
  @RequirePermission('training.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.records.list(userOf(req), query, publicPath(this.env, req));
  }

  /** Record training / schedule / waiting. The replace rule removes older scheduled / waiting records. */
  @Post()
  @HttpCode(201)
  @RequirePermission('training.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.records.create(userOf(req), body) };
  }

  /** One record (deleted records too). */
  @Get(':id')
  @RequirePermission('training.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.records.show(userOf(req), id) };
  }

  /** Update; deleted records cannot be edited (404), restore them first. */
  @Put(':id')
  @RequirePermission('training.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.records.update(userOf(req), id, body) };
  }

  /** Soft delete. */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('training.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.records.destroy(userOf(req), id);
  }

  /** Restore a soft-deleted record (the replace rule is not applied again). */
  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('training.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.records.restore(userOf(req), id) };
  }

  /** Permanently delete an already soft-deleted record. Body: `{reason}`. 409 when not soft-deleted yet. */
  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('training.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.records.forceDestroy(userOf(req), id, body);
  }
}
