import { Module, OnModuleInit } from '@nestjs/common';
import { AreasModule } from '../areas/areas.module';
import { AttachableRegistry } from '../attachments/attachable.registry';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthFacadeModule } from '../auth/auth.module';
import { MetaModule } from '../meta/meta.module';
import { TBM_SESSION_MORPH } from './tbm.constants';
import { TbmController } from './tbm.controller';
import { TbmService } from './tbm.service';

/** M8: Safety Sharing / TBM (Laravel Phase 15). Registers the `tbm-sessions` attachable; `TbmService` is exported for Social & HR (SAP suggestion) and the dashboard (M9). */
@Module({
  imports: [AuthFacadeModule, AreasModule, AttachmentsModule, MetaModule],
  // `tbm-sessions/summary|options|repeat-check|recap` are declared before `tbm-sessions/:id` inside the controller
  controllers: [TbmController],
  providers: [TbmService],
  exports: [TbmService],
})
export class TbmModule implements OnModuleInit {
  constructor(private readonly registry: AttachableRegistry) {}

  onModuleInit(): void {
    if (this.registry.find('tbm-sessions')) return; // a second app instance in one process (tests)
    this.registry.register({
      alias: 'tbm-sessions',
      morphClass: TBM_SESSION_MORPH,
      table: 'tbm_sessions',
      module: 'tbm',
      folder: 'tbm-sessions',
      areaScoped: true,
    });
  }
}
