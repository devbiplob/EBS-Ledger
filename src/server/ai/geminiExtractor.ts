import { Type } from '@google/genai';
import { getGeminiClient } from './geminiClient.ts';

export interface ExtractedLineItemInput {
  description: string | null;
  quantity: number | null;
  unit_price: number | null;
  amount: number | null;
  source_page: number | null;
}

export interface ExtractedInvoiceOutput {
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  line_items: ExtractedLineItemInput[];
  extraction_status: 'completed' | 'partial' | 'uncertain';
  confidence: number | null;
  uncertain_fields: string[];
  source_pages: number[];
  requires_review: boolean;
}

const INVOICE_EXTRACTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    invoice_number: { type: Type.STRING, nullable: true },
    invoice_date: { type: Type.STRING, nullable: true },
    supplier_name: { type: Type.STRING, nullable: true },
    customer_name: { type: Type.STRING, nullable: true },
    subtotal: { type: Type.NUMBER, nullable: true },
    tax: { type: Type.NUMBER, nullable: true },
    total: { type: Type.NUMBER, nullable: true },
    currency: { type: Type.STRING, nullable: true },
    line_items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING, nullable: true },
          quantity: { type: Type.NUMBER, nullable: true },
          unit_price: { type: Type.NUMBER, nullable: true },
          amount: { type: Type.NUMBER, nullable: true },
          source_page: { type: Type.INTEGER, nullable: true },
        },
      },
    },
    extraction_status: { type: Type.STRING },
    confidence: { type: Type.NUMBER, nullable: true },
    uncertain_fields: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    source_pages: {
      type: Type.ARRAY,
      items: { type: Type.INTEGER },
    },
    requires_review: { type: Type.BOOLEAN },
  },
  required: [
    'invoice_number',
    'invoice_date',
    'supplier_name',
    'customer_name',
    'subtotal',
    'tax',
    'total',
    'currency',
    'line_items',
    'extraction_status',
    'uncertain_fields',
    'source_pages',
    'requires_review',
  ],
};

function sanitizeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
  return Number.isFinite(num) ? num : null;
}

function sanitizeString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'n/a') {
    return null;
  }
  return trimmed;
}

function normalizeAiPayload(raw: unknown): ExtractedInvoiceOutput {
  if (!raw || typeof raw !== 'object') {
    throw new Error('AI response is not a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.line_items) ? obj.line_items : [];
  const line_items: ExtractedLineItemInput[] = rawItems
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      description: sanitizeString(item.description),
      quantity: sanitizeNumber(item.quantity),
      unit_price: sanitizeNumber(item.unit_price),
      amount: sanitizeNumber(item.amount),
      source_page:
        typeof item.source_page === 'number' && Number.isInteger(item.source_page)
          ? item.source_page
          : null,
    }));

  const rawConfidence = sanitizeNumber(obj.confidence);
  const confidence =
    rawConfidence !== null && rawConfidence >= 0 && rawConfidence <= 100
      ? Math.round(rawConfidence * 100) / 100
      : null;

  const uncertain_fields = Array.isArray(obj.uncertain_fields)
    ? obj.uncertain_fields.filter((f): f is string => typeof f === 'string')
    : [];

  const source_pages = Array.isArray(obj.source_pages)
    ? obj.source_pages.filter((p): p is number => typeof p === 'number' && Number.isInteger(p))
    : [];

  const statusRaw = typeof obj.extraction_status === 'string' ? obj.extraction_status : 'completed';
  const extraction_status: ExtractedInvoiceOutput['extraction_status'] =
    statusRaw === 'partial' || statusRaw === 'uncertain' ? statusRaw : 'completed';

  return {
    invoice_number: sanitizeString(obj.invoice_number),
    invoice_date: sanitizeString(obj.invoice_date),
    supplier_name: sanitizeString(obj.supplier_name),
    customer_name: sanitizeString(obj.customer_name),
    subtotal: sanitizeNumber(obj.subtotal),
    tax: sanitizeNumber(obj.tax),
    total: sanitizeNumber(obj.total),
    currency: sanitizeString(obj.currency)?.toUpperCase() ?? null,
    line_items,
    extraction_status,
    confidence,
    uncertain_fields,
    source_pages,
    requires_review: Boolean(obj.requires_review) || uncertain_fields.length > 0,
  };
}

export function buildCompactExtractionContext(
  pages: Array<{ pageNumber: number; text: string }>
): string {
  // For huge documents (~1000 pages), prioritize pages containing financial/invoice keywords
  // while always preserving early summary pages and keeping context bounded.
  if (pages.length <= 20) {
    return pages
      .map((p) => `--- PAGE ${p.pageNumber} ---\n${p.text}`)
      .join('\n\n')
      .slice(0, 60000);
  }

  const financialRegex =
    /(invoice|receipt|subtotal|total|tax|vat|gst|amount|bill to|supplier|vendor|qty|unit price|currency|usd|eur|bdt|gbp)/i;

  const prioritized: Array<{ pageNumber: number; text: string }> = [];
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (i < 5 || i >= pages.length - 3 || financialRegex.test(p.text)) {
      prioritized.push(p);
    }
    if (prioritized.length >= 40) break;
  }

  return prioritized
    .map((p) => `--- PAGE ${p.pageNumber} ---\n${p.text}`)
    .join('\n\n')
    .slice(0, 60000);
}

export async function extractInvoiceWithGemini(
  pages: Array<{ pageNumber: number; text: string }>,
  filename: string
): Promise<ExtractedInvoiceOutput> {
  const ai = getGeminiClient();
  const contextText = buildCompactExtractionContext(pages);

  if (!contextText.trim()) {
    throw new Error('Cannot extract invoice fields: document produced empty text.');
  }

  const systemInstruction = `You are a strict financial document extraction engine.
Extract invoice and financial statement fields from the provided document pages into JSON matching the schema.
Mandatory rules:
1. NEVER invent, guess, or calculate missing values. If a field is not explicitly present in the document, return null.
2. Preserve exact numbers and text from the document. Do not alter subtotal, tax, or total to force math to balance.
3. Convert invoice_date to YYYY-MM-DD only if unambiguous; otherwise preserve the original date string and list "invoice_date" in uncertain_fields.
4. For currency, return the 3-letter ISO code (e.g., USD, EUR, GBP, BDT) if clear, otherwise null.
5. Include the 1-based page numbers where invoice data was found in source_pages and per line item source_page.
6. List any ambiguous or partially OCR-degraded field names in uncertain_fields and set requires_review = true if anything is uncertain.
7. For confidence, estimate overall extraction certainty from 0 to 100 based on text clarity and field completeness, or null if impossible to estimate.`;

  const prompt = `Document filename: ${filename}\n\nDocument content:\n${contextText}`;

  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: INVOICE_EXTRACTION_SCHEMA,
          seed: 42,
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('Gemini returned an empty extraction payload.');
      }

      const parsed = JSON.parse(rawText);
      return normalizeAiPayload(parsed);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // Do not retry authentication or quota errors
      const msg = lastError.message;
      if (
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('403') ||
        msg.includes('400') ||
        msg.includes('GEMINI_API_KEY')
      ) {
        throw lastError;
      }
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
      }
    }
  }

  throw lastError ?? new Error('Gemini invoice extraction failed.');
}
