import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { Idempotent } from '../common/idempotency/idempotent.interceptor';
import { PpeReceiptsService, type Json } from './ppe-receipts.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** PPE receipts (stock In). Area scoped; every write is serialised with the other stock writes. */
@ApiTags('ppe-receipts')
@Controller('ppe-receipts')
export class PpeReceiptsController {
  constructor(private readonly receipts: PpeReceiptsService) {}

  /** Record an In. Body: `{date, area_id, ppe_item_id, size, qty, received_by_worker_id | received_by}`. Optional `Idempotency-Key`. Like Laravel, no `create` throttle. */
  @Post()
  @HttpCode(201)
  @Idempotent()
  @RequirePermission('ppe.create')
  create(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    return this.receipts.create(userOf(req), body);
  }

  /** One receipt (deleted too). */
  @Get(':id')
  @RequirePermission('ppe.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.receipts.show(userOf(req), id) };
  }

  @Put(':id')
  @RequirePermission('ppe.update')
  update(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Body() body: unknown,
  ): Promise<{ data: Json; meta: { balance: number } }> {
    return this.receipts.update(userOf(req), id, body);
  }

  /** Soft delete (no reason needed). */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('ppe.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.receipts.destroy(userOf(req), id);
  }

  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('ppe.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.receipts.restore(userOf(req), id) };
  }

  /** Permanently delete an already soft-deleted receipt. Body: `{reason}`. 409 when not deleted yet. */
  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('ppe.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.receipts.forceDestroy(userOf(req), id, body);
  }
}
