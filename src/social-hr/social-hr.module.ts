import { Module } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { InspectionsModule } from '../inspections/inspections.module';
import { TbmModule } from '../tbm/tbm.module';
import { SocialHrController } from './social-hr.controller';
import { SocialHrService } from './social-hr.service';

/** M8: Social & HR (manpower plan, local hiring) and SAP entries (Laravel Phase 16). */
@Module({
  imports: [AuthFacadeModule, AreasModule, TbmModule, InspectionsModule],
  controllers: [SocialHrController],
  providers: [SocialHrService],
  exports: [SocialHrService],
})
export class SocialHrModule {}
