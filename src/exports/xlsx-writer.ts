import { Workbook, stream } from 'exceljs';
import type { Writable } from 'node:stream';
import { safeCell, type Cell } from './export-cells';

/** A cell holds at most 32,767 characters; longer text would make Excel report a corrupt file. */
const CELL_LIMIT = 32_767;
const SAMPLE_ROWS = 200;
const MAX_WIDTH = 60;

const prepare = (value: Cell): string | number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const safe = safeCell(value);
  return safe.length > CELL_LIMIT ? safe.slice(0, CELL_LIMIT) : safe;
};

const widthOf = (value: string | number | null): number =>
  value === null
    ? 0
    : Math.max(
        ...String(value)
          .split('\n')
          .map((l) => l.length),
      );

/**
 * Streams an `.xlsx` into `out` (ExcelJS streaming writer: rows are written and released as they come, memory stays flat for
 * 20,000 rows). Every string cell and heading is made formula-safe (`safeCell`, see export-cells.ts). Column widths follow the
 * headings and the first rows (Laravel auto-sized from all rows; the streaming writer cannot look back).
 */
export async function streamXlsx(
  out: Writable,
  headings: readonly string[],
  rows: AsyncIterable<Cell[]> | Iterable<Cell[]>,
  sheetName = 'Worksheet',
): Promise<void> {
  const workbook = new stream.xlsx.WorkbookWriter({ stream: out, useStyles: false, useSharedStrings: false });
  const sheet = workbook.addWorksheet(sheetName);
  const head = headings.map(prepare);

  const sample: (string | number | null)[][] = [];
  const iterator = Symbol.asyncIterator in rows ? rows[Symbol.asyncIterator]() : rows[Symbol.iterator]();
  for (;;) {
    if (sample.length >= SAMPLE_ROWS) break;
    const next = await iterator.next();
    if (next.done) break;
    sample.push(next.value.map(prepare));
  }
  const columns = Math.max(head.length, ...sample.map((r) => r.length));
  sheet.columns = Array.from({ length: columns }, (_v, i) => ({
    width: Math.min(MAX_WIDTH, Math.max(8, widthOf(head[i] ?? null) + 2, ...sample.map((r) => widthOf(r[i] ?? null) + 2))),
  }));

  sheet.addRow(head).commit();
  for (const row of sample) sheet.addRow(row).commit();
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    sheet.addRow(next.value.map(prepare)).commit();
  }
  sheet.commit();
  await workbook.commit();
}

/** The whole file in memory (tests and small tables). */
export async function xlsxBuffer(headings: readonly string[], rows: Iterable<Cell[]>): Promise<Buffer> {
  const { PassThrough } = await import('node:stream');
  const pass = new PassThrough();
  const chunks: Buffer[] = [];
  pass.on('data', (c: Buffer) => chunks.push(c));
  await streamXlsx(pass, headings, rows);
  await new Promise((resolve) => pass.end(resolve));
  return Buffer.concat(chunks);
}

export { Workbook };
