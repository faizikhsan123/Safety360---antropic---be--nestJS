import { Module } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { createCategoryController } from '../tools/category-master.controller';
import { SharedEquipmentCategoriesService } from './shared-equipment-categories.service';
import { SharedEquipmentSubmissionsService } from './shared-equipment-submissions.service';
import { SharedEquipmentController, SharedEquipmentSubmissionsController } from './shared-equipment.controllers';
import { SharedEquipmentService } from './shared-equipment.service';

/**
 * M7 (part 2): shared equipment / inspection body harness (Laravel Revision 02): categories (a global master), units per area, the
 * monthly check and the monthly submission. Laravel registers no attachable parent for it. `SharedEquipmentService` is exported
 * for the dashboard (M9).
 */
@Module({
  imports: [AuthFacadeModule, AreasModule],
  // `shared-equipment/submissions` and `shared-equipment/checks` are declared before `shared-equipment/:id`
  controllers: [
    createCategoryController('shared-equipment-categories', 'shared_equipment', SharedEquipmentCategoriesService),
    SharedEquipmentSubmissionsController,
    SharedEquipmentController,
  ],
  providers: [SharedEquipmentCategoriesService, SharedEquipmentService, SharedEquipmentSubmissionsService],
  exports: [SharedEquipmentService, SharedEquipmentSubmissionsService],
})
export class SharedEquipmentModule {}
