# System Architecture

```mermaid
flowchart TB
    UI[React 19 + TypeScript + Tailwind Dashboard] -->|Bearer Auth + REST| API[Express API Router]
    API --> AUTH[scrypt + HMAC-SHA256 Auth & RBAC]
    API --> UP[Multer + Magic-Byte + SHA-256 Deduplicator]
    UP --> FS[(Path-Confined File Storage)]
    API --> Q[Async Background Job Queue]
    Q --> PDF[Streaming PDF Extractor - pdfjs-dist]
    Q --> OCR[Sharp Preprocessor + Tesseract OCR]
    Q --> XLS[Multi-Sheet XLSX & CSV Parser]
    PDF --> AI[Gemini 4 Hydrogen Strict JSON Extractor]
    OCR --> AI
    XLS --> AI
    AI --> VAL[Deterministic 10-Rule Financial Validator]
    VAL --> DB[(12-Table Relational SQL Database)]
    AI --> EMB[Gemini Embedding 2 Vector Indexer]
    EMB --> DB
    API --> VER[Cross-Verification Engine: PDF-PDF & PDF-Excel]
    VER --> DB
    API --> SEARCH[Hybrid SQL + Cosine Vector Search]
    SEARCH --> DB
```
