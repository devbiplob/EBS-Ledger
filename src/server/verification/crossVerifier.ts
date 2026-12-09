import crypto from 'crypto';
import { getDb, getAppPreferences } from '../db/index.ts';
import {
  FieldComparisonItem,
  InvoiceLineItem,
  InvoiceRecord,
  VerificationInvoiceComparison,
  VerificationResultRecord,
} from '../../types/index.ts';

interface NormalizedLedgerRow {
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
}

function normStr(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s ? s : null;
}

function normNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const cleaned = String(val).replace(/[$,€£৳\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function stringsEqualLoose(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  return a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');
}

function compareTextField(
  field: string,
  a: string | null,
  b: string | null
): FieldComparisonItem {
  if (a === null && b === null) {
    return { field, primary_value: null, secondary_value: null, difference: null, status: 'missing' };
  }
  if (a === null || b === null) {
    return { field, primary_value: a, secondary_value: b, difference: null, status: 'missing' };
  }
  return {
    field,
    primary_value: a,
    secondary_value: b,
    difference: null,
    status: stringsEqualLoose(a, b) ? 'match' : 'mismatch',
  };
}

function compareNumericField(
  field: string,
  a: number | null,
  b: number | null,
  tolerance: number
): FieldComparisonItem {
  if (a === null && b === null) {
    return { field, primary_value: null, secondary_value: null, difference: null, status: 'missing' };
  }
  if (a === null || b === null) {
    return { field, primary_value: a, secondary_value: b, difference: null, status: 'missing' };
  }
  const diff = Math.round((b - a) * 100) / 100;
  return {
    field,
    primary_value: a,
    secondary_value: b,
    difference: diff,
    status: Math.abs(diff) <= tolerance ? 'match' : 'mismatch',
  };
}

async function loadInvoiceForDocument(documentId: string): Promise<InvoiceRecord | null> {
  const db = await getDb();
  const row = await db.queryOne<Record<string, unknown>>(
    'SELECT * FROM invoices WHERE document_id = ? ORDER BY created_at DESC LIMIT 1',
    [documentId]
  );

  if (!row) return null;

  const lineItems = await db.queryAll<InvoiceLineItem>(
    'SELECT * FROM invoice_line_items WHERE invoice_id = ? ORDER BY line_index ASC',
    [row.id as string]
  );

  return {
    id: row.id as string,
    document_id: row.document_id as string,
    invoice_number: (row.invoice_number as string | null) ?? null,
    invoice_date: (row.invoice_date as string | null) ?? null,
    supplier_name: (row.supplier_name as string | null) ?? null,
    customer_name: (row.customer_name as string | null) ?? null,
    subtotal: row.subtotal !== null && row.subtotal !== undefined ? Number(row.subtotal) : null,
    tax: row.tax !== null && row.tax !== undefined ? Number(row.tax) : null,
    total: row.total !== null && row.total !== undefined ? Number(row.total) : null,
    currency: (row.currency as string | null) ?? null,
    extraction_status: String(row.extraction_status ?? 'completed'),
    extraction_confidence:
      row.extraction_confidence !== null && row.extraction_confidence !== undefined
        ? Number(row.extraction_confidence)
        : null,
    source_pages: JSON.parse(String(row.source_pages_json || '[]')),
    uncertain_fields: JSON.parse(String(row.uncertain_fields_json || '[]')),
    raw_ai_json: row.raw_ai_json ? JSON.parse(String(row.raw_ai_json)) : null,
    validation_status: row.validation_status as InvoiceRecord['validation_status'],
    requires_review: Boolean(row.requires_review),
    line_items: lineItems,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapSpreadsheetRow(row: Record<string, unknown>): NormalizedLedgerRow {
  const findVal = (candidates: string[]): unknown => {
    for (const key of Object.keys(row)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (candidates.includes(normalizedKey)) {
        return row[key];
      }
    }
    return null;
  };

  return {
    invoice_number: normStr(findVal(['invoicenumber', 'invoiceno', 'invno', 'invnumber', 'invoice', 'invoiceid'])),
    invoice_date: normStr(findVal(['invoicedate', 'date', 'invdate', 'issuedate'])),
    supplier_name: normStr(findVal(['suppliername', 'supplier', 'vendor', 'vendorname', 'seller'])),
    customer_name: normStr(findVal(['customername', 'customer', 'client', 'clientname', 'billto', 'buyer'])),
    subtotal: normNum(findVal(['subtotal', 'netamount', 'amountbeforetax', 'sub'])),
    tax: normNum(findVal(['tax', 'taxamount', 'vat', 'gst'])),
    total: normNum(findVal(['total', 'totalamount', 'grandtotal', 'amountdue', 'invoiceamount'])),
    currency: normStr(findVal(['currency', 'curr', 'ccy']))?.toUpperCase() ?? null,
  };
}

async function loadSpreadsheetLedgerRows(documentId: string): Promise<NormalizedLedgerRow[]> {
  const db = await getDb();
  const rows = await db.queryAll<{ structured_sheets_json: string }>(
    'SELECT structured_sheets_json FROM extracted_text WHERE document_id = ? AND structured_sheets_json IS NOT NULL',
    [documentId]
  );

  const ledgerRows: NormalizedLedgerRow[] = [];
  for (const r of rows) {
    try {
      const sheets = JSON.parse(r.structured_sheets_json) as Array<{
        rows?: Array<Record<string, unknown>>;
      }>;
      for (const sheet of sheets) {
        if (!Array.isArray(sheet.rows)) continue;
        for (const item of sheet.rows) {
          const mapped = mapSpreadsheetRow(item);
          if (mapped.invoice_number || mapped.total !== null || mapped.supplier_name) {
            ledgerRows.push(mapped);
          }
        }
      }
    } catch {
      // Ignore invalid sheet JSON
    }
  }
  return ledgerRows;
}

export async function verifyPdfToPdf(documentIds: string[]): Promise<VerificationResultRecord> {
  if (documentIds.length < 2) {
    throw new Error('PDF-to-PDF verification requires at least 2 PDF documents.');
  }

  const db = await getDb();
  const tolerance = (await getAppPreferences()).roundingTolerance;
  const primaryId = documentIds[0];
  const primaryInv = await loadInvoiceForDocument(primaryId);
  if (!primaryInv) {
    throw new Error(`No extracted invoice found for primary document ${primaryId}.`);
  }

  const comparisons: VerificationInvoiceComparison[] = [];

  for (let i = 1; i < documentIds.length; i++) {
    const secondaryId = documentIds[i];
    const secondaryInv = await loadInvoiceForDocument(secondaryId);
    if (!secondaryInv) {
      comparisons.push({
        invoice_number: primaryInv.invoice_number || 'UNKNOWN',
        primary_document_id: primaryId,
        secondary_document_id: secondaryId,
        fields: {},
        line_item_issues: [`No extracted invoice record found for document ${secondaryId}.`],
        overall_status: 'missing_in_secondary',
      });
      continue;
    }

    const fields: Record<string, FieldComparisonItem> = {
      invoice_number: compareTextField('invoice_number', primaryInv.invoice_number, secondaryInv.invoice_number),
      invoice_date: compareTextField('invoice_date', primaryInv.invoice_date, secondaryInv.invoice_date),
      supplier_name: compareTextField('supplier_name', primaryInv.supplier_name, secondaryInv.supplier_name),
      customer_name: compareTextField('customer_name', primaryInv.customer_name, secondaryInv.customer_name),
      currency: compareTextField('currency', primaryInv.currency, secondaryInv.currency),
      subtotal: compareNumericField('subtotal', primaryInv.subtotal, secondaryInv.subtotal, tolerance),
      tax: compareNumericField('tax', primaryInv.tax, secondaryInv.tax, tolerance),
      total: compareNumericField('total', primaryInv.total, secondaryInv.total, tolerance),
    };

    const lineItemIssues: string[] = [];
    if (primaryInv.line_items.length !== secondaryInv.line_items.length) {
      lineItemIssues.push(
        `Line item count differs: primary has ${primaryInv.line_items.length}, secondary has ${secondaryInv.line_items.length}.`
      );
    } else {
      for (let idx = 0; idx < primaryInv.line_items.length; idx++) {
        const a = primaryInv.line_items[idx];
        const b = secondaryInv.line_items[idx];
        if (!stringsEqualLoose(a.description, b.description)) {
          lineItemIssues.push(
            `Line #${idx + 1} description differs ("${a.description ?? 'null'}" vs "${b.description ?? 'null'}").`
          );
        }
        if (a.amount !== null && b.amount !== null && Math.abs(a.amount - b.amount) > tolerance) {
          lineItemIssues.push(
            `Line #${idx + 1} amount differs (${a.amount} vs ${b.amount}).`
          );
        }
      }
    }

    const hasMismatchOrMissing =
      Object.values(fields).some((f) => f.status !== 'match') || lineItemIssues.length > 0;

    comparisons.push({
      invoice_number: primaryInv.invoice_number || secondaryInv.invoice_number || 'UNSPECIFIED',
      primary_document_id: primaryId,
      secondary_document_id: secondaryId,
      fields,
      line_item_issues: lineItemIssues,
      overall_status: hasMismatchOrMissing ? 'requires_review' : 'match',
    });
  }

  const matchedCount = comparisons.filter((c) => c.overall_status === 'match').length;
  const missingCount = comparisons.filter(
    (c) => c.overall_status === 'missing_in_primary' || c.overall_status === 'missing_in_secondary'
  ).length;
  const mismatchCount = comparisons.length - matchedCount - missingCount;

  const overallStatus: VerificationResultRecord['overall_status'] =
    mismatchCount > 0 || missingCount > 0 ? 'requires_review' : 'matched';

  const id = crypto.randomUUID();
  const summary = {
    total_records_compared: comparisons.length,
    matched_count: matchedCount,
    mismatch_count: mismatchCount,
    missing_count: missingCount,
  };

  await db.execute(
    `INSERT INTO verification_results (
      id, comparison_type, primary_document_id, secondary_document_id,
      invoice_number, overall_status, comparisons_json, summary_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      'PDF_TO_PDF',
      primaryId,
      documentIds[1],
      primaryInv.invoice_number,
      overallStatus,
      JSON.stringify(comparisons),
      JSON.stringify(summary),
    ]
  );

  return (await getVerificationResultById(id))!;
}

export async function verifyPdfToExcel(
  pdfDocumentIds: string[],
  excelDocumentId: string
): Promise<VerificationResultRecord> {
  if (pdfDocumentIds.length === 0) {
    throw new Error('At least one PDF document is required for PDF-to-Excel verification.');
  }

  const db = await getDb();
  const tolerance = (await getAppPreferences()).roundingTolerance;
  const excelRows = await loadSpreadsheetLedgerRows(excelDocumentId);

  if (excelRows.length === 0) {
    throw new Error('Selected Excel/CSV document contains no recognizable invoice rows.');
  }

  const comparisons: VerificationInvoiceComparison[] = [];
  const matchedExcelIndices = new Set<number>();

  // Detect duplicate invoice_number entries in Excel sheet
  const excelCounts = new Map<string, number>();
  for (const row of excelRows) {
    if (row.invoice_number) {
      const key = row.invoice_number.trim().toLowerCase();
      excelCounts.set(key, (excelCounts.get(key) ?? 0) + 1);
    }
  }

  for (const pdfId of pdfDocumentIds) {
    const pdfInv = await loadInvoiceForDocument(pdfId);
    if (!pdfInv) continue;

    const invKey = (pdfInv.invoice_number || '').trim().toLowerCase();
    let matchIdx = -1;

    if (invKey) {
      matchIdx = excelRows.findIndex((r, idx) => {
        if (!r.invoice_number) return false;
        const rKey = r.invoice_number.trim().toLowerCase();
        if (rKey !== invKey) return false;
        if (pdfInv.supplier_name && r.supplier_name) {
          return stringsEqualLoose(pdfInv.supplier_name, r.supplier_name) || !matchedExcelIndices.has(idx);
        }
        return true;
      });
    }

    if (matchIdx === -1) {
      comparisons.push({
        invoice_number: pdfInv.invoice_number || 'UNKNOWN',
        primary_document_id: pdfId,
        secondary_document_id: excelDocumentId,
        fields: {
          invoice_number: compareTextField('invoice_number', pdfInv.invoice_number, null),
          total: compareNumericField('total', pdfInv.total, null, tolerance),
        },
        line_item_issues: ['Record present in PDF but missing in Excel ledger.'],
        overall_status: 'missing_in_secondary',
      });
      continue;
    }

    matchedExcelIndices.add(matchIdx);
    const ex = excelRows[matchIdx];
    const issues: string[] = [];
    if (invKey && (excelCounts.get(invKey) ?? 0) > 1) {
      issues.push(`Duplicate entry detected in Excel for invoice "${pdfInv.invoice_number}".`);
    }

    const fields: Record<string, FieldComparisonItem> = {
      invoice_number: compareTextField('invoice_number', pdfInv.invoice_number, ex.invoice_number),
      supplier_name: compareTextField('supplier_name', pdfInv.supplier_name, ex.supplier_name),
      subtotal: compareNumericField('subtotal', pdfInv.subtotal, ex.subtotal, tolerance),
      tax: compareNumericField('tax', pdfInv.tax, ex.tax, tolerance),
      total: compareNumericField('total', pdfInv.total, ex.total, tolerance),
    };

    if (ex.invoice_date || pdfInv.invoice_date) {
      fields.invoice_date = compareTextField('invoice_date', pdfInv.invoice_date, ex.invoice_date);
    }
    if (ex.currency || pdfInv.currency) {
      fields.currency = compareTextField('currency', pdfInv.currency, ex.currency);
    }

    const hasIssue =
      issues.length > 0 ||
      ['invoice_number', 'subtotal', 'tax', 'total'].some((k) => fields[k]?.status !== 'match') ||
      Object.values(fields).some((f) => f.status === 'mismatch');

    comparisons.push({
      invoice_number: pdfInv.invoice_number || ex.invoice_number || 'UNSPECIFIED',
      primary_document_id: pdfId,
      secondary_document_id: excelDocumentId,
      fields,
      line_item_issues: issues,
      overall_status: hasIssue ? 'requires_review' : 'match',
    });
  }

  // Flag unmatched Excel records as missing in PDF
  excelRows.forEach((ex, idx) => {
    if (matchedExcelIndices.has(idx)) return;
    comparisons.push({
      invoice_number: ex.invoice_number || `EXCEL-ROW-${idx + 1}`,
      primary_document_id: pdfDocumentIds[0],
      secondary_document_id: excelDocumentId,
      fields: {
        invoice_number: compareTextField('invoice_number', null, ex.invoice_number),
        supplier_name: compareTextField('supplier_name', null, ex.supplier_name),
        total: compareNumericField('total', null, ex.total, tolerance),
      },
      line_item_issues: ['Record exists in Excel spreadsheet but was not found among compared PDFs.'],
      overall_status: 'missing_in_primary',
    });
  });

  const matchedCount = comparisons.filter((c) => c.overall_status === 'match').length;
  const missingCount = comparisons.filter(
    (c) => c.overall_status === 'missing_in_primary' || c.overall_status === 'missing_in_secondary'
  ).length;
  const mismatchCount = comparisons.length - matchedCount - missingCount;

  const overallStatus: VerificationResultRecord['overall_status'] =
    mismatchCount > 0 || missingCount > 0 ? 'requires_review' : 'matched';

  const id = crypto.randomUUID();
  const summary = {
    total_records_compared: comparisons.length,
    matched_count: matchedCount,
    mismatch_count: mismatchCount,
    missing_count: missingCount,
  };

  await db.execute(
    `INSERT INTO verification_results (
      id, comparison_type, primary_document_id, secondary_document_id,
      invoice_number, overall_status, comparisons_json, summary_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      'PDF_TO_EXCEL',
      pdfDocumentIds[0],
      excelDocumentId,
      comparisons[0]?.invoice_number ?? null,
      overallStatus,
      JSON.stringify(comparisons),
      JSON.stringify(summary),
    ]
  );

  return (await getVerificationResultById(id))!;
}

export async function getVerificationResultById(id: string): Promise<VerificationResultRecord | null> {
  const db = await getDb();
  const row = await db.queryOne<Record<string, unknown>>(
    `SELECT v.*, d1.original_filename as primary_filename, d2.original_filename as secondary_filename
     FROM verification_results v
     LEFT JOIN documents d1 ON d1.id = v.primary_document_id
     LEFT JOIN documents d2 ON d2.id = v.secondary_document_id
     WHERE v.id = ?`,
    [id]
  );

  if (!row) return null;

  return {
    id: String(row.id),
    comparison_type: row.comparison_type as VerificationResultRecord['comparison_type'],
    primary_document_id: String(row.primary_document_id),
    secondary_document_id: String(row.secondary_document_id),
    primary_filename: row.primary_filename ? String(row.primary_filename) : undefined,
    secondary_filename: row.secondary_filename ? String(row.secondary_filename) : undefined,
    invoice_number: row.invoice_number ? String(row.invoice_number) : null,
    overall_status: row.overall_status as VerificationResultRecord['overall_status'],
    comparisons: JSON.parse(String(row.comparisons_json)),
    summary: JSON.parse(String(row.summary_json)),
    created_at: String(row.created_at),
  };
}

export async function listVerificationResults(): Promise<VerificationResultRecord[]> {
  const db = await getDb();
  const rows = await db.queryAll<Record<string, unknown>>(
    `SELECT v.*, d1.original_filename as primary_filename, d2.original_filename as secondary_filename
     FROM verification_results v
     LEFT JOIN documents d1 ON d1.id = v.primary_document_id
     LEFT JOIN documents d2 ON d2.id = v.secondary_document_id
     ORDER BY v.created_at DESC
     LIMIT 100`
  );

  return rows.map((row) => ({
    id: String(row.id),
    comparison_type: row.comparison_type as VerificationResultRecord['comparison_type'],
    primary_document_id: String(row.primary_document_id),
    secondary_document_id: String(row.secondary_document_id),
    primary_filename: row.primary_filename ? String(row.primary_filename) : undefined,
    secondary_filename: row.secondary_filename ? String(row.secondary_filename) : undefined,
    invoice_number: row.invoice_number ? String(row.invoice_number) : null,
    overall_status: row.overall_status as VerificationResultRecord['overall_status'],
    comparisons: JSON.parse(String(row.comparisons_json)),
    summary: JSON.parse(String(row.summary_json)),
    created_at: String(row.created_at),
  }));
}
