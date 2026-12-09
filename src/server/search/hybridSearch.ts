import { getDb } from '../db/index.ts';
import { cosineSimilarity, generateEmbeddingVector } from '../ai/embeddings.ts';
import { isGeminiConfigured } from '../ai/geminiClient.ts';

export interface SearchQueryInput {
  q?: string;
  mode?: 'keyword' | 'semantic' | 'hybrid';
  invoice_number?: string;
  supplier_name?: string;
  customer_name?: string;
  currency?: string;
  document_type?: string;
  status?: string;
  min_total?: number;
  max_total?: number;
  min_tax?: number;
  date_from?: string;
  date_to?: string;
  excel_mismatch_only?: boolean;
}

export interface SearchResultItem {
  document_id: string;
  original_filename: string;
  file_extension: string;
  status: string;
  created_at: string;
  invoice_id: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  validation_status: string | null;
  requires_review: boolean;
  similarity_score: number | null;
  matched_snippet: string | null;
  parsed_filters?: Record<string, unknown>;
}

function parseNaturalLanguageFilters(query: string): Partial<SearchQueryInput> {
  const filters: Partial<SearchQueryInput> = {};
  const qLower = query.toLowerCase();

  // Extract tax threshold e.g. "tax above 100 USD" or "tax > 100"
  const taxMatch = qLower.match(/tax\s*(?:above|over|greater than|>|>=)\s*\$?(\d+(?:\.\d+)?)/i);
  if (taxMatch) {
    filters.min_tax = Number(taxMatch[1]);
  }

  // Extract total threshold e.g. "total above 1000"
  const totalAbove = qLower.match(/total\s*(?:amount\s*)?(?:above|over|greater than|>|>=)\s*\$?(\d+(?:\.\d+)?)/i);
  if (totalAbove) {
    filters.min_total = Number(totalAbove[1]);
  }
  const totalBelow = qLower.match(/total\s*(?:amount\s*)?(?:below|under|less than|<|<=)\s*\$?(\d+(?:\.\d+)?)/i);
  if (totalBelow) {
    filters.max_total = Number(totalBelow[1]);
  }

  // Extract currency code
  const currMatch = query.match(/\b(USD|EUR|GBP|BDT|CAD|AUD|JPY|INR)\b/i);
  if (currMatch) {
    filters.currency = currMatch[1].toUpperCase();
  }

  // Extract supplier phrase e.g. "from ABC Technologies"
  const supplierMatch = query.match(/from\s+([A-Z][A-Za-z0-9&.,\- ]{2,40}?)(?:\s+(?:where|with|above|over|in|on|having)|$)/i);
  if (supplierMatch) {
    filters.supplier_name = supplierMatch[1].trim();
  }

  // Detect Excel mismatch condition
  if (/not match.*excel|mismatch.*excel|excel.*mismatch|discrepanc/i.test(query)) {
    filters.excel_mismatch_only = true;
  }

  return filters;
}

export async function executeHybridSearch(input: SearchQueryInput): Promise<{
  results: SearchResultItem[];
  applied_filters: Record<string, unknown>;
}> {
  const db = await getDb();
  const mode = input.mode || 'hybrid';

  const nlFilters =
    input.q && (mode === 'semantic' || mode === 'hybrid')
      ? parseNaturalLanguageFilters(input.q)
      : {};

  const effective: SearchQueryInput = {
    ...nlFilters,
    ...Object.fromEntries(
      Object.entries(input).filter(([, v]) => v !== undefined && v !== null && v !== '')
    ),
  };

  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (effective.invoice_number) {
    conditions.push('LOWER(COALESCE(i.invoice_number, \'\')) LIKE ?');
    params.push(`%${effective.invoice_number.toLowerCase()}%`);
  }
  if (effective.supplier_name) {
    conditions.push('LOWER(COALESCE(i.supplier_name, \'\')) LIKE ?');
    params.push(`%${effective.supplier_name.toLowerCase()}%`);
  }
  if (effective.customer_name) {
    conditions.push('LOWER(COALESCE(i.customer_name, \'\')) LIKE ?');
    params.push(`%${effective.customer_name.toLowerCase()}%`);
  }
  if (effective.currency) {
    conditions.push('UPPER(COALESCE(i.currency, \'\')) = ?');
    params.push(effective.currency.toUpperCase());
  }
  if (effective.document_type) {
    conditions.push('LOWER(d.file_extension) = ?');
    const ext = effective.document_type.startsWith('.')
      ? effective.document_type.toLowerCase()
      : `.${effective.document_type.toLowerCase()}`;
    params.push(ext);
  }
  if (effective.status) {
    conditions.push('d.status = ?');
    params.push(effective.status);
  }
  if (typeof effective.min_total === 'number' && Number.isFinite(effective.min_total)) {
    conditions.push('i.total >= ?');
    params.push(effective.min_total);
  }
  if (typeof effective.max_total === 'number' && Number.isFinite(effective.max_total)) {
    conditions.push('i.total <= ?');
    params.push(effective.max_total);
  }
  if (typeof effective.min_tax === 'number' && Number.isFinite(effective.min_tax)) {
    conditions.push('i.tax > ?');
    params.push(effective.min_tax);
  }
  if (effective.date_from) {
    conditions.push('i.invoice_date >= ?');
    params.push(effective.date_from);
  }
  if (effective.date_to) {
    conditions.push('i.invoice_date <= ?');
    params.push(effective.date_to);
  }
  if (effective.excel_mismatch_only) {
    conditions.push(
      `EXISTS (
        SELECT 1 FROM verification_results vr
        WHERE vr.comparison_type = 'PDF_TO_EXCEL'
          AND vr.overall_status != 'matched'
          AND (vr.primary_document_id = d.id OR vr.secondary_document_id = d.id)
      )`
    );
  }

  // Keyword mode text search across metadata & extracted text
  if (effective.q && mode === 'keyword') {
    const term = `%${effective.q.toLowerCase()}%`;
    conditions.push(
      `(LOWER(d.original_filename) LIKE ? OR LOWER(COALESCE(i.invoice_number, '')) LIKE ? OR LOWER(COALESCE(i.supplier_name, '')) LIKE ? OR LOWER(COALESCE(i.customer_name, '')) LIKE ? OR EXISTS (SELECT 1 FROM extracted_text et WHERE et.document_id = d.id AND LOWER(et.raw_text) LIKE ?))`
    );
    params.push(term, term, term, term, term);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `
    SELECT
      d.id as document_id,
      d.original_filename,
      d.file_extension,
      d.status,
      d.created_at,
      i.id as invoice_id,
      i.invoice_number,
      i.invoice_date,
      i.supplier_name,
      i.customer_name,
      i.subtotal,
      i.tax,
      i.total,
      i.currency,
      i.validation_status,
      COALESCE(i.requires_review, 0) as requires_review
    FROM documents d
    LEFT JOIN invoices i ON i.document_id = d.id
    ${whereSql}
    ORDER BY d.created_at DESC
    LIMIT 100
  `;

  const candidates = await db.queryAll<Record<string, unknown>>(sql, params);

  let results: SearchResultItem[] = candidates.map((row) => ({
    document_id: String(row.document_id),
    original_filename: String(row.original_filename),
    file_extension: String(row.file_extension),
    status: String(row.status),
    created_at: String(row.created_at),
    invoice_id: row.invoice_id ? String(row.invoice_id) : null,
    invoice_number: row.invoice_number ? String(row.invoice_number) : null,
    invoice_date: row.invoice_date ? String(row.invoice_date) : null,
    supplier_name: row.supplier_name ? String(row.supplier_name) : null,
    customer_name: row.customer_name ? String(row.customer_name) : null,
    subtotal: row.subtotal !== null && row.subtotal !== undefined ? Number(row.subtotal) : null,
    tax: row.tax !== null && row.tax !== undefined ? Number(row.tax) : null,
    total: row.total !== null && row.total !== undefined ? Number(row.total) : null,
    currency: row.currency ? String(row.currency) : null,
    validation_status: row.validation_status ? String(row.validation_status) : null,
    requires_review: Boolean(row.requires_review),
    similarity_score: null,
    matched_snippet: null,
  }));

  // Semantic ranking using Gemini embeddings when natural language query is provided
  if (effective.q && (mode === 'semantic' || mode === 'hybrid')) {
    let queryVector: number[] | null = null;
    if (isGeminiConfigured()) {
      try {
        queryVector = await generateEmbeddingVector(effective.q);
      } catch {
        queryVector = null;
      }
    }

    const docIds = results.map((r) => r.document_id);
    if (docIds.length > 0 && queryVector) {
      const embRows = await db.queryAll<{
        document_id: string;
        chunk_text: string;
        embedding_json: string;
      }>('SELECT document_id, chunk_text, embedding_json FROM document_embeddings');

      const bestByDoc = new Map<string, { score: number; snippet: string }>();
      for (const emb of embRows) {
        if (!docIds.includes(emb.document_id)) continue;
        try {
          const vec = JSON.parse(emb.embedding_json) as number[];
          const sim = cosineSimilarity(queryVector, vec);
          const prev = bestByDoc.get(emb.document_id);
          if (!prev || sim > prev.score) {
            bestByDoc.set(emb.document_id, {
              score: Math.round(sim * 1000) / 1000,
              snippet: emb.chunk_text.slice(0, 220),
            });
          }
        } catch {
          // skip malformed vector
        }
      }

      results = results.map((r) => {
        const hit = bestByDoc.get(r.document_id);
        return hit
          ? { ...r, similarity_score: hit.score, matched_snippet: hit.snippet }
          : r;
      });

      results.sort((a, b) => (b.similarity_score ?? -1) - (a.similarity_score ?? -1));
    } else if (effective.q) {
      // Token-overlap fallback when Gemini embeddings are unavailable on older docs
      const tokens = effective.q
        .toLowerCase()
        .split(/\W+/)
        .filter((t) => t.length > 2 && !['find', 'all', 'show', 'with', 'from', 'where', 'documents', 'invoices'].includes(t));

      if (tokens.length > 0) {
        for (const r of results) {
          const textRows = await db.queryAll<{ raw_text: string }>(
            'SELECT raw_text FROM extracted_text WHERE document_id = ? LIMIT 3',
            [r.document_id]
          );
          const combined = [
            r.original_filename,
            r.invoice_number,
            r.supplier_name,
            r.customer_name,
            ...textRows.map((t) => t.raw_text),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

          const matched = tokens.filter((t) => combined.includes(t));
          r.similarity_score = Math.round((matched.length / tokens.length) * 1000) / 1000;
          if (textRows[0]?.raw_text) {
            r.matched_snippet = textRows[0].raw_text.slice(0, 220);
          }
        }
        results = results
          .filter((r) => (r.similarity_score ?? 0) > 0 || Object.keys(nlFilters).length > 0)
          .sort((a, b) => (b.similarity_score ?? 0) - (a.similarity_score ?? 0));
      }
    }
  }

  return {
    results,
    applied_filters: effective as Record<string, unknown>,
  };
}
