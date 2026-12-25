import { Module } from '@nestjs/common';
import { AuthModule as BetterAuthModule } from '@thallesp/nestjs-better-auth';
import { APP_ENV } from '../config/tokens';
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { createAuth } from './auth';
import { AuthFacadeController } from './facade/auth-facade.controller';
import { RateLimiterService } from './facade/rate-limiter.service';
import { AccountRequests } from '../users/users.requests';
import { UserPresenter } from '../users/user.resource';
import { UsersController } from '../users/users.controller';
import { UsersService } from '../users/users.service';
import { MeController } from './me.controller';
import { PasswordResetController } from './password-reset.controller';
import { PasswordResetService } from './password-reset.service';
import { PermissionsService } from './permissions.service';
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
  controllers: [AuthFacadeController, MeController, PasswordResetController, UsersController],
  providers: [MeService, RateLimiterService, PermissionsService, UserPresenter, UsersService, AccountRequests, PasswordResetService],
  exports: [MeService, PermissionsService, UsersService],
})
export class AuthFacadeModule {}
