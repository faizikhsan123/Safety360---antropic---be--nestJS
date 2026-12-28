import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, type Type } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { APP_ENV } from '../config/tokens';
import type { AppEnv } from '../config/env';
import { publicPath } from '../common/http/public-url';
import { ClockService } from '../common/clock/clock.service';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import type { Paginated } from '../common/pagination/paginator';
import { AREA_MASTER_SLUGS } from './master.defs';
import { MasterService } from './master.service';
import type { Json } from './master.types';
import { PpeCriteriaService } from './ppe-criteria.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Laravel registers the same 7 routes for every standalone master table (routes/api.php, `$masters`):
 *   GET / (master.view)  POST / (master.create)  GET {id} (master.view)  PUT {id} (master.update)
 *   DELETE {id} (master.delete)  POST {id}/restore (master.delete)  DELETE {id}/force (master.delete)
 * One class per slug is generated from the same template. Each handler only forwards the raw body to MasterService,
 * which validates it against the slug's own rules and copies only the slug's allow-listed columns.
 */
export function createMasterController(slug: string): Type<unknown> {
  @ApiTags(slug)
  @Controller(slug)
  class GenericMasterController {
    constructor(
      @Inject(MasterService) private readonly master: MasterService,
      @Inject(APP_ENV) private readonly env: AppEnv,
    ) {}

    /** Paginated list. Query: filter[search], filter[trashed]=with|only, the slug's filters, sort, page, per_page (default 25, max 100). */
    @Get()
    @RequirePermission('master.view')
    index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
      return this.master.list(this.master.def(slug), userOf(req), query, publicPath(this.env, req));
    }

    @Post()
    @HttpCode(201)
    @RequirePermission('master.create')
    async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
      return { data: await this.master.create(this.master.def(slug), userOf(req), body) };
    }

    /** Show one record (deleted records too). */
    @Get(':id')
    @RequirePermission('master.view')
    async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
      return { data: await this.master.show(this.master.def(slug), userOf(req), id) };
    }

    /** Deleted records cannot be edited (404); restore them first. */
    @Put(':id')
    @RequirePermission('master.update')
    async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
      return { data: await this.master.update(this.master.def(slug), userOf(req), id, body) };
    }

    /** Soft delete. */
    @Delete(':id')
    @HttpCode(204)
    @RequirePermission('master.delete')
    async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
      await this.master.destroy(this.master.def(slug), userOf(req), id);
    }

    @Post(':id/restore')
    @OwnerOnly()
    @HttpCode(200)
    @RequirePermission('master.delete')
    async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
      return { data: await this.master.restore(this.master.def(slug), userOf(req), id) };
    }

    /** Permanently delete a record that is already soft-deleted. Body: { "reason": "..." } (min 5). 409 if not soft-deleted yet. */
    @Delete(':id/force')
    @OwnerOnly()
    @HttpCode(204)
    @RequirePermission('master.delete')
    async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
      await this.master.forceDestroy(this.master.def(slug), userOf(req), id, body);
    }
  }
  // M12: shared master data (not owned by an area) can only be written by the Super Admin; the route table shows it as a gate
  if (!AREA_MASTER_SLUGS.includes(slug)) {
    for (const handler of ['store', 'update', 'destroy']) {
      const descriptor = Object.getOwnPropertyDescriptor(GenericMasterController.prototype, handler)!;
      OwnerOnly()(GenericMasterController.prototype, handler, descriptor);
    }
  }
  Object.defineProperty(GenericMasterController, 'name', {
    value: `${slug.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase())}Controller`,
  });
  return GenericMasterController;
}

/** `GET /workers/available` (must be registered before the generic `workers/:id`). */
@ApiTags('workers')
@Controller('workers/available')
export class WorkersAvailableController {
  constructor(
    private readonly master: MasterService,
    private readonly clock: ClockService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Active workers who have joined, for transaction forms. Query: area_id, page, per_page (default 25, max 100). */
  @Get()
  @RequirePermission('master.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.master.availableWorkers(userOf(req), query, publicPath(this.env, req), this.clock.today());
  }
}

/** PPE criteria per check type: GET the current list, PUT replaces it. */
@ApiTags('ppe-check-types')
@Controller('ppe-check-types/:id/criteria')
export class PpeCheckTypeCriteriaController {
  constructor(private readonly criteria: PpeCriteriaService) {}

  /** Current criteria in order (deleted check types too, for history). */
  @Get()
  @RequirePermission('master.view')
  list(@Param('id', NumericIdPipe) id: number): Promise<{ data: Json[] }> {
    return this.criteria.list(id);
  }

  /** Replace the criteria. Body: { "lines": ["...", "..."] }; lines are trimmed, empty ones dropped; the old criteria are soft-deleted. */
  @Put()
  @OwnerOnly()
  @RequirePermission('master.update')
  replace(@Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json[] }> {
    return this.criteria.replace(id, body);
  }
}
