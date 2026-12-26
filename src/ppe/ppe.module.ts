import { Module, OnModuleInit } from '@nestjs/common';
import { AreaAccessService } from '../areas/area-access.service';
import { AreasModule } from '../areas/areas.module';
import { AttachableRegistry } from '../attachments/attachable.registry';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { PrismaService } from '../prisma/prisma.service';
import { WITH_TRASHED } from '../prisma/extensions/model-extension';
import { PpeCardService } from './ppe-card.service';
import { PpeDistributionController } from './ppe-distribution.controller';
import { PpeInspectionRequests } from './ppe-inspection.request';
import { PpeInspectionService } from './ppe-inspection.service';
import { PpeInspectionsController } from './ppe-inspections.controller';
import { PpeIssuesController } from './ppe-issues.controller';
import { PpeIssuesService } from './ppe-issues.service';
import { PpeObservationRequests } from './ppe-observation.request';
import { PpeObservationsController } from './ppe-observations.controller';
import { PpeObservationsService } from './ppe-observations.service';
import { PpeReceiptsController } from './ppe-receipts.controller';
import { PpeReceiptsService } from './ppe-receipts.service';
import { PpeStockController } from './ppe-stock.controller';
import { PpeStockService } from './ppe-stock.service';
import { PPE_INSPECTION_RESULT_MORPH, PPE_ISSUE_MORPH, PPE_OBSERVATION_MORPH, PPE_RECEIPT_MORPH } from './ppe.constants';

/**
 * M6: PPE (Laravel Phase 08-09 + 14c): suitability inspections, compliance observations, stock (receipts / issues / ledger),
 * distribution cards and not-applicable marks. Registers four attachables (ppe-observations, ppe-inspection-results, ppe-issues,
 * ppe-receipts). `PpeObservationsService` / `PpeInspectionService` are exported for the dashboard (M9).
 */
@Module({
  imports: [AuthFacadeModule, AreasModule, AttachmentsModule],
  // `ppe-issues/context`, `ppe-inspections/results` etc. are declared before their `:id` routes inside each controller
  controllers: [
    PpeInspectionsController,
    PpeObservationsController,
    PpeStockController,
    PpeDistributionController,
    PpeIssuesController,
    PpeReceiptsController,
  ],
  providers: [
    PpeStockService,
    PpeInspectionRequests,
    PpeInspectionService,
    PpeObservationRequests,
    PpeObservationsService,
    PpeIssuesService,
    PpeReceiptsService,
    PpeCardService,
  ],
  exports: [PpeObservationsService, PpeInspectionService, PpeStockService],
})
export class PpeModule implements OnModuleInit {
  constructor(
    private readonly registry: AttachableRegistry,
    private readonly areas: AreaAccessService,
    private readonly prisma: PrismaService,
    private readonly inspections: PpeInspectionService,
  ) {}

  onModuleInit(): void {
    if (this.registry.find('ppe-observations')) return; // a second app instance in one process (tests)
    this.registry.register({
      alias: 'ppe-observations',
      morphClass: PPE_OBSERVATION_MORPH,
      table: 'ppe_observations',
      module: 'ppe',
      folder: 'ppe-observations',
      areaScoped: true,
    });
    this.registry.register({
      alias: 'ppe-issues',
      morphClass: PPE_ISSUE_MORPH,
      table: 'ppe_issues',
      module: 'ppe',
      folder: 'ppe-issues',
      areaScoped: true,
      // PpeIssue::canEditAttachments: only while the worker's card is open (the worker is Active and not deleted)
      canEdit: async (row, db) => {
        // @area-scope-exempt: the worker of an issue the parent check already resolved through the user's areas
        const worker = await (db ?? this.prisma.db).workers.findFirst({
          where: { id: row.worker_id as bigint, ...WITH_TRASHED },
          select: { status: true, deleted_at: true },
        });
        return worker !== null && worker.deleted_at === null && worker.status === 'Active';
      },
    });
    this.registry.register({
      alias: 'ppe-receipts',
      morphClass: PPE_RECEIPT_MORPH,
      table: 'ppe_receipts',
      module: 'ppe',
      folder: 'ppe-receipts',
      areaScoped: true,
    });
    this.registry.register({
      alias: 'ppe-inspection-results',
      morphClass: PPE_INSPECTION_RESULT_MORPH,
      table: 'ppe_inspection_results',
      module: 'ppe',
      folder: 'ppe-inspections',
      areaScoped: false,
      // PpeInspectionResult::scopeVisibleTo: the (not deleted) inspection's area
      visibleWhere: async (user) => ({ ppe_inspections: { ...(await this.areas.visibleTo(user)), deleted_at: null } }),
      // PpeInspectionResult::attachmentAreaId: the inspection's area (the photo folder)
      areaIdOf: async (row) => {
        // @area-scope-exempt: the inspection of a cell the parent check already resolved through the user's areas
        const inspection = await this.prisma.db.ppe_inspections.findFirst({
          where: { id: row.ppe_inspection_id as bigint },
          select: { area_id: true },
        });
        return inspection?.area_id ?? null;
      },
      // PpeInspectionResult::canEditAttachments: only while the inspection is a Draft (else 422 "read-only")
      canEdit: async (row, db) => {
        // @area-scope-exempt: the inspection of a cell the parent check already resolved through the user's areas
        const inspection = await (db ?? this.prisma.db).ppe_inspections.findFirst({
          where: { id: row.ppe_inspection_id as bigint },
          select: { status: true },
        });
        return inspection?.status === 'Draft';
      },
      // AttachmentService::mutate: store / update / delete share the inspection lock with Complete / Reopen (409 once Completed)
      lockForWrite: async (tx, user, row) => {
        await this.inspections.lockDraft(tx, user, row.ppe_inspection_id as bigint);
      },
    });
  }
}
