import { Controller, Get, Req } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { MeService, type Me } from './me.service';
import type { AuthedRequest } from './session.guard';

@ApiTags('Auth')
@Controller('me')
export class MeController {
  constructor(private readonly me: MeService) {}

  /** The signed-in account, its areas and permission names. Route: GET /api/v1/me (same path as Laravel). */
  @Get()
  @ApiOkResponse({ description: '{ data: Me }' })
  async show(@Req() req: AuthedRequest): Promise<{ data: Me }> {
    return { data: await this.me.build(req.authUser!.id) };
  }
}
