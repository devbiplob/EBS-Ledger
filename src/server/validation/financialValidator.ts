import crypto from 'crypto';
import { getDb } from '../db/index.ts';
import { InvoiceLineItem, ValidationErrorRecord, ValidationStatus } from '../../types/index.ts';

export interface ValidationInput {
  documentId: string;
  invoiceId: string;
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  line_items: InvoiceLineItem[];
  uncertain_fields?: string[];
  roundingTolerance?: number;
}

export interface ValidationOutcome {
  validationStatus: ValidationStatus;
  requiresManualReview: boolean;
  errors: Array<Omit<ValidationErrorRecord, 'created_at'>>;
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

export function validateInvoiceDeterministically(input: ValidationInput): ValidationOutcome {
  const tolerance = input.roundingTolerance ?? 0.02;
  const errors: Array<Omit<ValidationErrorRecord, 'created_at'>> = [];

  const pushError = (
    rule_code: string,
    severity: 'error' | 'warning',
    field_name: string,
    message: string,
    expected_value: number | null = null,
    actual_value: number | null = null,
    difference: number | null = null
  ) => {
    errors.push({
      id: crypto.randomUUID(),
      document_id: input.documentId,
      invoice_id: input.invoiceId,
      rule_code,
      severity,
      field_name,
      message,
      expected_value,
      actual_value,
      difference,
      resolved: false,
    });
  };

  // 1 & 2. Missing Invoice Number
  if (!input.invoice_number || !input.invoice_number.trim()) {
    pushError(
      'MISSING_INVOICE_NUMBER',
      'error',
      'invoice_number',
      'Invoice number is missing or could not be extracted.'
    );
  }

  // 3. Missing Invoice Date
  if (!input.invoice_date || !input.invoice_date.trim()) {
    pushError(
      'MISSING_INVOICE_DATE',
      'warning',
      'invoice_date',
      'Invoice date is missing.'
    );
  }

  // 1. Required fields (Supplier, Customer, Total)
  if (!input.supplier_name || !input.supplier_name.trim()) {
    pushError(
      'MISSING_SUPPLIER_NAME',
      'error',
      'supplier_name',
      'Supplier name is required but missing.'
    );
  }
  if (!input.customer_name || !input.customer_name.trim()) {
    pushError(
      'MISSING_CUSTOMER_NAME',
      'warning',
      'customer_name',
      'Customer name is missing.'
    );
  }
  if (input.total === null || input.total === undefined) {
    pushError(
      'MISSING_TOTAL_AMOUNT',
      'error',
      'total',
      'Total invoice amount is missing.'
    );
  }

  // 10. Currency consistency validation
  if (!input.currency || !/^[A-Z]{3}$/.test(input.currency.trim())) {
    pushError(
      'INVALID_OR_MISSING_CURRENCY',
      'warning',
      'currency',
      input.currency
        ? `Currency "${input.currency}" is not a valid 3-letter ISO code.`
        : 'Currency code is missing.'
    );
  }

  // 4. Invalid numeric values (negative or non-finite numbers)
  const numericChecks: Array<[string, number | null]> = [
    ['subtotal', input.subtotal],
    ['tax', input.tax],
    ['total', input.total],
  ];
  for (const [field, val] of numericChecks) {
    if (val !== null && (!Number.isFinite(val) || val < 0)) {
      pushError(
        'INVALID_NUMERIC_VALUE',
        'error',
        field,
        `Field "${field}" has an invalid or negative numeric value (${val}).`,
        null,
        Number.isFinite(val) ? val : null,
        null
      );
    }
  }

  // 8. Line-item calculation validation
  let lineItemsSum = 0;
  let validLineAmountsCount = 0;

  for (let i = 0; i < input.line_items.length; i++) {
    const item = input.line_items[i];
    if (item.quantity !== null && item.quantity < 0) {
      pushError(
        'INVALID_LINE_ITEM_NUMERIC',
        'error',
        `line_items[${i}].quantity`,
        `Line item #${i + 1} has negative quantity (${item.quantity}).`,
        null,
        item.quantity
      );
    }
    if (item.unit_price !== null && item.unit_price < 0) {
      pushError(
        'INVALID_LINE_ITEM_NUMERIC',
        'error',
        `line_items[${i}].unit_price`,
        `Line item #${i + 1} has negative unit price (${item.unit_price}).`,
        null,
        item.unit_price
      );
    }
    if (item.amount !== null && Number.isFinite(item.amount)) {
      lineItemsSum += item.amount;
      validLineAmountsCount++;
    }
    if (
      item.quantity !== null &&
      item.unit_price !== null &&
      item.amount !== null &&
      Number.isFinite(item.quantity) &&
      Number.isFinite(item.unit_price) &&
      Number.isFinite(item.amount)
    ) {
      const expectedLineAmount = roundMoney(item.quantity * item.unit_price);
      const diff = roundMoney(Math.abs(item.amount - expectedLineAmount));
      if (diff > tolerance) {
        pushError(
          'LINE_ITEM_MATH_MISMATCH',
          'error',
          `line_items[${i}].amount`,
          `Line item #${i + 1} (${item.description || 'Unnamed'}) amount ${item.amount} does not match ${item.quantity} × ${item.unit_price} = ${expectedLineAmount}.`,
          expectedLineAmount,
          item.amount,
          roundMoney(item.amount - expectedLineAmount)
        );
      }
    }
  }

  // 5. Subtotal vs sum of line items validation
  if (validLineAmountsCount > 0 && input.subtotal !== null && Number.isFinite(input.subtotal)) {
    const roundedLineSum = roundMoney(lineItemsSum);
    const diff = roundMoney(Math.abs(input.subtotal - roundedLineSum));
    if (diff > tolerance) {
      pushError(
        'SUBTOTAL_LINE_ITEM_MISMATCH',
        'error',
        'subtotal',
        `Subtotal (${input.subtotal}) does not match sum of line items (${roundedLineSum}). Difference: ${roundMoney(input.subtotal - roundedLineSum)}.`,
        roundedLineSum,
        input.subtotal,
        roundMoney(input.subtotal - roundedLineSum)
      );
    }
  }

  // 6. Tax calculation sanity check
  if (
    input.subtotal !== null &&
    input.tax !== null &&
    Number.isFinite(input.subtotal) &&
    Number.isFinite(input.tax) &&
    input.subtotal > 0 &&
    input.tax > input.subtotal
  ) {
    pushError(
      'TAX_EXCEEDS_SUBTOTAL',
      'warning',
      'tax',
      `Tax amount (${input.tax}) exceeds subtotal (${input.subtotal}). Verify tax rate.`,
      null,
      input.tax,
      roundMoney(input.tax - input.subtotal)
    );
  }

  // 7. Total amount validation (Subtotal + Tax = Total)
  if (input.subtotal !== null && input.total !== null) {
    const taxVal = input.tax ?? 0;
    const expectedTotal = roundMoney(input.subtotal + taxVal);
    const diff = roundMoney(Math.abs(input.total - expectedTotal));
    if (diff > tolerance) {
      pushError(
        'TOTAL_AMOUNT_MISMATCH',
        'error',
        'total',
        `Total amount mismatch: expected ${expectedTotal} (subtotal ${input.subtotal} + tax ${taxVal}), actual ${input.total}. Difference: ${roundMoney(input.total - expectedTotal)}.`,
        expectedTotal,
        input.total,
        roundMoney(input.total - expectedTotal)
      );
    }
  }

  // 9. Duplicate invoice detection across different documents
  if (input.invoice_number && input.invoice_number.trim()) {
    const db = getDb();
    const normalizedInv = input.invoice_number.trim().toLowerCase();
    const normalizedSupplier = (input.supplier_name || '').trim().toLowerCase();

    const duplicates = db
      .prepare(
        `SELECT i.id, i.document_id, i.invoice_number, i.supplier_name, d.original_filename
         FROM invoices i
         JOIN documents d ON d.id = i.document_id
         WHERE LOWER(TRIM(i.invoice_number)) = ?
           AND i.document_id != ?`
      )
      .all(normalizedInv, input.documentId) as Array<{
      id: string;
      document_id: string;
      invoice_number: string;
      supplier_name: string | null;
      original_filename: string;
    }>;

    const matchingDup = duplicates.find((dup) => {
      const dupSupp = (dup.supplier_name || '').trim().toLowerCase();
      return !normalizedSupplier || !dupSupp || dupSupp === normalizedSupplier;
    });

    if (matchingDup) {
      pushError(
        'DUPLICATE_INVOICE',
        'error',
        'invoice_number',
        `Duplicate invoice detected: "${input.invoice_number}" already exists in document "${matchingDup.original_filename}".`
      );
    }
  }

  // Flag uncertain AI fields as warnings
  if (input.uncertain_fields && input.uncertain_fields.length > 0) {
    pushError(
      'AI_UNCERTAIN_FIELDS',
      'warning',
      input.uncertain_fields.join(', '),
      `AI flagged uncertain fields requiring review: ${input.uncertain_fields.join(', ')}.`
    );
  }

  const hasHardErrors = errors.some((e) => e.severity === 'error');
  const hasWarnings = errors.some((e) => e.severity === 'warning');

  const validationStatus: ValidationStatus = hasHardErrors
    ? 'failed'
    : hasWarnings
    ? 'warnings'
    : 'passed';

  return {
    validationStatus,
    requiresManualReview: hasHardErrors || hasWarnings,
    errors,
  };
}
