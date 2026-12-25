import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, Res, UseInterceptors } from '@nestjs/common';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { pipeline } from 'node:stream';
import type { AreaUser } from '../areas/area-access.service';
import { RequireGate } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { NumericIdPipe } from '../common/http/numeric-id.pipe';
import { AttachmentsService, type Json } from './attachments.service';
import { AttachmentUploadInterceptor, type UploadRequest } from './upload.interceptor';

const userOf = (req: Request): AreaUser => (req as AuthedRequest).authUser as AreaUser;

/** Laravel TrimStrings + ConvertEmptyStringsToNull for the multipart text fields (the global interceptor runs before Multer parses them). */
const clean = (body: unknown): Record<string, unknown> => {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return {};
  return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v]));
};

/** ASCII fallback + RFC 5987 name, like Symfony's makeDisposition. */
const disposition = (name: string): string => {
  const fallback = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  return `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
};

/**
 * Photos / documents of a record. Allowed record types: the AttachableRegistry. Access goes through the parent record.
 * Laravel routes under /api/v1/attachments (+ the web-group file stream), every one behind the session.
 */
@ApiTags('attachments')
@Controller('attachments')
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  /**
   * Attachments of one record, newest first (not paginated).
   * Query: filter[attachable_type]=equipment|workers|trainings, filter[attachable_id]. Needs the parent's view permission;
   * a parent outside the user's areas is 404.
   */
  @Get()
  index(@Req() req: Request, @Query() query: Record<string, unknown>): Promise<{ data: Json[] }> {
    return this.attachments.list(userOf(req), query);
  }

  /**
   * Upload one file (multipart/form-data: attachable_type, attachable_id, file, caption?, include_in_report?). Needs the parent's
   * update permission (viewer: 403). JPEG / PNG / WebP up to 10 MB (photo) or PDF up to 20 MB (document); max 3 photos + 2 files per record.
   */
  @Post()
  @HttpCode(201)
  @RequireGate('manage-attachments')
  @Limiter('create')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(AttachmentUploadInterceptor)
  async store(@Req() req: UploadRequest, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.attachments.store(userOf(req), clean(body), req.file) };
  }

  /** Change caption / include_in_report. */
  @Put(':id')
  @RequireGate('manage-attachments')
  async update(@Req() req: Request, @Param('id', NumericIdPipe) id: number, @Body() body: unknown): Promise<{ data: Json }> {
    return { data: await this.attachments.update(userOf(req), id, (body ?? {}) as Record<string, unknown>) };
  }

  /** Soft delete; the file stays on disk until the parent is permanently deleted. */
  @Delete(':id')
  @HttpCode(204)
  @RequireGate('manage-attachments')
  async destroy(@Req() req: Request, @Param('id', NumericIdPipe) id: number): Promise<void> {
    await this.attachments.destroy(userOf(req), id);
  }

  /**
   * Streams the file. Session cookie only (a plain <img src> sends it); every request re-checks the parent's view permission
   * and area. Deleted attachment / other area / unknown id: 404. Images get a sandboxing CSP; PDFs are served inline.
   */
  @Get(':id/file')
  @Limiter('file')
  async file(@Req() req: Request, @Res() res: Response, @Param('id', NumericIdPipe) id: number): Promise<void> {
    const file = await this.attachments.openFile(userOf(req), id);
    res.status(200);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Content-Disposition', disposition(file.fileName));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (file.isImage) res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    else res.removeHeader('Content-Security-Policy'); // the browser's PDF viewer does not run under default-src 'none'
    pipeline(file.stream, res, () => undefined);
  }
}
