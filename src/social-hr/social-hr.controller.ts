import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { Idempotent } from '../common/idempotency/idempotent.interceptor';
import { SocialHrService, type Json } from './social-hr.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Social & HR (manpower plan, local hiring) and SAP data per person. Permission module `social`. */
@ApiTags('social-hr')
@Controller()
export class SocialHrController {
  constructor(private readonly service: SocialHrService) {}

  /** Contracts of the user's areas; with `contract_id` also the workers of that contract's area (Active, or employed in `period`). */
  @Get('social-hr/options')
  @Limiter('heavy-read')
  @RequirePermission('social.view')
  async options(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    return { data: await this.service.options(userOf(req), query) };
  }

  /** The page of one contract and month: contract, manpower plan, local hiring (BR-10) and SAP. Query: contract_id, period (YYYY-MM, default this month). */
  @Get('social-hr')
  @Limiter('heavy-read')
  @RequirePermission('social.view')
  async show(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json }> {
    return { data: await this.service.report(userOf(req), query) };
  }

  /** Create or replace the manpower plan of a contract month. 422 on `period` outside the contract dates; a total mismatch only sets `warning`. */
  @Put('social-hr/manpower-plan')
  @Limiter('create')
  @RequirePermission('social.update')
  async savePlan(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.service.savePlan(userOf(req), body) };
  }

  @Delete('social-hr/manpower-plan/:id')
  @HttpCode(204)
  @RequirePermission('social.delete')
  async destroyPlan(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.service.deletePlan(userOf(req), id);
  }

  /** Add a person to the SAP sheet. 422 on `worker_id` for a worker of another area or a duplicate. */
  @Post('sap-entries')
  @HttpCode(201)
  @Limiter('create')
  @Idempotent()
  @RequirePermission('social.create')
  async storeSap(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.service.saveSap(userOf(req), body, null) };
  }

  @Put('sap-entries/:id')
  @Limiter('create')
  @RequirePermission('social.update')
  async updateSap(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.service.saveSap(userOf(req), body, id) };
  }

  @Delete('sap-entries/:id')
  @HttpCode(204)
  @RequirePermission('social.delete')
  async destroySap(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.service.deleteSap(userOf(req), id);
  }
}
