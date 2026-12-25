import { Body, Controller, Get, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { SafetyStatisticsService, type Json } from './safety-statistics.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Monthly Statistics: manpower, Total work man-hours, incidents, FR and SR (permission module "incident"). */
@ApiTags('safety-statistics')
@Controller('safety-statistics')
export class SafetyStatisticsController {
  constructor(private readonly statistics: SafetyStatisticsService) {}

  /** `selected`, `months` and `charts`. Query: filter[area_id], filter[period]=YYYY-MM, or filter[start_date] (+ filter[end_date]), at most 36 months. */
  @Get()
  @Limiter('heavy-read')
  @RequirePermission('incident.view')
  async index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    return { data: await this.statistics.report(userOf(req), await this.statistics.filters(query)) };
  }

  /** Enter the Total work man-hours of an area and month (capped by manpower x days x the daily limit). Body: `{area_id, period, man_hours, note}`. */
  @Put()
  @RequirePermission('incident.update')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.statistics.save(userOf(req), body) };
  }
}
