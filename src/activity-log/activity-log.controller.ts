import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { APP_ENV } from '../config/tokens';
import type { AppEnv } from '../config/env';
import { publicPath } from '../common/http/public-url';
import type { AreaUser } from '../areas/area-access.service';
import type { AuthedRequest } from '../auth/session.guard';
import type { Paginated } from '../common/pagination/paginator';
import { ActivityLogService, type ActivityResource } from './activity-log.service';

/** Change history of one record (PLT-04). No separate audit page in the menu (K28). The subject's own permission is checked inside. */
@ApiTags('Activity log')
@Controller('activity-log')
export class ActivityLogController {
  constructor(
    private readonly service: ActivityLogService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * History of one record, newest first (paginated, default 25, max 100).
   * Query: filter[subject_type] (areas, positions, plant-areas, instrument-types, activity-categories, incident-types,
   * ppe-categories, trainings, workers, contracts, equipment, ppe-items, ppe-check-types, users), filter[subject_id].
   * Needs the subject's view permission (users: main account only); a record outside the user's areas is 404.
   */
  @Get()
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<ActivityResource>> {
    return this.service.history((req as AuthedRequest).authUser as AreaUser, query, publicPath(this.env, req));
  }
}
