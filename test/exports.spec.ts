/** Unit tests of the M10b export building blocks: formula-safe cells, number / date formats, the PDF HTML escaping and the xlsx writer. */
import { Workbook } from 'exceljs';
import { dmy, dmyHm, limitText, numberFormat, safeCell } from '../src/exports/export-cells';
import { buildFooterTemplate, buildHeaderTemplate, buildPdfHtml, escapeHtml, type PdfModel } from '../src/exports/pdf-html';
import { xlsxBuffer } from '../src/exports/xlsx-writer';
import { chromiumEnv } from '../src/exports/pdf-renderer.service';

const model = (over: Partial<PdfModel> = {}): PdfModel => ({
  title: 'Workers',
  area: 'All contracts',
  filters: ['Search: a'],
  generatedAt: '26-Dec-2026 10:00',
  generatedBy: 'Faiz',
  headings: ['UID', 'Name'],
  rows: [['VTS-1', 'Andi']],
  compact: false,
  count: 1,
  ...over,
});

describe('safeCell (ExportColumns::safe)', () => {
  it.each([
    ['=HYPERLINK("x")', `'=HYPERLINK("x")`],
    ['+SUM(A1)', `'+SUM(A1)`],
    ['-cmd|calc', `'-cmd|calc`],
    ['@SUM(1)', `'@SUM(1)`],
    ['\tx', `'\tx`],
    ['\rx', `'\rx`],
  ])('prefixes %j', (input, expected) => expect(safeCell(input)).toBe(expected));

  it.each(['-', '', 'plain', '-5', '+1.5', ' 12 ', '1e3', 'a=b'])('leaves %j alone', (input) => expect(safeCell(input)).toBe(input));

  it('only touches strings', () => {
    expect(safeCell(-5)).toBe(-5);
    expect(safeCell(null)).toBeNull();
    expect(safeCell(true)).toBe(true);
  });
});

describe('cell formats', () => {
  it('formats dates and Jakarta date-times like Laravel', () => {
    expect(dmy('2026-08-05')).toBe('05-Aug-2026');
    expect(dmy(null)).toBeNull();
    expect(dmyHm('2026-08-05T17:30:00Z')).toBe('06-Aug-2026 00:30');
  });
  it('formats numbers like PHP number_format', () => {
    expect(numberFormat(1225.5, 1)).toBe('1,225.5');
    expect(numberFormat(-0.04, 1)).toBe('0.0');
    expect(numberFormat(1234567)).toBe('1,234,567');
  });
  it('limits text like Str::limit', () => {
    expect(limitText('abcdef', 3)).toBe('abc...');
    expect(limitText('abc', 3)).toBe('abc');
  });
});

describe('PDF HTML', () => {
  const hostile = `<script>alert(1)</script><img src=x onerror=alert(1)>"'&\`\u0000\u001b`;

  it('escapes the five HTML characters and drops control characters', () => {
    const out = escapeHtml(hostile);
    expect(out).not.toMatch(/[<>"'`]/);
    expect(out).not.toContain('\u0000');
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain('&amp;');
  });

  it('never lets a value of any field become markup', () => {
    const html = buildPdfHtml(model({ title: hostile, headings: [hostile, 'Name'], rows: [[hostile, hostile]] }));
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('onerror=alert(1)>');
    const header = buildHeaderTemplate(model({ title: hostile, area: hostile, filters: [hostile], generatedBy: hostile }));
    const footer = buildFooterTemplate(model({ title: hostile }));
    for (const part of [header, footer]) {
      expect(part).not.toContain('<script');
      expect(part).not.toContain('<img');
    }
  });

  it('sends a restrictive CSP, shows a placeholder for an empty list and shrinks the compact table', () => {
    const empty = buildPdfHtml(model({ rows: [], count: 0, compact: true }));
    expect(empty).toContain("default-src 'none'");
    expect(empty).toContain('No rows.');
    expect(empty).toContain('class="compact"');
    expect(buildPdfHtml(model())).not.toContain('class="compact"');
  });

  it('shows cells as typed (no spreadsheet quote) and keeps the numbers', () => {
    const html = buildPdfHtml(model({ rows: [['=SUM(1)', 1225.5, null, true]] }));
    expect(html).toContain('<td>=SUM(1)</td>');
    expect(html).not.toContain("'=SUM(1)");
  });

  it('carries the page numbers in the footer', () => {
    expect(buildFooterTemplate(model())).toContain('pageNumber');
    expect(buildFooterTemplate(model())).toContain('totalPages');
  });
});

describe('xlsx writer', () => {
  it('writes headings and rows, neutralises formulas in both and keeps numbers numeric', async () => {
    const buffer = await xlsxBuffer(
      ['Name', '=BAD'],
      [
        ['=cmd()', 5],
        ['plain', null],
        ['-', true],
      ],
    );
    const book = new Workbook();
    await book.xlsx.load(buffer as never);
    const sheet = book.worksheets[0];
    expect(sheet.getRow(1).getCell(2).value).toBe(`'=BAD`);
    expect(sheet.getRow(2).getCell(1).value).toBe(`'=cmd()`);
    expect(sheet.getRow(2).getCell(2).value).toBe(5);
    expect(sheet.getRow(3).getCell(2).value).toBeNull();
    expect(sheet.getRow(4).getCell(1).value).toBe('-');
    expect(sheet.getRow(4).getCell(2).value).toBe('Yes');
  });

  it('truncates a cell at the Excel limit instead of producing a corrupt file', async () => {
    const buffer = await xlsxBuffer(['Text'], [['x'.repeat(40000)]]);
    const book = new Workbook();
    await book.xlsx.load(buffer as never);
    expect((book.worksheets[0].getRow(2).getCell(1).value as string).length).toBe(32767);
  });
});

describe('chromiumEnv (secrets stay out of Chromium)', () => {
  const secrets = {
    DATABASE_URL: 'postgres://u:p@h/db',
    BETTER_AUTH_SECRET: 'x'.repeat(40),
    SMTP_PASSWORD: 'pw',
    PATH: '/usr/bin',
    LANG: 'en_US.UTF-8',
  };

  it('passes on only PATH, HOME=/tmp and LANG on Linux', () => {
    expect(chromiumEnv(secrets, 'linux')).toEqual({ PATH: '/usr/bin', LANG: 'en_US.UTF-8', HOME: '/tmp' });
  });

  it('never carries a secret on Windows either (profile and temp folders only)', () => {
    const env = chromiumEnv({ ...secrets, SystemRoot: 'C:\\Windows', TEMP: 'C:\\t' }, 'win32');
    expect(Object.keys(env).sort()).toEqual(['LANG', 'PATH', 'SystemRoot', 'TEMP']);
  });
});
