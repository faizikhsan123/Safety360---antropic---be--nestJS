import { Module } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { IncidentsModule } from '../incidents/incidents.module';
import { InspectionsModule } from '../inspections/inspections.module';
import { PpeModule } from '../ppe/ppe.module';
import { SharedEquipmentModule } from '../shared-equipment/shared-equipment.module';
import { TbmModule } from '../tbm/tbm.module';
import { TechActivitiesModule } from '../tech-activities/tech-activities.module';
import { ToolsModule } from '../tools/tools.module';
import { TrainingModule } from '../training/training.module';
import { DashboardChartsService } from './dashboard-charts.service';
import { DashboardController } from './dashboard.controller';
import { DashboardRequest } from './dashboard.request';
import { DashboardService } from './dashboard.service';

/** M9: dashboard summary + technical / safety charts (Laravel Phase 18). Composes the module services; owns no tables. */
@Module({
  imports: [
    AuthFacadeModule,
    AreasModule,
    TechActivitiesModule,
    PpeModule,
    TrainingModule,
    ToolsModule,
    SharedEquipmentModule,
    InspectionsModule,
    IncidentsModule,
    TbmModule,
  ],
  controllers: [DashboardController],
  providers: [DashboardRequest, DashboardService, DashboardChartsService],
})
export class DashboardModule {}
