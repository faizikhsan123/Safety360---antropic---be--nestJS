import { Body, Controller, Inject, Delete, Get, HttpCode, Param, Post, Put, Query, Req, Res, UseInterceptors } from '@nestjs/common';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { pipeline } from 'node:stream';
import type { AreaUser } from '../areas/area-access.service';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { contentDisposition } from '../common/http/content-disposition';
import { Limiter } from '../common/http/limiters';
import { publicPath } from '../common/http/public-url';
import type { Paginated } from '../common/pagination/paginator';
import { PDF_MIME } from './tech-docs.constants';
import { TechDocUploadInterceptor, type TechDocUploadRequest } from './tech-docs-upload.interceptor';
import { TechDocsService, type Json } from './tech-docs.service';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;
const obj = (body: unknown): Record<string, unknown> =>
  body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

/** Laravel TrimStrings + ConvertEmptyStringsToNull for the multipart text fields (the global interceptor runs before Multer parses them). */
const clean = (body: unknown): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj(body)).map(([k, v]) => [k, typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v]));

/**
 * Tech Docs: a Drive-like PDF library, two roots (Gas = area GAS, ER = area IC). Reads need `techdoc.view`, writes `techdoc.manage`;
 * an item of another area is 404. Static routes (`roots`, `browse`, `search`) come before the `:id` routes.
 */
@ApiTags('tech-docs')
@Controller('tech-docs')
export class TechDocsController {
  constructor(
    private readonly service: TechDocsService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** The root folders the user may open: Gas (area GAS) and ER (area IC, I&C). */
  @Get('roots')
  @RequirePermission('techdoc.view')
  roots(@Req() req: Request): Promise<{ data: Json[] }> {
    return this.service.roots(userOf(req));
  }

  /** Contents of a root or one folder. Query: folder_id or area_id, page, per_page (default 50, max 100) for the files. `meta.files` paginates `data.files`. */
  @Get('browse')
  @RequirePermission('techdoc.view')
  browse(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Json> {
    return this.service.browse(userOf(req), query);
  }

  /** Search folders and files by name (case-insensitive "contains"). Query: q (required), area_id, page, per_page (default 20, max 100). */
  @Get('search')
  @Limiter('heavy-read')
  @RequirePermission('techdoc.view')
  search(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<Paginated<Json>> {
    return this.service.search(userOf(req), query, publicPath(this.env, req));
  }

  /** Streams the PDF as a download. Session cookie; permission and area are re-checked on every request. */
  @Get('files/:id/download')
  @Limiter('file')
  @RequirePermission('techdoc.view')
  download(@Req() req: Request, @Res() res: Response, @Param('id') id: string): Promise<void> {
    return this.stream(req, res, id, 'attachment');
  }

  /** Streams the PDF for an inline preview. */
  @Get('files/:id/preview')
  @Limiter('file')
  @RequirePermission('techdoc.view')
  preview(@Req() req: Request, @Res() res: Response, @Param('id') id: string): Promise<void> {
    return this.stream(req, res, id, 'inline');
  }

  private async stream(req: Request, res: Response, id: string, disposition: 'attachment' | 'inline'): Promise<void> {
    const file = await this.service.openFile(userOf(req), id);
    res.status(200);
    // The Content-Type is a constant, never read from the row; the name was cleaned on the way in and is escaped again here.
    res.setHeader('Content-Type', PDF_MIME);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Content-Disposition', contentDisposition(disposition, file.name));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.removeHeader('Content-Security-Policy'); // the browser's PDF viewer does not run under default-src 'none'
    pipeline(file.stream, res, () => undefined);
  }

  /** Metadata of one file. */
  @Get('files/:id')
  @RequirePermission('techdoc.view')
  showFile(@Req() req: Request, @Param('id') id: string): Promise<{ data: Json }> {
    return this.service.showFile(userOf(req), id);
  }

  /** Create a subfolder under a folder (parent_id) or directly under a root (area_id). 422 on a duplicate name or depth above 5. */
  @Post('folders')
  @HttpCode(201)
  @RequirePermission('techdoc.manage')
  createFolder(@Req() req: Request, @Body() body: unknown): Promise<{ data: Json }> {
    return this.service.createFolder(userOf(req), obj(body));
  }

  @Put('folders/:id')
  @RequirePermission('techdoc.manage')
  renameFolder(@Req() req: Request, @Param('id') id: string, @Body() body: unknown): Promise<{ data: Json }> {
    return this.service.renameFolder(userOf(req), id, obj(body));
  }

  /** Move a folder to another folder of the SAME root (target_folder_id) or to the top of its root (null). */
  @Post('folders/:id/move')
  @HttpCode(200)
  @RequirePermission('techdoc.manage')
  moveFolder(@Req() req: Request, @Param('id') id: string, @Body() body: unknown): Promise<{ data: Json }> {
    return this.service.moveFolder(userOf(req), id, obj(body));
  }

  /** Soft delete a folder and everything in it. */
  @Delete('folders/:id')
  @RequirePermission('techdoc.manage')
  deleteFolder(@Req() req: Request, @Param('id') id: string): Promise<{ data: { folders: number; files: number } }> {
    return this.service.deleteFolder(userOf(req), id);
  }

  /** Upload one PDF (multipart `file`, at most 10 MB) into a folder (folder_id) or a root (area_id). Limited to 10 per minute per user. */
  @Post('files')
  @HttpCode(201)
  @Limiter('uploads')
  @RequirePermission('techdoc.manage')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(TechDocUploadInterceptor)
  upload(@Req() req: TechDocUploadRequest, @Body() body: unknown): Promise<{ data: Json }> {
    return this.service.upload(userOf(req), clean(body), req.file);
  }

  @Put('files/:id')
  @RequirePermission('techdoc.manage')
  renameFile(@Req() req: Request, @Param('id') id: string, @Body() body: unknown): Promise<{ data: Json }> {
    return this.service.renameFile(userOf(req), id, obj(body));
  }

  @Post('files/:id/move')
  @HttpCode(200)
  @RequirePermission('techdoc.manage')
  moveFile(@Req() req: Request, @Param('id') id: string, @Body() body: unknown): Promise<{ data: Json }> {
    return this.service.moveFile(userOf(req), id, obj(body));
  }

  /** Soft delete a file (the bytes stay on disk). */
  @Delete('files/:id')
  @HttpCode(204)
  @RequirePermission('techdoc.manage')
  async deleteFile(@Req() req: Request, @Param('id') id: string): Promise<void> {
    await this.service.deleteFile(userOf(req), id);
  }
}
