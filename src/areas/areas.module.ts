import { Global, Module } from '@nestjs/common';
import { AreaAccessService } from './area-access.service';

@Global()
@Module({ providers: [AreaAccessService], exports: [AreaAccessService] })
export class AreasModule {}
