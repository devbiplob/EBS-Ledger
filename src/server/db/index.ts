import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { Pool, PoolClient } from 'pg';
import {
  AppPreferences,
  defaultPreferences,
  ensureStorageDirectories,
  getDbPath,
} from '../config/env.ts';

export interface DbExecutor {
  readonly isPostgres: boolean;
  queryOne<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  queryAll<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<void>;
  transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'reviewer', 'viewer')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    uploaded_by TEXT NOT NULL REFERENCES users(id),
    original_filename TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    file_extension TEXT NOT NULL,
    file_size_bytes INTEGER NOT NULL,
    sha256_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN (
      'Uploaded', 'Queued', 'Processing', 'Completed',
      'Completed with Warnings', 'Failed', 'Manual Review Required'
    )),
    total_pages INTEGER NOT NULL DEFAULT 0,
    processed_pages INTEGER NOT NULL DEFAULT 0,
    is_duplicate_file INTEGER NOT NULL DEFAULT 0,
    duplicate_of_document_id TEXT REFERENCES documents(id),
    error_summary TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_documents_sha256 ON documents(sha256_hash);
  CREATE INDEX IF NOT EXISTS idx_documents_status_created ON documents(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS document_pages (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    source_type TEXT NOT NULL,
    ocr_confidence DOUBLE PRECISION,
    status TEXT NOT NULL CHECK(status IN ('completed', 'warning', 'failed')),
    processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_document_pages_doc ON document_pages(document_id, page_number);

  CREATE TABLE IF NOT EXISTS extracted_text (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_id TEXT REFERENCES document_pages(id) ON DELETE CASCADE,
    page_number INTEGER NOT NULL,
    raw_text TEXT NOT NULL,
    structured_sheets_json TEXT,
    char_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_extracted_text_doc ON extracted_text(document_id, page_number);

  CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    invoice_number TEXT,
    invoice_date TEXT,
    supplier_name TEXT,
    customer_name TEXT,
    subtotal DOUBLE PRECISION,
    tax DOUBLE PRECISION,
    total DOUBLE PRECISION,
    currency TEXT,
    extraction_status TEXT NOT NULL DEFAULT 'completed',
    extraction_confidence DOUBLE PRECISION,
    source_pages_json TEXT NOT NULL DEFAULT '[]',
    uncertain_fields_json TEXT NOT NULL DEFAULT '[]',
    raw_ai_json TEXT,
    validation_status TEXT NOT NULL DEFAULT 'pending' CHECK(validation_status IN ('passed', 'warnings', 'failed', 'pending')),
    requires_review INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_invoices_doc ON invoices(document_id);
  CREATE INDEX IF NOT EXISTS idx_invoices_number_supplier ON invoices(invoice_number, supplier_name);

  CREATE TABLE IF NOT EXISTS invoice_line_items (
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    line_index INTEGER NOT NULL,
    description TEXT,
    quantity DOUBLE PRECISION,
    unit_price DOUBLE PRECISION,
    amount DOUBLE PRECISION,
    source_page INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_line_items_invoice ON invoice_line_items(invoice_id, line_index);

  CREATE TABLE IF NOT EXISTS validation_errors (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    rule_code TEXT NOT NULL,
    severity TEXT NOT NULL CHECK(severity IN ('error', 'warning')),
    field_name TEXT NOT NULL,
    message TEXT NOT NULL,
    expected_value DOUBLE PRECISION,
    actual_value DOUBLE PRECISION,
    difference DOUBLE PRECISION,
    resolved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_validation_errors_doc ON validation_errors(document_id, resolved);

  CREATE TABLE IF NOT EXISTS verification_results (
    id TEXT PRIMARY KEY,
    comparison_type TEXT NOT NULL CHECK(comparison_type IN ('PDF_TO_PDF', 'PDF_TO_EXCEL')),
    primary_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    secondary_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    invoice_number TEXT,
    overall_status TEXT NOT NULL CHECK(overall_status IN ('matched', 'requires_review', 'mismatched')),
    comparisons_json TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_verification_created ON verification_results(created_at DESC);

  CREATE TABLE IF NOT EXISTS processing_jobs (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    job_type TEXT NOT NULL CHECK(job_type IN ('full_pipeline', 'reprocess')),
    status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'retrying')),
    attempt_count INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,
    progress_percent INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    started_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON processing_jobs(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS processing_history (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES processing_jobs(id) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('started', 'completed', 'warning', 'failed')),
    duration_ms INTEGER NOT NULL DEFAULT 0,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_history_doc ON processing_history(document_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS manual_corrections (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    corrected_by TEXT NOT NULL REFERENCES users(id),
    field_name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_corrections_doc ON manual_corrections(document_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS document_embeddings (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    chunk_text TEXT NOT NULL,
    embedding_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_embeddings_doc ON document_embeddings(document_id);

  CREATE TABLE IF NOT EXISTS app_preferences (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`;

function convertPlaceholders(sql: string): string {
  let out = '';
  let idx = 1;
  let inSingleQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingleQuote && sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      out += ch;
    } else if (ch === '?' && !inSingleQuote) {
      out += `$${idx++}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function normalizeSqliteParams(params: unknown[]): Array<string | number | null | Uint8Array> {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (typeof p === 'string' || typeof p === 'number' || p instanceof Uint8Array) return p;
    return String(p);
  });
}

function createSqliteExecutor(db: DatabaseSync): DbExecutor {
  const exec: DbExecutor = {
    isPostgres: false,
    async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      const row = db.prepare(sql).get(...normalizeSqliteParams(params));
      return row as T | undefined;
    },
    async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const rows = db.prepare(sql).all(...normalizeSqliteParams(params));
      return rows as T[];
    },
    async execute(sql: string, params: unknown[] = []): Promise<void> {
      db.prepare(sql).run(...normalizeSqliteParams(params));
    },
    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      db.exec('BEGIN');
      try {
        const res = await fn(exec);
        db.exec('COMMIT');
        return res;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
  return exec;
}

function createPgExecutor(poolOrClient: Pool | PoolClient, parentPool?: Pool): DbExecutor {
  const exec: DbExecutor = {
    isPostgres: true,
    async queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      const res = await poolOrClient.query(convertPlaceholders(sql), params);
      return res.rows[0] as T | undefined;
    },
    async queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const res = await poolOrClient.query(convertPlaceholders(sql), params);
      return res.rows as T[];
    },
    async execute(sql: string, params: unknown[] = []): Promise<void> {
      await poolOrClient.query(convertPlaceholders(sql), params);
    },
    async transaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const pool = parentPool ?? (poolOrClient as Pool);
      if (typeof (pool as Pool).connect !== 'function') {
        return fn(exec);
      }
      const client = await pool.connect();
      const txExec = createPgExecutor(client);
      await client.query('BEGIN');
      try {
        const res = await fn(txExec);
        await client.query('COMMIT');
        return res;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };
  return exec;
}

let sqliteInstance: DatabaseSync | null = null;
let pgPoolInstance: Pool | null = null;
let executorPromise: Promise<DbExecutor> | null = null;

async function initializeExecutor(): Promise<DbExecutor> {
  ensureStorageDirectories();
  const databaseUrl = process.env.DATABASE_URL?.trim();

  if (databaseUrl) {
    const isLocal =
      databaseUrl.includes('localhost') ||
      databaseUrl.includes('127.0.0.1') ||
      databaseUrl.includes('sslmode=disable');

    // Strip sslmode from URL if present so explicit ssl option controls TLS consistently
    let cleanUrl = databaseUrl;
    try {
      const parsed = new URL(databaseUrl);
      parsed.searchParams.delete('sslmode');
      cleanUrl = parsed.toString();
    } catch {
      cleanUrl = databaseUrl
        .replace(/([?&])sslmode=[^&]*&?/i, (_m, sep: string) => (sep === '?' ? '?' : '&'))
        .replace(/[?&]$/, '');
    }

    const pool = new Pool({
      connectionString: cleanUrl,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    });

    await pool.query('SELECT 1');
    await pool.query(SCHEMA_SQL);
    pgPoolInstance = pool;
    return createPgExecutor(pool, pool);
  }

  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);
  sqliteInstance = db;
  return createSqliteExecutor(db);
}

export async function getDb(): Promise<DbExecutor> {
  if (!executorPromise) {
    executorPromise = initializeExecutor().catch((err) => {
      executorPromise = null;
      throw err;
    });
  }
  return executorPromise;
}

export async function closeDb(): Promise<void> {
  executorPromise = null;
  if (sqliteInstance) {
    sqliteInstance.close();
    sqliteInstance = null;
  }
  if (pgPoolInstance) {
    await pgPoolInstance.end();
    pgPoolInstance = null;
  }
}

export async function getAppPreferences(): Promise<AppPreferences> {
  const db = await getDb();
  const row = await db.queryOne<{ value_json: string }>(
    'SELECT value_json FROM app_preferences WHERE key = ?',
    ['processing_preferences']
  );

  if (!row) {
    return { ...defaultPreferences };
  }
  try {
    return { ...defaultPreferences, ...JSON.parse(row.value_json) };
  } catch {
    return { ...defaultPreferences };
  }
}

export async function saveAppPreferences(prefs: Partial<AppPreferences>): Promise<AppPreferences> {
  const db = await getDb();
  const current = await getAppPreferences();
  const next: AppPreferences = {
    roundingTolerance:
      typeof prefs.roundingTolerance === 'number' && prefs.roundingTolerance >= 0 && prefs.roundingTolerance <= 5
        ? prefs.roundingTolerance
        : current.roundingTolerance,
    workerConcurrency:
      typeof prefs.workerConcurrency === 'number' && prefs.workerConcurrency >= 1 && prefs.workerConcurrency <= 8
        ? Math.floor(prefs.workerConcurrency)
        : current.workerConcurrency,
    maxJobAttempts:
      typeof prefs.maxJobAttempts === 'number' && prefs.maxJobAttempts >= 1 && prefs.maxJobAttempts <= 5
        ? Math.floor(prefs.maxJobAttempts)
        : current.maxJobAttempts,
    ocrLowConfidenceThreshold:
      typeof prefs.ocrLowConfidenceThreshold === 'number' &&
      prefs.ocrLowConfidenceThreshold >= 20 &&
      prefs.ocrLowConfidenceThreshold <= 95
        ? Math.floor(prefs.ocrLowConfidenceThreshold)
        : current.ocrLowConfidenceThreshold,
  };

  await db.execute(
    `INSERT INTO app_preferences (key, value_json, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = CURRENT_TIMESTAMP`,
    ['processing_preferences', JSON.stringify(next)]
  );

  return next;
}
