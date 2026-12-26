import { Module, OnModuleInit } from '@nestjs/common';
import { AreaAccessService } from '../areas/area-access.service';
import { AreasModule } from '../areas/areas.module';
import { AttachableRegistry } from '../attachments/attachable.registry';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { ROLE_OWNER } from '../auth/permissions';
import { MetaModule } from '../meta/meta.module';
import { PrismaService } from '../prisma/prisma.service';
import { ChecklistTemplatesController } from './checklist-templates.controller';
import { ChecklistTemplatesService } from './checklist-templates.service';
import { INSPECTION_ANSWER_MORPH } from './inspections.constants';
import { WorkInspectionsController } from './work-inspections.controller';
import { WorkInspectionsService } from './work-inspections.service';

/**
 * M8: Daily Safety Inspection + checklist templates (Laravel Phase 07). Registers the `inspection-answers` attachable (photos of an
 * answer). `WorkInspectionsService` is exported for Social & HR (SAP suggestion) and the dashboard (M9).
 */
@Module({
  imports: [AuthFacadeModule, AreasModule, AttachmentsModule, MetaModule],
  controllers: [ChecklistTemplatesController, WorkInspectionsController],
  providers: [ChecklistTemplatesService, WorkInspectionsService],
  exports: [WorkInspectionsService],
})
export class InspectionsModule implements OnModuleInit {
  constructor(
    private readonly registry: AttachableRegistry,
    private readonly areas: AreaAccessService,
    private readonly prisma: PrismaService,
    private readonly inspections: WorkInspectionsService,
  ) {}

  onModuleInit(): void {
    if (this.registry.find('inspection-answers')) return; // a second app instance in one process (tests)
    this.registry.register({
      alias: 'inspection-answers',
      morphClass: INSPECTION_ANSWER_MORPH,
      table: 'inspection_answers',
      module: 'inspection',
      folder: 'inspection-answers',
      areaScoped: false,
      imagesOnly: true,
      imagesOnlyMessage: 'Attach a JPEG, PNG or WebP photo to the inspection answer.',
      // InspectionAnswer::scopeVisibleTo: the owner also sees answers of a deleted inspection; a viewer only those of a visible one
      visibleWhere: async (user) =>
        user.role === ROLE_OWNER ? {} : { inspections: { ...(await this.areas.visibleTo(user)), deleted_at: null } },
      // InspectionAnswer::attachmentAreaId: the inspection's area (the photo folder)
      areaIdOf: async (row) => {
        // @area-scope-exempt: the inspection of an answer the parent check already resolved through the user's areas
        const inspection = await this.prisma.db.inspections.findFirst({
          where: { id: row.inspection_id as bigint },
          select: { area_id: true },
        });
        return inspection?.area_id ?? null;
      },
      // InspectionAnswer::canEditAttachments: only while the (not deleted) inspection is a Draft (else 422 "read-only")
      canEdit: async (row, db) => {
        // @area-scope-exempt: the inspection of an answer the parent check already resolved through the user's areas
        const inspection = await (db ?? this.prisma.db).inspections.findFirst({
          where: { id: row.inspection_id as bigint },
          select: { status: true },
        });
        return inspection?.status === 'Draft';
      },
      // AttachmentService::mutate: the write shares the draft lock with Save / Submit (409 once it is no longer a Draft)
      lockForWrite: async (tx, user, row) => {
        await this.inspections.lockDraft(tx, user, row.inspection_id as bigint);
      },
    });
  }
}
