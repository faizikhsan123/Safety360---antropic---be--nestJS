import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Limiter } from '../common/http/limiters';
import { Public } from '../common/http/public.decorator';
import { AccountRequests } from '../users/users.requests';
import { PasswordResetService, RESET_DONE, SENT } from './password-reset.service';

/** Root routes like Laravel's web.php (`/forgot-password`, `/reset-password`), 6 requests / minute / IP shared by both. */
@ApiTags('Auth')
@Controller()
export class PasswordResetController {
  constructor(
    private readonly reset: PasswordResetService,
    private readonly requests: AccountRequests,
  ) {}

  /** Request a reset link. Always answers 200 with the same message (does not reveal which emails exist). */
  @Public()
  @Limiter('password-reset')
  @Post('forgot-password')
  @HttpCode(200)
  @ApiOkResponse({ description: '{ message }' })
  async forgot(@Body() body: unknown): Promise<{ message: string }> {
    const { email } = await this.requests.forgotInput(body);
    this.reset.requestLink(email); // all account-dependent work happens after the response (no timing oracle)
    return { message: SENT };
  }

  /** Set a new password with the token from the email link. 422 errors.email: "This password reset link is invalid or has expired." */
  @Public()
  @Limiter('password-reset')
  @Post('reset-password')
  @HttpCode(200)
  @ApiOkResponse({ description: '{ message }' })
  async store(@Body() body: unknown, @Req() req: Request): Promise<{ message: string }> {
    await this.reset.reset(await this.requests.resetInput(body), req);
    return { message: RESET_DONE };
  }
}
