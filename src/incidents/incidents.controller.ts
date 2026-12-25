import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Idempotent } from '../common/idempotency/idempotent.interceptor';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import type { Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { IncidentsService, type Json } from './incidents.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Incident reports (area scoped; only the owner can see / restore / permanently delete deleted ones). */
@ApiTags('incidents')
@Controller('incidents')
export class IncidentsController {
  constructor(
    private readonly incidents: IncidentsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** List, newest first. Query: filter[area_id|incident_type_id|status|period|start_date|end_date|search|trashed], page, per_page (max 100). */
  @Get()
  @RequirePermission('incident.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.incidents.list(userOf(req), query, publicPath(this.env, req));
  }

  /** Every incident type (deleted ones included: an old report keeps its type). */
  @Get('options')
  @RequirePermission('incident.view')
  async options(): Promise<{ data: Json[] }> {
    return { data: await this.incidents.options() };
  }

  /** This month, this year, accidents of the year and everything still open. Query: filter[area_id], filter[period]. */
  @Get('summary')
  @RequirePermission('incident.view')
  async summary(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    return { data: await this.incidents.summary(userOf(req), query) };
  }

  @Get(':id')
  @RequirePermission('incident.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.incidents.show(userOf(req), id) };
  }

  /** Report an incident (number INC-yyyy-nnnnn, status Reported). Optional `Idempotency-Key`. Like Laravel, no `create` throttle. */
  @Post()
  @HttpCode(201)
  @Idempotent()
  @RequirePermission('incident.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.incidents.create(userOf(req), body) };
  }

  @Put(':id')
  @RequirePermission('incident.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.incidents.update(userOf(req), id, body) };
  }

  /** Investigation: `{action: start|save|close, root_cause, corrective_action}`. */
  @Patch(':id/investigation')
  @RequirePermission('incident.update')
  async investigation(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.incidents.investigate(userOf(req), id, body) };
  }

  /** Soft delete. Body: `{reason}` (5-1000 characters). */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('incident.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.incidents.destroy(userOf(req), id, body);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequirePermission('incident.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.incidents.restore(userOf(req), id) };
  }

  /** Permanently delete an already soft-deleted incident. Body: `{reason}`. 409 when not soft-deleted yet or still referenced. */
  @Delete(':id/force')
  @HttpCode(204)
  @RequirePermission('incident.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.incidents.forceDestroy(userOf(req), id, body);
  }
}
