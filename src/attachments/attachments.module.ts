import { Module } from '@nestjs/common';
import { AuthFacadeModule } from '../auth/auth.module';
import { AttachableRegistry } from './attachable.registry';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import { AttachmentUploadInterceptor } from './upload.interceptor';

/** Attachments + the registry of record types that accept them. Later milestones inject AttachableRegistry and `register()` their parent. */
@Module({
  imports: [AuthFacadeModule],
  controllers: [AttachmentsController],
  providers: [AttachableRegistry, AttachmentsService, AttachmentUploadInterceptor],
  exports: [AttachableRegistry, AttachmentsService],
})
export class AttachmentsModule {}
