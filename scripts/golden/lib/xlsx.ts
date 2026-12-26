import ExcelJS from 'exceljs';

export interface SheetSummary {
  name: string;
  rows: number;
  header: string[];
  firstRow: string[];
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Sheet names, header row (row 1), first data row and row count of an xlsx download. */
export async function summariseXlsx(buffer: Buffer): Promise<SheetSummary[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  return workbook.worksheets.map((sheet) => {
    const row = (n: number): string[] => {
      const values: string[] = [];
      sheet.getRow(n).eachCell({ includeEmpty: true }, (cell, col) => (values[col - 1] = cellText(cell.value)));
      return values;
    };
    return { name: sheet.name, rows: sheet.actualRowCount, header: row(1), firstRow: sheet.actualRowCount > 1 ? row(2) : [] };
  });
}
