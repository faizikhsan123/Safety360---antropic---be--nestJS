import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { MetaModule } from '../meta/meta.module';
import { TechActivitiesController } from './tech-activities.controller';
import { TechActivitiesService } from './tech-activities.service';
import { TechActivityRequests } from './tech-activity.request';
import { TechAnalyticsService } from './tech-analytics.service';
import { TechReportsController } from './tech-reports.controller';
import { TechReportsService } from './tech-reports.service';

/** M4: technical activity log + analytics (Laravel Phase 06 / 18). `TechAnalyticsService` is exported for the dashboard (M9). */
@Module({
  imports: [AuthFacadeModule, AttachmentsModule, MetaModule],
  // the specific routes first: `tech-activities/stats` must win over `tech-activities/:id`
  controllers: [TechActivitiesController, TechReportsController],
  providers: [TechActivitiesService, TechActivityRequests, TechAnalyticsService, TechReportsService],
  exports: [TechAnalyticsService],
})
export class TechActivitiesModule {}
