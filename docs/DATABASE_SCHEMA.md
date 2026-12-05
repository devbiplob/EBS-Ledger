# Database Schema (12 Normalized Entities)

Entities implemented in `src/server/db/index.ts`:
1. `users` — RBAC user accounts (`admin`, `reviewer`, `viewer`), scrypt password hashes.
2. `documents` — File metadata, SHA-256 checksum, deduplication pointer, page progress, processing status.
3. `document_pages` — Per-page extraction source (`digital_pdf`, `scanned_pdf_ocr`, `image_ocr`, `tiff_frame`, `spreadsheet_sheet`, `csv_table`) and OCR confidence.
4. `extracted_text` — Raw extracted text per page and normalized `structured_sheets_json`.
5. `invoices` — Extracted financial header fields, source page refs, uncertain fields, confidence, and validation status.
6. `invoice_line_items` — Normalized line items linked to `invoices.id`.
7. `validation_errors` — Deterministic rule findings with expected, actual, and numeric difference values.
8. `verification_results` — Saved PDF-to-PDF and PDF-to-Excel comparison reports and discrepancy summaries.
9. `processing_jobs` — Async job queue state, attempt count, progress %, and failure messages.
10. `processing_history` — Stage-by-stage timing and audit metadata per job.
11. `manual_corrections` — Immutable before/after audit log of user edits with reviewer ID and reason.
12. `document_embeddings` — Chunked text and embedding vectors for semantic search.
