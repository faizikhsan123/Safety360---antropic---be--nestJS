import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { publicPath } from '../common/http/public-url';
import type { Paginated } from '../common/pagination/paginator';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { ChecklistTemplatesService, type Json } from './checklist-templates.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Work-area inspection checklist templates (versioned per area, area scoped; permission module "inspection"). */
@ApiTags('checklist-templates')
@Controller('checklist-templates')
export class ChecklistTemplatesController {
  constructor(
    private readonly templates: ChecklistTemplatesService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** List (paginated), newest version first per area. Query: filter[area_id], filter[status]=Draft|Published|Archived, sort, page, per_page (max 100). */
  @Get()
  @RequirePermission('inspection.view')
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.templates.list(userOf(req), query, publicPath(this.env, req));
  }

  @Get(':id')
  @RequirePermission('inspection.view')
  async show(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.templates.show(userOf(req), id) };
  }

  /** New Draft (version = highest of the area + 1). Body: `{area_id, name, items: [{group_name, text, note_required_on_no}]}`. */
  @Post()
  @HttpCode(201)
  @RequirePermission('inspection.create')
  async store(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.templates.create(userOf(req), body) };
  }

  /** Draft: edited in place. Published: creates version n+1 (Published) and archives n; the answer is the NEW template. Archived: 422. */
  @Put(':id')
  @RequirePermission('inspection.update')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.templates.update(userOf(req), id, body) };
  }

  /** Draft -> Published; the area's previous Published version becomes Archived. */
  @Post(':id/publish')
  @HttpCode(200)
  @RequirePermission('inspection.update')
  async publish(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<{ data: Json }> {
    return { data: await this.templates.publish(userOf(req), id) };
  }

  /** Only a Draft can be deleted (permanently); otherwise 422. */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('inspection.delete')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.templates.destroy(userOf(req), id);
  }
}
