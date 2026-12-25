import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { DashboardChartsService } from './dashboard-charts.service';
import { DashboardRequest } from './dashboard.request';
import { DashboardService } from './dashboard.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Phase 18, Dashboard. Permission `dashboard.view`; every section also needs its own module view permission and is left out otherwise.
 * Query (all three routes): `start` and `end` (Y-m-d, inclusive; send both or neither; default the first day of this month to today,
 * Asia/Jakarta; end not in the future, end >= start, at most 366 days) and `filter[area_id]` (omitted = every area the user may see;
 * an area the user may not see is 403). Cached for 90 seconds.
 */
@ApiTags('dashboard')
@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly request: DashboardRequest,
    private readonly summary: DashboardService,
    private readonly charts: DashboardChartsService,
  ) {}

  /** KPI tiles (`kpis`), "Needs attention" rows (`attention`, red first, count 0 left out) and `meta` for the range and area. */
  @Get('summary')
  @RequirePermission('dashboard.view')
  @Limiter('heavy-read')
  async summaryOf(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    const o = await this.request.options(query);
    return { data: await this.summary.summary(userOf(req), o.start, o.end, o.area_id) };
  }

  /** Technical charts: C1 PM vs CM `trend` (bucket day / week / month, zero-filled) and C2 the PM / CM `split`. Without `activity.view` only `meta`. */
  @Get('charts/technical')
  @RequirePermission('dashboard.view')
  @Limiter('heavy-read')
  async technicalCharts(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    const o = await this.request.options(query);
    return { data: await this.charts.technical(userOf(req), o.start, o.end, o.area_id) };
  }

  /** Safety charts: C5 `incident_types` (six chart types, zero counts included, exactly per incident date). Without `incident.view` only `meta`. */
  @Get('charts/safety')
  @RequirePermission('dashboard.view')
  @Limiter('heavy-read')
  async safetyCharts(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: unknown }> {
    const o = await this.request.options(query);
    return { data: await this.charts.safety(userOf(req), o.start, o.end, o.area_id) };
  }
}
