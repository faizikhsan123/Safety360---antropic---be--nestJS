import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Idempotent } from '../common/idempotency/idempotent.interceptor';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import type { Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { WorkInspectionsService, type Json, type NamedUser } from './work-inspections.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;
const namedUserOf = (req: Request): NamedUser => (req as AuthedRequest).authUser as NamedUser;

/** Daily Safety Inspection (area scoped; only the owner can see / restore / permanently delete deleted ones). */
@ApiTags('inspections')
@Controller('inspections')
export class WorkInspectionsController {
  constructor(
    private readonly inspections: WorkInspectionsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** List, newest first. Query: filter[area_id], filter[period]=YYYY-MM, filter[status], filter[result]=yes|no|na, filter[search], filter[trashed]=only|with (owner only), page, per_page (max 100). */
  @Get()
  @RequirePermission('inspection.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.inspections.list(userOf(req), query, publicPath(this.env, req));
  }

  /** Coverage of the weekdays of the month: submitted, drafts, NO answers, workdays, covered, coverage_pct. */
  @Get('stats')
  @RequirePermission('inspection.view')
  async stats(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    const { filters } = await this.inspections.filters(query);
    return { data: await this.inspections.stats(userOf(req), filters) };
  }

  @Get(':id')
  @RequirePermission('inspection.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.inspections.detail(userOf(req), id) };
  }

  /** Start a Draft from the area's latest Published checklist. Body: `{area_id}`. Sends `Idempotency-Key` safely. */
  @Post()
  @HttpCode(201)
  @Limiter('create')
  @Idempotent()
  @RequirePermission('inspection.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.inspections.start(namedUserOf(req), body) };
  }

  /** Draft header (optimistic `version`). */
  @Put(':id')
  @RequirePermission('inspection.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.inspections.saveHeader(userOf(req), id, body) };
  }

  /** One checklist answer (optimistic `version`). Body: `{answer: YES|NO|NA|null, note, version}`. */
  @Patch(':id/answers/:answerId')
  @RequirePermission('inspection.update')
  async answer(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Param('answerId', NumericIdPipe) answerId: number,
    @Body() body: unknown,
  ): Promise<{ data: Json }> {
    return { data: await this.inspections.saveAnswer(userOf(req), id, answerId, body) };
  }

  /** Submit: validates the draft and gives it its INS number. Repeating it changes nothing. */
  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('inspection.update')
  async submit(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.inspections.submit(userOf(req), id) };
  }

  /** Acknowledge a submitted inspection that has a NO answer. */
  @Post(':id/acknowledge')
  @HttpCode(200)
  @RequirePermission('inspection.update')
  async acknowledge(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.inspections.acknowledge(namedUserOf(req), id) };
  }

  /** Soft delete. Body: `{reason}` (5-1000 characters). */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('inspection.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.inspections.destroy(userOf(req), id, body);
  }

  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('inspection.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.inspections.restore(userOf(req), id) };
  }

  /** Permanently delete an already soft-deleted inspection. Body: `{reason}`. 409 when not deleted yet or still linked to an activity. */
  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('inspection.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.inspections.forceDestroy(userOf(req), id, body);
  }
}
