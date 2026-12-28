import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import { Idempotent } from '../common/idempotency/idempotent.interceptor';
import { paginate, type Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { MasterService } from '../master/master.service';
import { PrismaService } from '../prisma/prisma.service';
import { ToolCardService } from './tool-card.service';
import { ToolIssuesService } from './tool-issues.service';
import { ToolReceiptsService } from './tool-receipts.service';
import { toolQuery } from './tool-stock.request';
import { ToolStockService, type ToolStockSummary } from './tool-stock.service';
import { ToolTemplatesService } from './tool-templates.service';
import { buildToolDefs } from './tools.defs';
import type { Json } from './tools.support';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** The tool catalog (global). Rides on the generic master list / write engine with its own definition (module `tools`). */
@ApiTags('tools')
@Controller('tools')
export class ToolsController {
  private readonly def;

  constructor(
    private readonly master: MasterService,
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {
    this.def = buildToolDefs(prisma).tools;
  }

  /** Query: filter[search] (name, code), filter[tool_category_id], filter[status], filter[trashed]=only|with, sort, page, per_page. */
  @Get()
  @RequirePermission('tools.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.master.list(this.def, userOf(req), query, publicPath(this.env, req));
  }

  @Post()
  @OwnerOnly()
  @HttpCode(201)
  @Limiter('create')
  @RequirePermission('tools.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.master.create(this.def, userOf(req), body) };
  }

  @Get(':id')
  @RequirePermission('tools.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.master.show(this.def, userOf(req), id) };
  }

  @Put(':id')
  @OwnerOnly()
  @RequirePermission('tools.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.master.update(this.def, userOf(req), id, body) };
  }

  @Delete(':id')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('tools.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.master.destroy(this.def, userOf(req), id);
  }

  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('tools.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.master.restore(this.def, userOf(req), id) };
  }

  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('tools.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.master.forceDestroy(this.def, userOf(req), id, body);
  }
}

/** Tool stock cards, the stock ledger, the distribution list and a worker's tool card (area scoped; balances are computed, never stored). */
@ApiTags('tool-stock')
@Controller()
export class ToolStockController {
  constructor(
    private readonly stock: ToolStockService,
    private readonly cards: ToolCardService,
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** One row per tool with received, issued, balance, minimum and status; extra top-level `summary`. */
  @Get('tool-stock')
  @RequirePermission('tools.view')
  async index(
    @Req() req: Request,
    @Query() raw: Record<string, unknown>,
  ): Promise<Paginated<Record<string, unknown>> & { summary: ToolStockSummary }> {
    const user = userOf(req);
    const { filters, page, perPage = 25, query } = await toolQuery(raw);
    const [items, total, summary] = await Promise.all([
      this.stock.rows(this.prisma.db, user, filters, { limit: perPage, offset: (page - 1) * perPage }),
      this.stock.count(this.prisma.db, user, filters),
      this.stock.summary(this.prisma.db, user, filters),
    ]);
    return { ...paginate({ items, total, page, perPage, path: publicPath(this.env, req), query }), summary };
  }

  /** Ledger of every In (receipt) and Out (issue). */
  @Get('tool-ledger')
  @RequirePermission('tools.view')
  async ledger(@Req() req: Request, @Query() raw: Record<string, unknown>): Promise<Paginated<Record<string, unknown>>> {
    const user = userOf(req);
    const { filters, page, perPage = 25, query } = await toolQuery(raw);
    const [items, total] = await Promise.all([
      this.stock.ledgerRows(this.prisma.db, user, filters, { limit: perPage, offset: (page - 1) * perPage }),
      this.stock.ledgerCount(this.prisma.db, user, filters),
    ]);
    return paginate({ items, total, page, perPage, path: publicPath(this.env, req), query });
  }

  /** Workers with their tool totals (filter[status] default Active). */
  @Get('tool-distribution')
  @RequirePermission('tools.view')
  distribution(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.cards.distribution(userOf(req), query, publicPath(this.env, req));
  }

  /** A worker's complete tool card (archived workers included). */
  @Get('workers/:id/tool-card')
  @RequirePermission('tools.view')
  async card(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.cards.card(userOf(req), id) };
  }
}

/** Tool receipts (stock In). Area scoped; every write is serialised with the other stock writes. */
@ApiTags('tool-receipts')
@Controller('tool-receipts')
export class ToolReceiptsController {
  constructor(
    private readonly receipts: ToolReceiptsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Query: filter[search] (received_by), filter[area_id], filter[tool_id], filter[trashed], sort=date|qty (default -date). */
  @Get()
  @RequirePermission('tools.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.receipts.list(userOf(req), query, publicPath(this.env, req));
  }

  /** Record an In. Optional `Idempotency-Key`. Like Laravel, no `create` throttle. */
  @Post()
  @HttpCode(201)
  @Idempotent()
  @RequirePermission('tools.create')
  create(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    return this.receipts.create(userOf(req), body);
  }

  @Get(':id')
  @RequirePermission('tools.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.receipts.show(userOf(req), id) };
  }

  @Put(':id')
  @RequirePermission('tools.update')
  update(
    @Req() req: Request,
    @Param('id', NumericIdPipe) id: number,
    @Body() body: unknown,
  ): Promise<{ data: Json; meta: { balance: number } }> {
    return this.receipts.update(userOf(req), id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('tools.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.receipts.destroy(userOf(req), id);
  }

  @Post(':id/restore')
  @OwnerOnly()
  @HttpCode(200)
  @RequirePermission('tools.delete')
  async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.receipts.restore(userOf(req), id) };
  }

  @Delete(':id/force')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('tools.delete')
  async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
    await this.receipts.forceDestroy(userOf(req), id, body);
  }
}

/** Tool Out (distribution). Final: only `reason` and `note` can change, it can never be deleted. */
@ApiTags('tool-issues')
@Controller('tool-issues')
export class ToolIssuesController {
  constructor(private readonly issues: ToolIssuesService) {}

  /** Helper of the Out form. Query: filter[worker_id], filter[tool_id] (both required). */
  @Get('context')
  @RequirePermission('tools.view')
  async context(@Req() req: Request, @Query() raw: Record<string, unknown>): Promise<{ data: Json }> {
    const { filters } = await toolQuery(raw);
    return { data: await this.issues.context(userOf(req), filters) };
  }

  /** Record an Out. Optional `Idempotency-Key`; 409 `possible_duplicate` for an identical Out in the last 30 s. */
  @Post()
  @HttpCode(201)
  @Limiter('create')
  @Idempotent()
  @RequirePermission('tools.create')
  create(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json; meta: { balance: number } }> {
    return this.issues.create(userOf(req), body);
  }

  @Get(':id')
  @RequirePermission('tools.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.issues.find(userOf(req), id) };
  }

  @Put(':id')
  @RequirePermission('tools.update')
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
  @RequirePermission('tools.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.issues.destroy(userOf(req), id);
  }
}

/** Tool templates: global standard tool lists an inspection copies. `items` replaces the whole list when sent. */
@ApiTags('tool-templates')
@Controller('tool-templates')
export class ToolTemplatesController {
  constructor(
    private readonly templates: ToolTemplatesService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  @Get()
  @RequirePermission('tools.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.templates.list(query, publicPath(this.env, req));
  }

  @Post()
  @OwnerOnly()
  @HttpCode(201)
  @Limiter('create')
  @RequirePermission('tools.create')
  async store(@Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.templates.create(body) };
  }

  @Get(':id')
  @RequirePermission('tools.view')
  async show(@Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.templates.find(id) };
  }

  @Put(':id')
  @OwnerOnly()
  @RequirePermission('tools.update')
  async update(@Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.templates.update(id, body) };
  }

  @Delete(':id')
  @OwnerOnly()
  @HttpCode(204)
  @RequirePermission('tools.delete')
  async destroy(@Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.templates.destroy(id);
  }
}
