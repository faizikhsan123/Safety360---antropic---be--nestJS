import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { Idempotent } from '../common/idempotency/idempotent.interceptor';
import { inventoryQuery } from './ppe-inventory.request';
import { PpeIssuesService, type Json } from './ppe-issues.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * PPE Out (distribution). Final: only `reason` and `note` can be changed afterwards, it can never be deleted. Creating one is
 * serialised with every other stock write; an Out above the balance needs an `excess_reason`.
 */
@ApiTags('ppe-issues')
@Controller('ppe-issues')
export class PpeIssuesController {
  constructor(private readonly issues: PpeIssuesService) {}

  /** Helper of the Out form. Query: filter[worker_id], filter[ppe_item_id] (required), filter[size]. Returns balance, can_issue, last Out, not-applicable reason. */
  @Get('context')
  @RequirePermission('ppe.view')
  async context(@Req() req: Request, @Query() raw: Record<string, unknown>): Promise<{ data: Json }> {
    const { filters } = await inventoryQuery(raw);
    return { data: await this.issues.context(userOf(req), filters) };
  }

  /** Record an Out. Body: `{date, area_id, worker_id, ppe_item_id, size, qty, reason, note, excess_reason, confirm_duplicate}`. Optional `Idempotency-Key`. 409 `possible_duplicate` for an identical Out in the last 30 s. */
  @Post()
  @HttpCode(201)
  @Limiter('create')
  @Idempotent()
  @RequirePermission('ppe.create')
  create(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    return this.issues.create(userOf(req), body);
  }

  @Get(':id')
  @RequirePermission('ppe.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.issues.find(userOf(req), id) };
  }

  /** Only `reason` and `note` can change (any other field is a 422 on `qty`). */
  @Put(':id')
  @RequirePermission('ppe.update')
  async update(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
  ): Promise<{ data: Json }> {
    return { data: await this.issues.updateNote(userOf(req), id, body, Object.keys(query)) };
  }

  /** Always 422: an Out is final. */
  @Delete(':id')
  @RequirePermission('ppe.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.issues.destroy(userOf(req), id);
  }
}
