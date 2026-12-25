import { Module, OnModuleInit } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AttachableRegistry } from '../attachments/attachable.registry';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { MetaModule } from '../meta/meta.module';
import { IncidentsController } from './incidents.controller';
import { INCIDENT_MORPH } from './incidents.constants';
import { IncidentsService } from './incidents.service';
import { SafetyStatisticsController } from './safety-statistics.controller';
import { SafetyStatisticsService } from './safety-statistics.service';

/**
 * M8: incident reports and Monthly Statistics (Laravel Phase 10 / 11). Registers the `incidents` attachable. `SafetyStatisticsService`
 * is exported for the dashboard (M9) and the exports (M10).
 */
@Module({
  imports: [AuthFacadeModule, AreasModule, AttachmentsModule, MetaModule],
  // `incidents/options` and `incidents/summary` are declared before `incidents/:id` inside the controller
  controllers: [IncidentsController, SafetyStatisticsController],
  providers: [IncidentsService, SafetyStatisticsService],
  exports: [IncidentsService, SafetyStatisticsService],
})
export class IncidentsModule implements OnModuleInit {
  constructor(private readonly registry: AttachableRegistry) {}

  onModuleInit(): void {
    if (this.registry.find('incidents')) return; // a second app instance in one process (tests)
    this.registry.register({
      alias: 'incidents',
      morphClass: INCIDENT_MORPH,
      table: 'incidents',
      module: 'incident',
      folder: 'incidents',
      areaScoped: true,
    });
  }
}
