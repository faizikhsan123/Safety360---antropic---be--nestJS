import type { ModuleRef } from '@nestjs/core';
import type { SessionUser } from '../auth/session.guard';
import type { Cell } from './export-cells';

export type { Cell, Json } from './export-cells';

/** What a builder needs to read the same data as the list / page the export belongs to. */
export interface ExportContext {
  /** The route slug (): a few builders serve two slugs. */
  entity: string;
  user: SessionUser;
  /** The raw query string object (filter[...], sort, ...): the builders pass it to the page services untouched. */
  query: Record<string, unknown>;
  /** Public path of the request (pagination links of the list services; never shown). */
  path: string;
  /** Row cap of the requested format (xlsx 20,000 / PDF 1,000 by default). */
  max: number;
  pdf: boolean;
  moduleRef: ModuleRef;
}

/** What the PDF shows when it is not simply the table (the tool inspection form). */
export interface PdfView {
  title: string;
  area: string;
  filters: string[];
  headings: string[];
  rows: Cell[][];
  count: number;
}

/**
 * A finished export before it becomes a file: headings plus rows. `count` is the number of data rows that matched (known before
 * the rows are read, so the cap answers 422 before any byte is written); `rows` is read once, lazily.
 */
export interface ExportSource {
  headings: string[];
  count: number;
  rows: AsyncIterable<Cell[]> | Iterable<Cell[]>;
  /** PDF title when it depends on the filters (statistics range, SAP contract); default: the entity's title. */
  title?: string;
  /** The `filter` the PDF header describes when the request's own query is not it (defaults filled in by the report). */
  filter?: Record<string, unknown>;
  /** Overrides the PDF layout (tool inspection form). */
  pdfView?: PdfView;
  /** Overrides the file name stem (`tool-inspection-12`). */
  stem?: string;
}

export type ExportBuilder = (ctx: ExportContext) => Promise<ExportSource>;
