import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { TrainingReportsService } from './training-reports.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Training pages (permission `training.view`, area scoped through the workers). Only Active workers unless
 * `filter[include_inactive]=1`. Query keys exactly as Laravel reads them: filter[area_id], filter[group], filter[include_inactive],
 * filter[required_only], filter[status], filter[training_id] (there is no `?area=`).
 */
@ApiTags('training')
@Controller()
export class TrainingReportsController {
  constructor(private readonly reports: TrainingReportsService) {}

  /** Training Status matrix. Query: filter[area_id], filter[group], filter[include_inactive]=1. Cells (keyed by training id) only for trainings with a done + pass record. */
  @Get('training/status-matrix')
  @RequirePermission('training.view')
  async statusMatrix(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    return { data: await this.reports.statusMatrix(userOf(req), await this.reports.options(query)) };
  }

  /**
   * Training Compliance per area. Query: filter[area_id], filter[group], filter[required_only]=1, filter[include_inactive]=1.
   * Cells: 2 required + trained & passed (not expired), 1 required not (validly) trained, 0 not required but trained; missing =
   * not applicable. percent has 1 decimal, null when nothing is required. Totals = sum fulfilled / sum required.
   */
  @Get('training/compliance')
  @RequirePermission('training.view')
  async compliance(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    return { data: await this.reports.compliance(userOf(req), await this.reports.options(query)) };
  }

  /** One training with every worker (the TNA compliance matrix by training). Query: filter[area_id], filter[status]=fulfilled|expired|expiring|scheduled|not_trained, filter[include_inactive]=1. Deleted training: 404. */
  @Get('training/by-training/:id')
  @RequirePermission('training.view')
  async byTraining(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: unknown }> {
    return { data: await this.reports.byTraining(userOf(req), id, await this.reports.options(query)) };
  }

  /** Training summary of one worker: Required N / Fulfilled M (%), required trainings with status, planned (scheduled + waiting) and history (done). */
  @Get('workers/:id/training-summary')
  @RequirePermission('training.view')
  async workerSummary(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: unknown }> {
    return { data: await this.reports.workerSummary(userOf(req), id) };
  }
}
