import { Module } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { TechDocUploadInterceptor } from './tech-docs-upload.interceptor';
import { TechDocsController } from './tech-docs.controller';
import { TechDocsService } from './tech-docs.service';

/** M10a: Tech Docs, the Drive-like PDF library (Laravel TechDocController / TechDocFolderController / TechDocFileController). */
@Module({
  imports: [AuthFacadeModule, AreasModule],
  controllers: [TechDocsController],
  providers: [TechDocsService, TechDocUploadInterceptor],
})
export class TechDocsModule {}
