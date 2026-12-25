import { numberFormat, str, type Cell } from './export-cells';

/** What one PDF shows (Laravel view `exports.list-pdf`): A4 landscape table with a page header, repeating headings and page numbers. */
export interface PdfModel {
  title: string;
  area: string;
  filters: string[];
  generatedAt: string;
  generatedBy: string;
  headings: string[];
  rows: Cell[][];
  /** More than 16 columns (the training matrices): a smaller font. */
  compact: boolean;
  count: number;
}

/**
 * Escapes text for an HTML text node or a double / single quoted attribute. EVERY value that comes from a user or the database
 * goes through this function (and nothing else writes into the templates): titles, filters, names, cell values.
 */
export function escapeHtml(value: unknown): string {
  const text = str(value);
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '') // control characters have no place in a table cell
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/`/g, '&#96;')
  );
}

const cellText = (value: Cell): string =>
  typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value === null || value === undefined ? '' : String(value);

/** Headers and footers are rendered by Chromium from their own HTML snippets (no shared stylesheet). */
const HEADER_STYLE = 'width:100%;padding:0 10mm;font-family:Arial,Helvetica,sans-serif;color:#4b5563;';

export function buildHeaderTemplate(model: PdfModel): string {
  const filters = model.filters.length === 0 ? 'None' : model.filters.map(escapeHtml).join(' &middot; ');
  const rows = `${numberFormat(model.count)} ${model.count === 1 ? 'row' : 'rows'}`;
  return (
    `<div style="${HEADER_STYLE}">` +
    `<div style="font-size:11px;"><span style="font-weight:bold;color:#0f4c81;">SAFETY360</span> &nbsp; ` +
    `<span style="font-weight:bold;color:#1f2937;">${escapeHtml(model.title)}</span> &nbsp; <span style="font-size:9px;">${escapeHtml(model.area)}</span></div>` +
    `<div style="font-size:9px;">Filters: ${filters}</div>` +
    `<div style="font-size:9px;">Generated ${escapeHtml(model.generatedAt)} by ${escapeHtml(model.generatedBy)} &middot; ${escapeHtml(rows)}</div>` +
    `</div>`
  );
}

export function buildFooterTemplate(model: PdfModel): string {
  return (
    `<div style="${HEADER_STYLE}font-size:8px;display:flex;justify-content:space-between;">` +
    `<span>SAFETY360 &middot; ${escapeHtml(model.title)}</span>` +
    `<span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`
  );
}

const STYLE = `
  body { font-family: Arial, Helvetica, sans-serif; font-size: 8pt; color: #1f2937; margin: 0; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th { background: #e5edf5; text-align: left; font-weight: bold; }
  th, td { border: 0.5pt solid #cbd5e1; padding: 2pt 3pt; vertical-align: top; word-break: break-word; }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  .empty { padding: 8pt; text-align: center; color: #6b7280; }
  body.compact table { font-size: 5.5pt; }
  body.compact th, body.compact td { padding: 1pt 1.5pt; }
`;

/**
 * The document body: one table, headings repeated on every page by the browser. A strict Content-Security-Policy (no script, no
 * network, inline style only) is the second line of defence behind the escaping; the renderer also turns JavaScript and every
 * network request off.
 */
export function buildPdfHtml(model: PdfModel): string {
  const head = `<tr>${model.headings.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>`;
  const body =
    model.rows.length === 0
      ? `<tr><td class="empty" colspan="${Math.max(model.headings.length, 1)}">No rows.</td></tr>`
      : model.rows.map((row) => `<tr>${row.map((value) => `<td>${escapeHtml(cellText(value))}</td>`).join('')}</tr>`).join('');
  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${escapeHtml(model.title)}</title><style>${STYLE}</style></head>` +
    `<body class="${model.compact ? 'compact' : ''}"><table><thead>${head}</thead><tbody>${body}</tbody></table></body></html>`
  );
}
