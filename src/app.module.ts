import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { TerminusModule } from '@nestjs/terminus';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthFacadeModule } from './auth/auth.module';
import { SessionGuard } from './auth/session.guard';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { CsrfGuard } from './common/http/csrf.guard';
import { NormalizeInputInterceptor } from './common/http/normalize-input.interceptor';
import { ConfigModule } from './config/config.module';
import { DatabaseHealthIndicator, HealthController } from './health/health.controller';
import { PrismaModule } from './prisma/prisma.module';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    // In-memory counters (single API process, no Redis in v1). Named per-route limits override the default.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    TerminusModule,
    AuthFacadeModule,
  ],
  controllers: [HealthController],
  providers: [
    DatabaseHealthIndicator,
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Guard order: throttle -> CSRF (419) -> session (401).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_INTERCEPTOR, useClass: NormalizeInputInterceptor },
  ],
})
export class AppModule {}
