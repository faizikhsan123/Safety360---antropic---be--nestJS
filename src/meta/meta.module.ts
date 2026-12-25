import { Module } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { ActivityLogController } from '../activity-log/activity-log.controller';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { NumberService } from '../common/numbering/number.service';
import { SettingsController } from '../settings/settings.controller';
import { SettingsService } from '../settings/settings.service';
import { MetaController } from './meta.controller';

/** Meta lists, settings and the change history (small, no shared state). */
@Module({
  imports: [AreasModule, AuthFacadeModule],
  controllers: [MetaController, SettingsController, ActivityLogController],
  providers: [SettingsService, ActivityLogService, NumberService],
  exports: [SettingsService, NumberService],
})
export class MetaModule {}
