import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ConfigModule } from '../config/config.module';
import { ClockService } from '../common/clock/clock.service';

@Global()
@Module({ imports: [ConfigModule], providers: [PrismaService, ClockService], exports: [PrismaService, ClockService] })
export class PrismaModule {}
