import fs from 'fs';
import { parse } from 'csv-parse';
import * as XLSX from 'xlsx';
import { resolveSafeStoragePath } from '../middleware/uploadSecurity.ts';

export interface ParsedSheet {
  sheetName: string;
  sheetIndex: number;
  headers: string[];
  rows: Array<Record<string, unknown>>;
  formattedText: string;
}

export interface SpreadsheetOutput {
  sourceType: 'spreadsheet_sheet' | 'csv_table';
  sheets: ParsedSheet[];
  combinedText: string;
}

function formatRowsAsText(sheetName: string, rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) {
    return `[Sheet: ${sheetName}] (empty)`;
  }
  const lines: string[] = [`[Sheet: ${sheetName}]`];
  const headers = Object.keys(rows[0]);
  lines.push(headers.join(' | '));
  for (const row of rows) {
    const values = headers.map((h) => {
      const v = row[h];
      if (v === null || v === undefined) return '';
      if (v instanceof Date) return v.toISOString().slice(0, 10);
      return String(v).trim();
    });
    lines.push(values.join(' | '));
  }
  return lines.join('\n');
}

export async function processExcelFile(filePath: string): Promise<SpreadsheetOutput> {
  const safePath = resolveSafeStoragePath(filePath);
  const fileBuffer = fs.readFileSync(safePath);
  const workbook = XLSX.read(fileBuffer, {
    type: 'buffer',
    cellDates: true,
    dense: false,
  });

  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('Excel workbook contains no readable worksheets.');
  }

  const sheets: ParsedSheet[] = [];
  for (let i = 0; i < workbook.SheetNames.length; i++) {
    const sheetName = workbook.SheetNames[i];
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;

    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
      defval: null,
      raw: false,
    });

    const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    const formattedText = formatRowsAsText(sheetName, rows);

    sheets.push({
      sheetName,
      sheetIndex: i + 1,
      headers,
      rows,
      formattedText,
    });
  }

  return {
    sourceType: 'spreadsheet_sheet',
    sheets,
    combinedText: sheets.map((s) => s.formattedText).join('\n\n'),
  };
}

export async function processCsvFile(filePath: string): Promise<SpreadsheetOutput> {
  const safePath = resolveSafeStoragePath(filePath);

  const rows: Array<Record<string, unknown>> = await new Promise((resolve, reject) => {
    const records: Array<Record<string, unknown>> = [];
    const parser = fs.createReadStream(safePath).pipe(
      parse({
        columns: true,
        skip_empty_lines: true,
        trim: true,
        relax_column_count: true,
        bom: true,
      })
    );

    parser.on('data', (record: Record<string, unknown>) => {
      records.push(record);
    });
    parser.on('end', () => resolve(records));
    parser.on('error', (err) => reject(err));
  });

  const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
  const formattedText = formatRowsAsText('CSV', rows);

  return {
    sourceType: 'csv_table',
    sheets: [
      {
        sheetName: 'CSV',
        sheetIndex: 1,
        headers,
        rows,
        formattedText,
      },
    ],
    combinedText: formattedText,
  };
}
