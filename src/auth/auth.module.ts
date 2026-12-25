import { Module } from '@nestjs/common';
import { AuthModule as BetterAuthModule } from '@thallesp/nestjs-better-auth';
import { APP_ENV } from '../config/tokens';
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { createAuth } from './auth';
import { AuthFacadeController } from './facade/auth-facade.controller';
import { RateLimiterService } from './facade/rate-limiter.service';
import { MeController } from './me.controller';
import { MeService } from './me.service';

@Module({
  imports: [
    BetterAuthModule.forRootAsync({
      inject: [PrismaService, APP_ENV],
      useFactory: (prisma: PrismaService, env: AppEnv) => ({ auth: createAuth(prisma, env) }),
      isGlobal: true,
      // Laravel-shaped facade only: Better Auth's own /api/auth/* HTTP handler is not mounted, and authorization is ours.
      disableControllers: true,
      disableGlobalAuthGuard: true,
    }),
  ],
  controllers: [AuthFacadeController, MeController],
  providers: [MeService, RateLimiterService],
  exports: [MeService],
})
export class AuthFacadeModule {}
