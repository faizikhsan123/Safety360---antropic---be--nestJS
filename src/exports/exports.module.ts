import { Module } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { ExportLabelsService } from './export-labels.service';
import { ExportLockService } from './export-lock.service';
import { ExportsController } from './exports.controller';
import { ExportsService } from './exports.service';
import { PdfRendererService } from './pdf-renderer.service';

/**
 * M10b: Excel / PDF export of every list and report page. The builders read the page services through `ModuleRef` (strict: false),
 * so this module does not import the feature modules and cannot create an import cycle with them.
 */
@Module({
  imports: [AuthFacadeModule, AreasModule],
  controllers: [ExportsController],
  providers: [ExportsService, PdfRendererService, ExportLockService, ExportLabelsService],
})
export class ExportsModule {}
