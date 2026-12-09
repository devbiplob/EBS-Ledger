# Evaluation Report (Measured Automated Test Results)

Generated: 2026-12-09T17:00:56.186Z

## Summary Metrics
- Total Test Cases Executed: 9
- Passed: 9
- Failed: 0
- Document & Pipeline Success Rate: 100.0%
- Failure Rate: 0.0%
- Total Execution Time: 4523 ms
- Average Case Duration: 502.6 ms
- Live Gemini Field-Level Accuracy: Not executed in offline test environment (`GEMINI_API_KEY` not set).

## Test Case Breakdown
| Test Case | Status | Duration (ms) | Measured Detail |
| :--- | :--- | ---: | :--- |
| Digital PDF Multi-Page Extraction | PASS | 1675 | Extracted 2 pages cleanly |
| Corrupted File Rejection | PASS | 1 | Rejected invalid PDF signature: File does not contain a valid PDF header (%PDF-). |
| PNG Image Preprocessing & Tesseract OCR | PASS | 1705 | OCR confidence=94% |
| Multi-Page TIFF Frame OCR | PASS | 600 | Processed 1 TIFF frame(s), conf=93% |
| Multi-Sheet XLSX Parsing | PASS | 23 | Parsed 2 sheets, 2 invoice rows |
| CSV Tabular Parsing | PASS | 7 | Parsed 1 CSV row cleanly |
| Financial Validation & Duplicate Invoice Rules | PASS | 5 | Detected +50 mismatch, duplicate invoice, PDF-PDF diff, and PDF-Excel diff |
| REST API Endpoints, Auth, Manual Corrections & Search | PASS | 285 | Health 200, 401 guard, Login, RBAC CRUD, Search (2 hits), Correction audit, Reprocess 202 & Delete 200 passed |
| Large Multi-Page PDF Streaming (250 Pages) | PASS | 222 | Streamed 250 pages via 2 range-reads (83.7 KB) in 211ms (1184.8 pages/s, heap delta -3.5 MB) |

## Notes on Measurement Integrity
- All metrics above are measured directly from automated test runs with zero fabricated percentages.
- To include live Gemini field-level extraction accuracy in the report, run `GEMINI_API_KEY=<key> npm test`.