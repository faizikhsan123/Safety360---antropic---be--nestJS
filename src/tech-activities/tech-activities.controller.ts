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
import { TechActivitiesService, type Json } from './tech-activities.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Technical activity log (permission module `activity`; writes are Super Admin only through the permission matrix).
 * Area scoped: a viewer only sees activities of their areas (filters cannot widen that); another area's record is a 404.
 */
@ApiTags('tech-activities')
@Controller('tech-activities')
export class TechActivitiesController {
  constructor(
    private readonly activities: TechActivitiesService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * List technical activities (paginated).
   * Query: filter[area_id], filter[date_from] / filter[date_to] (Y-m-d) or filter[period]=YYYY-MM, filter[equipment_id],
   * filter[plant_area_id], filter[maintenance_class]=PM|CM, filter[activity_category_id], filter[priority], filter[status] (one status,
   * `not_done` = anything but Done / Cancelled, `not_cancelled`), filter[worker_id] (technician), filter[search] (number, notif,
   * issue, action, result, tag), filter[trashed]=with|only, sort=date|-date|number|-number|notif|-notif (empty notif always last)|
   * updated_at|-updated_at (default -date,-number), page, per_page (max 100).
   */
  @Get()
  @RequirePermission('activity.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.activities.list(userOf(req), query, publicPath(this.env, req));
  }

  /**
   * Summary numbers (port of the prototype techStats). Same filters as the list; usually filter[area_id] + filter[period]=YYYY-MM
   * (or date_from / date_to). Cancelled activities are not counted. hours = sum duration, work_hours = sum duration x manpower,
   * man_hours = sum work_hours of the period, ytd_man_hours = sum work_hours from 1-Jan of the end year to the end of the period.
   * Percentages are whole numbers, half up (K87; null without activities).
   */
  @Get('stats')
  @RequirePermission('activity.view')
  async stats(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    return { data: await this.activities.stats(userOf(req), query) };
  }

  /** Add an activity; the number ACT-YYYY-NNNNN comes from the year of `date`. */
  @Post()
  @HttpCode(201)
  @RequirePermission('activity.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.activities.create(userOf(req), body) };
  }

  /** One activity (deleted ones too). */
  @Get(':id')
  @RequirePermission('activity.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.activities.show(userOf(req), id) };
  }

  /** Update; deleted activities cannot be edited (404), restore them first. The number never changes. */
  @Put(':id')
  @RequirePermission('activity.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.activities.update(userOf(req), id, body) };
  }

  /** Soft delete. */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('activity.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.activities.destroy(userOf(req), id);
  }

  /** Restore a soft-deleted activity. */
  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('activity.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.activities.restore(userOf(req), id) };
  }

  /** Permanently delete an already soft-deleted activity (its number is not reused). Body: {reason}. 409 when not soft-deleted yet. */
  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('activity.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.activities.forceDestroy(userOf(req), id, body);
  }

  /** The linked daily safety inspection and the inspections that can be linked (same area, submitted, within 7 days). */
  @Get(':id/inspection')
  @RequirePermission('activity.view', 'inspection.view')
  async inspection(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.activities.activityOptions(userOf(req), id) };
  }

  /** Link (or unlink with null) an inspection. Body: { inspection_id: number | null }. */
  @Put(':id/inspection')
  @HttpCode(204)
  @RequirePermission('activity.update', 'inspection.view')
  async link(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.activities.setActivityLink(userOf(req), id, body);
  }
}
