import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { TechReportsService } from './tech-reports.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Read-only technical reports: analytics, PMI coverage and the history of one tag (all need `activity.view`, all area scoped). */
@ApiTags('tech-activities')
@Controller()
export class TechReportsController {
  constructor(private readonly reports: TechReportsService) {}

  /**
   * Technical analytics: the period summary, 16 months of PM / CM trend and the top 10 tags.
   * Query: filter[period]=YYYY-MM (alias `period`), filter[area_id] (alias `area` = area code). Cached for 5 minutes per user / area set.
   */
  @Get('analytics/technical')
  @RequirePermission('activity.view')
  @Limiter('heavy-read')
  async technical(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    return { data: await this.reports.technical(userOf(req), query) };
  }

  /** Per tag and month: how many non-cancelled activities used it. Query: filter[year] (required), filter[area_id], filter[instrument_type_id]. */
  @Get('pmi-coverage')
  @RequirePermission('activity.view')
  async pmiCoverage(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    return { data: await this.reports.pmiCoverage(userOf(req), query) };
  }

  /** Activity count and first / last date of one equipment tag. Query: filter[date_from], filter[date_to]. */
  @Get('equipment/:id/activity-summary')
  @RequirePermission('activity.view')
  async tagHistory(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: unknown }> {
    return { data: await this.reports.tagHistory(userOf(req), id, query) };
  }
}
