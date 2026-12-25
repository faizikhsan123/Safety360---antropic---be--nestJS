import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AreasModule } from '../areas/areas.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PpeCheckTypeCriteriaController, WorkersAvailableController, createMasterController } from './master.controllers';
import { MASTER_SLUGS } from './master.defs';
import { MasterService } from './master.service';
import { PpeCriteriaService } from './ppe-criteria.service';

@Module({
  imports: [PrismaModule, AreasModule, AttachmentsModule],
  // The specific routes first: `workers/available` must win over `workers/:id`. One controller class per slug.
  controllers: [WorkersAvailableController, PpeCheckTypeCriteriaController, ...MASTER_SLUGS.map((slug) => createMasterController(slug))],
  providers: [MasterService, PpeCriteriaService],
  exports: [MasterService],
})
export class MasterModule {}
