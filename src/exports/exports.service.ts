import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Response } from 'express';
import { Transform } from 'node:stream';
import type { SessionUser } from '../auth/session.guard';
import { ClockService } from '../common/clock/clock.service';
import { validationException } from '../common/validation/validation-factory';
import type { AppEnv } from '../config/env';
import { APP_ENV } from '../config/tokens';
import type { Cell } from './export-cells';
import { ExportLabelsService } from './export-labels.service';
import { ExportLockService } from './export-lock.service';
import { EXPORT_ENTITIES } from './exports.registry';
import type { ExportSource } from './export-types';
import type { PdfModel } from './pdf-html';
import { PdfRendererService } from './pdf-renderer.service';
import { streamXlsx } from './xlsx-writer';

export const BUSY = 'Another export is still running. Please wait.';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Rows per heading line of the compact PDF font: more columns than this and the table shrinks (the training matrices). */
const COMPACT_COLUMNS = 16;

const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * `GET /exports/:entity`: the list or page exactly as its screen returns it (same filters, sort, area scoping, same service
 * code), without pagination, as Excel (xlsx) or PDF. Synchronous; capped at EXPORT_MAX_ROWS (xlsx) / EXPORT_PDF_MAX_ROWS (PDF).
 * One export at a time per user (a `cache_locks` row, 429 otherwise). Authorization (the entity's view permission) and the
 * `exports` throttle are decorators of the controller method, so they answer before this class runs.
 */
@Injectable()
export class ExportsService {
  private readonly logger = new Logger('Exports');

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly moduleRef: ModuleRef,
    private readonly clock: ClockService,
    private readonly lock: ExportLockService,
    private readonly labels: ExportLabelsService,
    private readonly renderer: PdfRendererService,
  ) {}

  async download(
    user: SessionUser,
    entity: string,
    format: 'xlsx' | 'pdf',
    query: Record<string, unknown>,
    path: string,
    res: Response,
  ): Promise<void> {
    const def = EXPORT_ENTITIES.find((e) => e.slug === entity);
    if (!def) throw new HttpException({ message: `The route exports/${entity} could not be found.` }, 404);

    const owner = await this.lock.acquire(user.id, this.env.exports.lockSeconds);
    if (owner === null) throw new HttpException({ message: BUSY }, 429);
    // Released once, BEFORE the last byte is written: a client that starts its next export the moment the download ends must not meet the lock.
    let released = false;
    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      await this.lock.release(user.id, owner).catch((e: unknown) => this.logger.warn(`export lock release failed: ${String(e)}`));
    };
    try {
      const pdf = format === 'pdf';
      const max = pdf ? this.env.exports.pdfMaxRows : this.env.exports.maxRows;
      const source = await def.build({ entity, user, query, path, max, pdf, moduleRef: this.moduleRef });
      this.checkSize(source.count, max, pdf);
      if (pdf) await this.sendPdf(res, user, entity, def.title, source, query, release);
      else await this.sendXlsx(res, entity, source, release);
    } finally {
      await release();
    }
  }

  private checkSize(count: number, max: number, pdf: boolean): void {
    if (count <= max) return;
    const limit = max.toLocaleString('en-US');
    throw validationException({
      filter: [
        pdf
          ? `The list has more than ${limit} rows, too many for a PDF. Narrow it down with filters or export to Excel.`
          : `The list has more than ${limit} rows. Narrow it down with filters.`,
      ],
    });
  }

  private attachment(res: Response, type: string, filename: string): void {
    // The name is built here from a route-constrained slug, a number and a date: letters, digits and "-" only.
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
  }

  private jakarta(): { ymd: string; hms: string } {
    const j = new Date(this.clock.now().getTime() + 7 * 3_600_000);
    return {
      ymd: `${j.getUTCFullYear()}${pad(j.getUTCMonth() + 1)}${pad(j.getUTCDate())}`,
      hms: `${pad(j.getUTCHours())}${pad(j.getUTCMinutes())}${pad(j.getUTCSeconds())}`,
    };
  }

  private async sendXlsx(res: Response, entity: string, source: ExportSource, release: () => Promise<void>): Promise<void> {
    const now = this.jakarta();
    this.attachment(res, XLSX_MIME, `${source.stem ?? entity}-${now.ymd}-${now.hms}.xlsx`);
    try {
      // the tail releases the lock when the workbook is complete and just before the response ends
      const tail = new Transform({
        transform: (chunk, _enc, done) => done(null, chunk),
        flush: (done) => void release().then(() => done()),
      });
      tail.pipe(res);
      await streamXlsx(tail, source.headings, source.rows);
    } catch (error) {
      // Headers and some bytes are already out: all that is left is to cut the connection (the client sees a failed download).
      this.logger.error(`xlsx export of ${entity} failed mid-stream: ${error instanceof Error ? error.message : String(error)}`);
      res.destroy(error instanceof Error ? error : undefined);
    }
  }

  private async collect(rows: ExportSource['rows']): Promise<Cell[][]> {
    const all: Cell[][] = [];
    for await (const row of rows as AsyncIterable<Cell[]>) all.push(row);
    return all;
  }

  private async sendPdf(
    res: Response,
    user: SessionUser,
    entity: string,
    defaultTitle: string,
    source: ExportSource,
    query: Record<string, unknown>,
    release: () => Promise<void>,
  ): Promise<void> {
    const filter =
      source.filter ??
      (query.filter !== null && typeof query.filter === 'object' && !Array.isArray(query.filter)
        ? (query.filter as Record<string, unknown>)
        : {});
    const now = this.jakarta();
    const j = new Date(this.clock.now().getTime() + 7 * 3_600_000);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const generatedAt = `${pad(j.getUTCDate())}-${months[j.getUTCMonth()]}-${j.getUTCFullYear()} ${pad(j.getUTCHours())}:${pad(j.getUTCMinutes())}`;

    const view = source.pdfView;
    const rows = view ? view.rows : await this.collect(source.rows);
    const headings = view ? view.headings : source.headings;
    const model: PdfModel = {
      title: view ? view.title : (source.title ?? defaultTitle),
      area: view ? view.area : await this.labels.areaLabel(user, filter),
      filters: view ? view.filters : await this.labels.readableFilters(user, filter),
      generatedAt,
      generatedBy: user.name,
      headings,
      rows,
      compact: headings.length > COMPACT_COLUMNS,
      count: view ? view.count : rows.length,
    };
    const bytes = await this.renderer.render(model); // 503 when Chromium cannot do it; nothing is sent before this succeeds
    await release();
    this.attachment(res, 'application/pdf', `${source.stem ?? entity}-${now.ymd}.pdf`);
    res.setHeader('Content-Length', String(bytes.length));
    res.status(200).end(bytes);
  }
}
