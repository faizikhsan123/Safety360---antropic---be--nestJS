import { Controller, Get, HttpException, Inject, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { RequirePermission } from '../auth/require-permission.decorator';
import type { AuthedRequest } from '../auth/session.guard';
import { Limiter } from '../common/http/limiters';
import { publicPath } from '../common/http/public-url';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import { EXPORT_ENTITIES } from './exports.registry';
import { ExportsService } from './exports.service';

/** Laravel `ExportController::show`: `format` is xlsx (default) or pdf, anything else is 422. */
function formatOf(query: Record<string, unknown>): 'xlsx' | 'pdf' {
  if (!Object.prototype.hasOwnProperty.call(query, 'format')) return 'xlsx';
  const value = query.format;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpException(
      { message: 'The format field must be a string.', errors: { format: ['The format field must be a string.'] } },
      422,
    );
  }
  if (value !== 'xlsx' && value !== 'pdf') {
    const message = 'Export is available as Excel (xlsx) or PDF only.';
    throw new HttpException({ message, errors: { format: [message] } }, 422);
  }
  return value;
}

/**
 * Excel (xlsx) / PDF download of a list or page (PLT-09, K65: no CSV, no import). One route per slug, so an unknown slug is a plain
 * 404 and every route carries its own view permission (the same permission as the screen; checked before the format).
 * Query: `format=xlsx|pdf` (default xlsx) plus the same `filter[...]` / `sort` as the screen. Max 20,000 rows for xlsx and 1,000
 * for PDF (422 on `filter`). 429 after 5 exports per minute per user and while another export of the same user is still running.
 * The routes are added to the class below, one method per entity.
 */
@ApiTags('exports')
@Controller('exports')
export class ExportsController {
  constructor(
    readonly exports: ExportsService,
    @Inject(APP_ENV) readonly env: AppEnv,
  ) {}
}

function defineRoutes(): void {
  const proto = ExportsController.prototype as unknown as Record<string, unknown>;
  for (const entity of EXPORT_ENTITIES) {
    const name = `export_${entity.slug.replace(/-/g, '_')}`;
    const handler = async function (this: ExportsController, req: Request, res: Response, query: Record<string, unknown>): Promise<void> {
      const format = formatOf(query);
      const user = (req as AuthedRequest).authUser;
      if (!user) throw new HttpException({ message: 'Unauthenticated.' }, 401);
      await this.exports.download(user, entity.slug, format, query, publicPath(this.env, req), res);
    };
    Object.defineProperty(proto, name, { value: handler, writable: true, configurable: true });
    const descriptor = Object.getOwnPropertyDescriptor(proto, name) as PropertyDescriptor;
    Get(entity.slug)(ExportsController.prototype, name, descriptor);
    RequirePermission(entity.permission)(ExportsController.prototype, name, descriptor);
    Limiter('exports')(ExportsController.prototype, name, descriptor);
    Req()(ExportsController.prototype, name, 0);
    Res()(ExportsController.prototype, name, 1);
    Query()(ExportsController.prototype, name, 2);
  }
}
defineRoutes();
