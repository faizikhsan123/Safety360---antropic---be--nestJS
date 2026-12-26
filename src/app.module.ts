import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TerminusModule } from '@nestjs/terminus';
import { ThrottlerModule } from '@nestjs/throttler';
import { AreasModule } from './areas/areas.module';
import { AuthFacadeModule } from './auth/auth.module';
import { EnsureUserIsActiveGuard } from './auth/ensure-user-active.guard';
import { PermissionsGuard } from './auth/permissions.guard';
import { SessionGuard } from './auth/session.guard';
import type { AppEnv } from './config/env';
import { APP_ENV } from './config/tokens';
import { AppThrottlerGuard, buildThrottlers } from './common/http/limiters';
import { MailModule } from './mail/mail.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { LOGIN_LIMITS } from './auth/facade/login-throttle';
import { CsrfGuard } from './common/http/csrf.guard';
import { NormalizeInputInterceptor } from './common/http/normalize-input.interceptor';
import { ConfigModule } from './config/config.module';
import { DatabaseHealthIndicator, HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';
import { MasterModule } from './master/master.module';
import { MetaModule } from './meta/meta.module';
import { AttachmentsModule } from './attachments/attachments.module';
import { StorageModule } from './storage/storage.module';
import { CacheModule } from './common/cache/cache.module';
import { IdempotencyModule } from './common/idempotency/idempotency-sweeper';
import { TechActivitiesModule } from './tech-activities/tech-activities.module';
import { PpeModule } from './ppe/ppe.module';
import { SharedEquipmentModule } from './shared-equipment/shared-equipment.module';
import { ToolsModule } from './tools/tools.module';
import { TrainingModule } from './training/training.module';
import { InspectionsModule } from './inspections/inspections.module';
import { IncidentsModule } from './incidents/incidents.module';
import { SocialHrModule } from './social-hr/social-hr.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { TbmModule } from './tbm/tbm.module';
import { TechDocsModule } from './tech-docs/tech-docs.module';
import { ExportsModule } from './exports/exports.module';
import { RequestContextInterceptor } from './common/context/request-context.interceptor';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    // In-memory counters (single API process, no Redis in v1). Laravel's named limiters, see common/http/limiters.ts.
    ThrottlerModule.forRootAsync({
      inject: [APP_ENV],
      useFactory: (env: AppEnv) =>
        buildThrottlers({
          apiPerMinute: env.apiPerMinute,
          loginPerIpPerMinute: LOGIN_LIMITS.perIpPerMinute,
          accountUpdatesPerMinute: env.accountUpdatesPerMinute,
          passwordResetPerMinute: env.passwordResetPerMinute,
          createPerMinute: env.createPerMinute,
          uploadPerMinute: env.uploadPerMinute,
          heavyPerMinute: env.heavyPerMinute,
          exportPerMinute: env.exports.perMinute,
        }),
    }),
    TerminusModule,
    MailModule,
    AreasModule,
    AuthFacadeModule,
    StorageModule,
    AttachmentsModule,
    MasterModule,
    MetaModule,
    CacheModule,
    IdempotencyModule,
    TechActivitiesModule,
    TrainingModule,
    PpeModule,
    ToolsModule,
    SharedEquipmentModule,
    InspectionsModule,
    IncidentsModule,
    TbmModule,
    SocialHrModule,
    DashboardModule,
    TechDocsModule,
    ExportsModule,
  ],
  controllers: [HealthController],
  providers: [
    DatabaseHealthIndicator,
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Guard order, like Laravel's middleware: CSRF (419) -> session (401) -> active user (401) -> throttles (429) -> can: (403).
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: EnsureUserIsActiveGuard },
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: NormalizeInputInterceptor },
  ],
})
export class AppModule {}
