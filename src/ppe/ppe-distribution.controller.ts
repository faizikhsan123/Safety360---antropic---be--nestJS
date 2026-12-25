import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import type { Paginated } from '../common/pagination/paginator';
import { validate } from '../common/validation/rules';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { asInput } from '../master/master.rules';
import { PpeCardService, type Json } from './ppe-card.service';
import { PpeIssuesService } from './ppe-issues.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** PPE distribution: the worker list, a worker's PPE card and the not-applicable marks (area scoped; an archived worker's card is read-only). */
@ApiTags('ppe-distribution')
@Controller()
export class PpeDistributionController {
  constructor(
    private readonly cards: PpeCardService,
    private readonly issues: PpeIssuesService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Workers with their totals. Query: filter[area_id], filter[worker_id], filter[status]=Active|Resigned|Inactive|all (default Active), filter[search], page, per_page (default 25, max 100). */
  @Get('ppe-distribution')
  @RequirePermission('ppe.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.cards.distribution(userOf(req), query, publicPath(this.env, req));
  }

  /** A worker's complete PPE card (archived workers included). */
  @Get('workers/:id/ppe-card')
  @RequirePermission('ppe.view')
  async card(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.cards.card(userOf(req), id) };
  }

  /** Mark a PPE item as not applicable to the worker. Body: `{reason}`. */
  @Put('workers/:id/ppe-not-applicable/:itemId')
  @RequirePermission('ppe.update')
  async mark(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Param('itemId', NumericIdPipe) itemId: number,
    @Body() body: unknown,
  ): Promise<{ data: Json | null }> {
    const input = asInput(body);
    await validate(input, { reason: ['required', 'string', 'max:2000'] });
    return { data: await this.issues.applicability(userOf(req), id, itemId, input.reason as string) };
  }

  /** Remove the not-applicable mark. */
  @Delete('workers/:id/ppe-not-applicable/:itemId')
  @HttpCode(204)
  @RequirePermission('ppe.update')
  async unmark(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Param('itemId', NumericIdPipe) itemId: number): Promise<void> {
    await this.issues.applicability(userOf(req), id, itemId, null);
  }
}
