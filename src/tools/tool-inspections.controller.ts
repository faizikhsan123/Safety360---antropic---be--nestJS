import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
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
import { ToolInspectionService } from './tool-inspection.service';
import type { Json } from './tools.support';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Monthly tools inspection of one worker (module `tools`; writes need `update`; area scoped, another area's inspection is 404). */
@ApiTags('tool-inspections')
@Controller('tool-inspections')
export class ToolInspectionsController {
  constructor(
    private readonly inspections: ToolInspectionService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Every Active worker of the visible areas with the state of the month. Query: filter[area_id], filter[search], filter[period]. */
  @Get('board')
  @RequirePermission('tools.view')
  board(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json[]; meta: Json }> {
    return this.inspections.board(userOf(req), query);
  }

  /** History. Query: filter[area_id|worker_id|year|period|status], sort, page, per_page. */
  @Get()
  @RequirePermission('tools.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.inspections.index(userOf(req), query, publicPath(this.env, req));
  }

  /** Get or create the draft of a worker and month (200, idempotent). Body: `{worker_id, period, tool_template_id?}`. */
  @Post('start')
  @HttpCode(200)
  @Limiter('create')
  @RequirePermission('tools.update')
  async start(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.inspections.start(userOf(req), body) };
  }

  /** Alias of `start`. */
  @Post()
  @HttpCode(200)
  @Limiter('create')
  @RequirePermission('tools.update')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.inspections.start(userOf(req), body) };
  }

  @Get(':id')
  @RequirePermission('tools.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.inspections.detail(userOf(req), id) };
  }

  /** Header. Body (only the sent fields change): `{inspected_on, inspected_by_worker_id, note}`. 409 when submitted. */
  @Put(':id')
  @RequirePermission('tools.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.inspections.updateHeader(userOf(req), id, body) };
  }

  /** Autosave of one row. */
  @Put(':id/rows/:rowId')
  @RequirePermission('tools.update')
  updateRow(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Param('rowId', NumericIdPipe) rowId: number,
    @Body() body: unknown,
  ): Promise<{ data: Json; meta: Json }> {
    return this.inspections.updateRow(userOf(req), id, rowId, body);
  }

  @Post(':id/mark-all-available')
  @HttpCode(200)
  @RequirePermission('tools.update')
  async markAll(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.inspections.markAllAvailable(userOf(req), id) };
  }

  /** Submit (idempotent; a submitted inspection is returned unchanged). */
  @Post(':id/submit')
  @HttpCode(200)
  @Limiter('create')
  @Idempotent()
  @RequirePermission('tools.update')
  async submit(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.inspections.submit(userOf(req), id) };
  }

  /** Reopen. Body: `{reason}` (5 to 500 chars). */
  @Post(':id/reopen')
  @OwnerOnly()
  @HttpCode(200)
  @Limiter('create')
  @RequirePermission('tools.update')
  async reopen(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.inspections.reopen(userOf(req), id, body) };
  }
}
