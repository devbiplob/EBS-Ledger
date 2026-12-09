# EBS - Ledger — AI-Powered Document Intelligence System

Enterprise platform for automated ingestion, OCR, Gemini structured extraction, deterministic financial validation, cross-document verification (PDF-to-PDF and PDF-to-Excel), hybrid search, and manual review with immutable audit trails.

## Key Capabilities

- **Multi-Format Document Ingestion**: Supports `PDF`, `JPG`, `JPEG`, `PNG`, `WEBP`, `TIFF` (multi-page), `XLSX`, `XLS` (multi-sheet), and `CSV` with drag-and-drop upload, magic-byte inspection, file size limits (100 MB), and SHA-256 deduplication.
- **Memory-Safe Processing Pipelines**:
  - **Digital PDF**: Streaming page-by-page extraction via `pdfjs-dist` (`FileStreamRangeTransport` + `page.cleanup()`) to handle ~1,000-page PDFs without loading entire documents into RAM.
  - **Scanned PDF & Images**: `sharp` preprocessing (grayscale, EXIF auto-orient, normalization, denoising, sharpening, upscaling) + `tesseract.js` OCR with per-page confidence tracking.
  - **Spreadsheets**: Multi-sheet `xlsx` / `xls` and streaming `csv-parse` parsers.
- **Structured AI Extraction**: Server-side `@google/genai` (`gemini-4-hydrogen`) using strict JSON schema, null-safety (never fabricates missing fields), source page references, and retry handling.
- **Deterministic Financial Validation**: 10 mathematical and structural rules (missing fields, negative/invalid numerics, line-item math `qty * unit_price = amount`, subtotal vs. line items, tax checks, `subtotal + tax = total` with configurable tolerance, duplicate invoice detection, currency ISO checks).
- **Cross-Document Verification**:
  - **PDF-to-PDF**: Field-by-field comparison of two or more PDFs across header fields, totals, and line items.
  - **PDF-to-Excel**: Matches PDF invoices against Excel/CSV ledger rows by invoice number & supplier, flagging mismatches, duplicates, and missing records.
- **Hybrid Search**: Combines structured SQL financial filters (`tax > 100`, `currency`, `supplier_name`, `excel_mismatch_only`) with `gemini-embedding-2` cosine similarity semantic search.
- **Security & RBAC**: Server-side `GEMINI_API_KEY` isolation, `scrypt` password hashing, HMAC-SHA256 Bearer tokens held in memory, role-based access (`admin`, `reviewer`, `viewer`), path-confined storage, and immutable `manual_corrections` audit logs.

## Architecture Design Decision

In the live runtime (`server.ts`), persistence uses an async 12-table normalized database layer (`src/server/db/index.ts`) that connects to **PostgreSQL** (`pg` pool via `DATABASE_URL`, e.g., Neon Postgres) in production and falls back automatically to embedded **SQLite** (`node:sqlite` in WAL mode) for zero-setup local development and automated tests. Document processing combines `pdfjs-dist` (`FileStreamRangeTransport` for large ~1,000-page PDFs), `sharp` + `tesseract.js`, `xlsx`, and `csv-parse`, running directly inside Node.js on port `3000` without separate Python or Redis daemons. Vector search executes cosine similarity over stored `gemini-embedding-2` vectors combined with parameterized SQL filters. For multi-node self-hosted deployments, `docker-compose.yml` also provides a **PostgreSQL + pgvector + Redis** blueprint.

## Deliverables & Documentation

- Architecture Diagram: `docs/ARCHITECTURE.md`
- Database Schema (12 Tables): `docs/DATABASE_SCHEMA.md`
- Measured Evaluation Report: `docs/EVALUATION_REPORT.md`
- AI Prompts & Development Disclosure: `docs/AI_DISCLOSURE.md`

## Quick Start

1. Configure secrets in environment / AI Studio **Settings > Secrets**:
   - `GEMINI_API_KEY` (required for Gemini extraction & embeddings)
   - `ADMIN_PASSCODE` (optional; if unset, the first-run inline form claims the workspace administrator)
2. Install & run:
   ```bash
   npm install
   npm run dev
   ```
3. Run automated tests & generate measured evaluation report:
   ```bash
   npm test
   ```
   Results are written to `docs/EVALUATION_REPORT.md`.

## Split Deployment (Vercel Frontend + Render Backend)

- **Backend on Render (Web Service, Node 22+)**:
  - Build Command: `npm install && npm run build`
  - Start Command: `npm start`
  - Environment Variables: `NODE_ENV=production`, `DATABASE_URL` (Neon/Postgres connection string), `GEMINI_API_KEY`, `ADMIN_PASSCODE`, `DEMO_USER_EMAIL`, `DEMO_USER_PASSWORD`, `SESSION_SECRET`, and `CORS_ORIGIN=https://<your-vercel-domain>` (or `https://*.vercel.app`).
- **Frontend on Vercel**:
  - Framework Preset: `Vite` (`npm run build`, output `dist`)
  - Environment Variable: `VITE_API_BASE_URL=https://<your-render-service>.onrender.com`
