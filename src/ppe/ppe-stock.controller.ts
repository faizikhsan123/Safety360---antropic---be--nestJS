import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { publicPath } from '../common/http/public-url';
import { paginate, type Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { PrismaService } from '../prisma/prisma.service';
import { inventoryQuery } from './ppe-inventory.request';
import { PpeStockService, type StockSummary } from './ppe-stock.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** PPE stock cards and the stock ledger (area scoped; the balance is computed from the receipts and issues, never stored). */
@ApiTags('ppe-stock')
@Controller()
export class PpeStockController {
  constructor(
    private readonly stock: PpeStockService,
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /**
   * Stock cards: one row per PPE item and size with received, issued, balance, minimum and status. Query: filter[area_id],
   * filter[ppe_item_id], filter[ppe_category_id], filter[size], filter[status]=OK|Below minimum|Out of stock, filter[search], page,
   * per_page (default 25, max 100). Extra top-level `summary`.
   */
  @Get('ppe-stock')
  @RequirePermission('ppe.view')
  async index(
    @Req() req: Request,
    @Query() raw: Record<string, unknown>,
  ): Promise<Paginated<Record<string, unknown>> & { summary: StockSummary }> {
    const user = userOf(req);
    const { filters, page, perPage = 25, query } = await inventoryQuery(raw);
    const [items, total, summary] = await Promise.all([
      this.stock.rows(this.prisma.db, user, filters, { limit: perPage, offset: (page - 1) * perPage }),
      this.stock.count(this.prisma.db, user, filters),
      this.stock.summary(this.prisma.db, user, filters),
    ]);
    return {
      ...paginate({ items: items as unknown as Record<string, unknown>[], total, page, perPage, path: publicPath(this.env, req), query }),
      summary,
    };
  }

  /**
   * Ledger of every In (receipt) and Out (issue). Query: filter[area_id], filter[ppe_item_id], filter[worker_id], filter[type]=In|Out,
   * filter[size], filter[date_from], filter[date_to], filter[search], filter[trashed]=only (deleted receipts), page, per_page.
   */
  @Get('ppe-ledger')
  @RequirePermission('ppe.view')
  async ledger(@Req() req: Request, @Query() raw: Record<string, unknown>): Promise<Paginated<Record<string, unknown>>> {
    const user = userOf(req);
    const { filters, page, perPage = 25, query } = await inventoryQuery(raw);
    const [items, total] = await Promise.all([
      this.stock.ledgerRows(this.prisma.db, user, filters, { limit: perPage, offset: (page - 1) * perPage }),
      this.stock.ledgerCount(this.prisma.db, user, filters),
    ]);
    return paginate({ items: items as unknown as Record<string, unknown>[], total, page, perPage, path: publicPath(this.env, req), query });
  }
}
