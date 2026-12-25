import { Module } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { MasterModule } from '../master/master.module';
import { createCategoryController } from './category-master.controller';
import { ToolCardService } from './tool-card.service';
import { ToolCategoriesService } from './tool-categories.service';
import { ToolInspectionService } from './tool-inspection.service';
import { ToolInspectionsController } from './tool-inspections.controller';
import { ToolIssuesService } from './tool-issues.service';
import { ToolReceiptsService } from './tool-receipts.service';
import { ToolStockService } from './tool-stock.service';
import { ToolTemplatesService } from './tool-templates.service';
import {
  ToolIssuesController,
  ToolReceiptsController,
  ToolStockController,
  ToolTemplatesController,
  ToolsController,
} from './tools.controllers';

/**
 * M7 (part 1): tools (Laravel Revision 02, K139 / K140): categories, catalog, stock (receipts In, issues Out, ledger, distribution,
 * worker tool card), templates and the monthly per-worker inspection. Laravel registers no attachable parent for any of them.
 */
@Module({
  imports: [AuthFacadeModule, AreasModule, MasterModule],
  controllers: [
    createCategoryController('tool-categories', 'tools', ToolCategoriesService),
    ToolsController,
    ToolStockController,
    ToolReceiptsController,
    ToolIssuesController, // `tool-issues/context` is declared before `:id` inside the controller
    ToolTemplatesController,
    ToolInspectionsController, // `board` / `start` before `:id`
  ],
  providers: [
    ToolStockService,
    ToolCardService,
    ToolCategoriesService,
    ToolReceiptsService,
    ToolIssuesService,
    ToolTemplatesService,
    ToolInspectionService,
  ],
  exports: [ToolStockService, ToolInspectionService],
})
export class ToolsModule {}
