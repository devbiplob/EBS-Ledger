# AI Prompts, Model Usage & AI-Assisted Development Disclosure

This document fulfills Deliverable #9 for **EBS - Ledger — AI-Powered Document Intelligence System**, detailing every AI model, prompt, structured schema, hallucination safeguard, and AI-assisted development practice used in the platform.

## 1. Runtime AI Models & Responsibilities

| Component | Model / Tool | Purpose | Source File |
| :--- | :--- | :--- | :--- |
| Structured Invoice Extraction | `gemini-4-hydrogen` via `@google/genai` | Extracts invoice metadata and line items into strict JSON | `src/server/ai/geminiExtractor.ts` |
| Semantic Search Embeddings | `gemini-embedding-2` via `@google/genai` | Generates dense vector embeddings for document chunks and search queries | `src/server/ai/embeddings.ts` |
| OCR (Offline Deterministic) | `sharp` + `tesseract.js` | Preprocesses low-quality scans and extracts text + per-page confidence | `src/server/pipelines/ocrPipeline.ts` |
| Financial Math & Cross-Checks | Deterministic TypeScript Rules | Verifies calculations, duplicates, and PDF-PDF / PDF-Excel diffs (never delegated to LLM) | `src/server/validation/financialValidator.ts`, `src/server/verification/crossVerifier.ts` |

## 2. Exact Invoice Extraction System Prompt

Used in `extractInvoiceWithGemini` (`src/server/ai/geminiExtractor.ts`) with `responseMimeType: 'application/json'`, strict `responseSchema`, and `seed: 42`:

```text
You are a strict financial document extraction engine.
Extract invoice and financial statement fields from the provided document pages into JSON matching the schema.
Mandatory rules:
1. NEVER invent, guess, or calculate missing values. If a field is not explicitly present in the document, return null.
2. Preserve exact numbers and text from the document. Do not alter subtotal, tax, or total to force math to balance.
3. Convert invoice_date to YYYY-MM-DD only if unambiguous; otherwise preserve the original date string and list "invoice_date" in uncertain_fields.
4. For currency, return the 3-letter ISO code (e.g., USD, EUR, GBP, BDT) if clear, otherwise null.
5. Include the 1-based page numbers where invoice data was found in source_pages and per line item source_page.
6. List any ambiguous or partially OCR-degraded field names in uncertain_fields and set requires_review = true if anything is uncertain.
7. For confidence, estimate overall extraction certainty from 0 to 100 based on text clarity and field completeness, or null if impossible to estimate.
```

### User Prompt Template
```text
Document filename: <original_filename>

Document content:
--- PAGE <n> ---
<extracted_or_ocr_page_text>
```

For large PDFs (`> 20` pages, up to ~1,000 pages), `buildCompactExtractionContext` preserves early summary pages, trailing pages, and pages matching financial keywords while keeping context bounded to 60,000 characters.

## 3. Anti-Hallucination & Guardrail Design

1. **Nullable Schema Enforcement**: Every header and line-item field in `INVOICE_EXTRACTION_SCHEMA` is marked `nullable: true`. Placeholder values (`"null"`, `"N/A"`, empty strings) are sanitized back to `null` in `normalizeAiPayload()`.
2. **Separation of Extraction vs. Validation**: The LLM only extracts raw values as written on the document. All arithmetic (`quantity * unit_price = amount`, `sum(line_items) = subtotal`, `subtotal + tax = total`), duplicate invoice checks, and PDF-to-Excel discrepancies are computed deterministically by backend business logic.
3. **Human-in-the-Loop Audit Trail**: Uncertain extractions automatically set `requires_review = true`. Reviewer edits via `PATCH /api/documents/:id/correction` record immutable before/after entries in `manual_corrections` without altering the original uploaded file.
4. **Server-Side Key Isolation**: `GEMINI_API_KEY` is read strictly on the backend (`src/server/ai/geminiClient.ts`) and never exposed to frontend bundles or API responses.

## 4. Disclosure of AI-Assisted Development

- AI coding assistance (Google AI Studio / Gemini) was used to scaffold and iterate on the TypeScript full-stack architecture, React dashboard components, SQLite schema, processing pipelines, and automated test suite.
- All business logic, security boundaries (magic-byte inspection, path confinement, `scrypt` + HMAC auth, RBAC), deterministic validation rules, and automated tests (`npm test`) were executed and verified directly against the running codebase.
- All performance and test metrics reported in `docs/EVALUATION_REPORT.md` come from real test executions rather than synthetic estimates.
