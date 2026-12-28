import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, type Type } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { OwnerOnly, RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import type { Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { CategoryMasterService } from './category-master.service';
import type { Json } from './tools.support';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/**
 * Laravel `ToolCategoryController` / `SharedEquipmentCategoryController`: the same 7 routes over a category master. The
 * permission module (`tools` or `shared_equipment`) and the service differ; create is rate limited like Laravel's `throttle:create`.
 */
export function createCategoryController(
  path: string,
  module: 'tools' | 'shared_equipment',
  service: Type<CategoryMasterService>,
): Type<unknown> {
  @ApiTags(path)
  @Controller(path)
  class CategoryController {
    constructor(
      @Inject(service) private readonly categories: CategoryMasterService,
      @Inject(APP_ENV) private readonly env: AppEnv,
    ) {}

    /** Query: filter[search], filter[status], filter[trashed]=only|with (owner only), sort, page, per_page. */
    @Get()
    @RequirePermission(`${module}.view`)
    index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
      return this.categories.list(userOf(req), query, publicPath(this.env, req));
    }

    @Post()
    @OwnerOnly()
    @HttpCode(201)
    @Limiter('create')
    @RequirePermission(`${module}.create`)
    async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
      return { data: await this.categories.create(userOf(req), body) };
    }

    @Get(':id')
    @RequirePermission(`${module}.view`)
    async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
      return { data: await this.categories.find(userOf(req), id) };
    }

    @Put(':id')
    @OwnerOnly()
    @RequirePermission(`${module}.update`)
    async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
      return { data: await this.categories.update(userOf(req), id, body) };
    }

    /** Soft delete; 422 while the category still has units. */
    @Delete(':id')
    @OwnerOnly()
    @HttpCode(204)
    @RequirePermission(`${module}.delete`)
    async destroy(@Param('id', NumericIdPipe) id: number): Promise<void> {
      await this.categories.destroy(id);
    }

    @Post(':id/restore')
    @OwnerOnly()
    @HttpCode(200)
    @RequirePermission(`${module}.delete`)
    async restore(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
      return { data: await this.categories.restore(userOf(req), id) };
    }

    /** Permanent delete of an already deleted category. Body `{reason}` (min 5). */
    @Delete(':id/force')
    @OwnerOnly()
    @HttpCode(204)
    @RequirePermission(`${module}.delete`)
    async forceDestroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<void> {
      await this.categories.forceDestroy(userOf(req), id, body);
    }
  }
  Object.defineProperty(CategoryController, 'name', {
    value: `${path.replace(/(^|-)(\w)/g, (_m, _d, c: string) => c.toUpperCase())}Controller`,
  });
  return CategoryController;
}
