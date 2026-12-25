import { Module, OnModuleInit } from '@nestjs/common';
import { AreaAccessService } from '../areas/area-access.service';
import { AreasModule } from '../areas/areas.module';
import { AttachableRegistry } from '../attachments/attachable.registry';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { recordVisibility } from './training-scope';
import { TrainingRecordRequests } from './training-record.request';
import { TrainingRecordsController } from './training-records.controller';
import { TrainingRecordsService } from './training-records.service';
import { TrainingReportsController } from './training-reports.controller';
import { TrainingReportsService } from './training-reports.service';
import { TrainingRequirementsController } from './training-requirements.controller';
import { TrainingRequirementsService } from './training-requirements.service';
import { TRAINING_RECORD_MORPH } from './training.constants';

/**
 * M5: training requirements, training records and the training pages (Laravel Phase 04 / 05b / TNA revision). Registers
 * `training-records` as an attachable (certificates): permission module `training`, area through the record's worker.
 * `TrainingReportsService` is exported for the dashboard (M9).
 */
@Module({
  imports: [AuthFacadeModule, AreasModule, AttachmentsModule],
  // `training/status-matrix` etc. never clash with `training-records/:id`: different first segment
  controllers: [TrainingRequirementsController, TrainingRecordsController, TrainingReportsController],
  providers: [TrainingRequirementsService, TrainingRecordRequests, TrainingRecordsService, TrainingReportsService],
  exports: [TrainingReportsService, TrainingRequirementsService],
})
export class TrainingModule implements OnModuleInit {
  constructor(
    private readonly registry: AttachableRegistry,
    private readonly areas: AreaAccessService,
    private readonly prisma: PrismaService,
  ) {}

  onModuleInit(): void {
    if (this.registry.find('training-records')) return; // a second app instance in one process (tests)
    this.registry.register({
      alias: 'training-records',
      morphClass: TRAINING_RECORD_MORPH,
      table: 'training_records',
      module: 'training',
      folder: 'training-records',
      areaScoped: false,
      // TrainingRecord::scopeVisibleTo: the worker's area (deleted workers included)
      visibleWhere: (user) => recordVisibility(this.areas, user),
      // TrainingRecord::attachmentAreaId: the worker's area (the certificate folder), deleted workers included
      areaIdOf: async (row) => {
        // @area-scope-exempt: folder lookup of a worker the parent check already resolved through the user's areas
        const worker = await this.prisma.db.workers.findFirst({
          where: { id: row.worker_id as bigint, ...WITH_TRASHED },
          select: { area_id: true },
        });
        return worker?.area_id ?? null;
      },
      // TrainingRecord has no canEditAttachments(): a certificate may be added to any live record (a deleted one is a 404 on write)
    });
  }
}
