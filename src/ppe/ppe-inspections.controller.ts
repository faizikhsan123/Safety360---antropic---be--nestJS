import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { Limiter } from '../common/http/limiters';
import { PpeInspectionRequests } from './ppe-inspection.request';
import { PpeInspectionService, type Json, type PageMeta } from './ppe-inspection.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * PPE suitability inspections: a monthly matrix (workers x criteria) per area. Area scoped (another area's inspection is a 404);
 * a Completed inspection is read-only until it is reopened with a reason (409).
 */
@ApiTags('ppe-inspections')
@Controller('ppe-inspections')
export class PpeInspectionsController {
  constructor(
    private readonly inspections: PpeInspectionService,
    private readonly requests: PpeInspectionRequests,
  ) {}

  /** List inspections. Query: filter[area_id], filter[period]=YYYY-MM, filter[status]=Draft|Completed, filter[inspection_id], filter[month_from], filter[month_to], page, per_page (max 100). Response `{data, meta}`. */
  @Get()
  @RequirePermission('ppe.view')
  async index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json[]; meta: PageMeta }> {
    const { filters, page, perPage } = await this.requests.filters(query);
    return this.inspections.list(userOf(req), filters, page, perPage);
  }

  /** Results by worker and PPE type (worst result of the type). Extra filters: worker_id, ppe_check_type_id, result=OK|TL|X|NA|bad|empty, search. Throttled. */
  @Get('results')
  @Limiter('heavy-read')
  @RequirePermission('ppe.view')
  async results(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json[]; meta: PageMeta }> {
    const { filters, page, perPage } = await this.requests.filters(query);
    return this.inspections.search(userOf(req), filters, page, perPage);
  }

  /** Workers and PPE types that appear in the visible inspections (filter dropdowns). */
  @Get('options')
  @RequirePermission('ppe.view')
  async options(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    const { filters } = await this.requests.filters(query);
    return { data: await this.inspections.options(userOf(req), filters) };
  }

  /** Start the month's inspection of an area (or return the existing one): the roster and criteria are snapshot. Body: `{area_id, period, date}`. */
  @Post()
  @HttpCode(201)
  @Limiter('create')
  @RequirePermission('ppe.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    const input = await this.requests.start(body);
    const id = await this.inspections.start(userOf(req), input);
    return { data: await this.inspections.matrix(userOf(req), id) };
  }

  /** The whole matrix. Query: compare=1 adds `previous_result` from the previous month's inspection of the area. */
  @Get(':id')
  @Limiter('heavy-read')
  @RequirePermission('ppe.view')
  async show(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: Json }> {
    const compare = await this.requests.compare(query);
    return { data: await this.inspections.matrix(userOf(req), id, compare) };
  }

  /** Save one cell. Body: `{result: OK|TL|X|NA|null, note, version}`; a stale `version` is a 409. */
  @Patch(':id/cells/:cellId')
  @RequirePermission('ppe.update')
  async updateCell(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Param('cellId', NumericIdPipe) cellId: number,
    @Body() body: unknown,
  ): Promise<{ data: Json }> {
    const input = await this.requests.cell(body);
    return { data: await this.inspections.updateCell(userOf(req), id, cellId, input) };
  }

  /** Fill the blank cells of one worker and PPE type with Good. Body: `{worker_id, ppe_check_type_id}`. */
  @Post(':id/all-good')
  @HttpCode(204)
  @RequirePermission('ppe.update')
  async allGood(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    const input = await this.requests.allGood(body);
    await this.inspections.allGood(userOf(req), id, input.worker_id, input.ppe_check_type_id);
  }

  /** Complete the inspection. 422 lists the cells without a result and the Unfit / Needs follow-up cells without a note. */
  @Post(':id/complete')
  @HttpCode(204)
  @RequirePermission('ppe.update')
  async complete(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.inspections.complete(userOf(req), id);
  }

  /** Reopen a Completed inspection. Body: `{reason}`. */
  @Post(':id/reopen')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('ppe.update')
  async reopen(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    const reason = await this.requests.reopen(body);
    await this.inspections.reopen(userOf(req), id, reason);
  }
}
