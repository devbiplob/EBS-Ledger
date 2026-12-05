import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { Request, Response } from 'express';
import { getAppPreferences, getDb, saveAppPreferences } from '../db/index.ts';
import {
  AuthRequest,
  hasAnyAdminUser,
  hashPassword,
  requireAuth,
  requireRole,
  signAuthToken,
  verifyPassword,
} from '../middleware/auth.ts';
import {
  computeFileSha256,
  resolveSafeStoragePath,
  sanitizeFilename,
  uploadMiddleware,
  verifyMagicBytes,
} from '../middleware/uploadSecurity.ts';
import { enqueueDocumentJob } from '../queue/jobQueue.ts';
import { isGeminiConfigured } from '../ai/geminiClient.ts';
import { validateInvoiceDeterministically } from '../validation/financialValidator.ts';
import {
  getVerificationResultById,
  listVerificationResults,
  verifyPdfToExcel,
  verifyPdfToPdf,
} from '../verification/crossVerifier.ts';
import { executeHybridSearch } from '../search/hybridSearch.ts';
import { AuthUser, UserRole } from '../../types/index.ts';

export const apiRouter = express.Router();

// 1. Health Check
apiRouter.get('/health', (_req: Request, res: Response) => {
  try {
    const db = getDb();
    db.prepare('SELECT 1').get();
    res.json({
      status: 'healthy',
      database: 'connected',
      gemini_configured: isGeminiConfigured(),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({
      status: 'unhealthy',
      error: err instanceof Error ? err.message : 'Database check failed',
    });
  }
});

// 2. Auth & Workspace Bootstrap (First-run Admin claim + Login + RBAC User Management)
apiRouter.get('/auth/status', (_req: Request, res: Response) => {
  const hasAdmin = hasAnyAdminUser();
  const envPasscodeConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim());
  res.json({
    initialized: hasAdmin,
    requires_bootstrap: !hasAdmin && !envPasscodeConfigured,
    env_passcode_mode: envPasscodeConfigured,
  });
});

apiRouter.post('/auth/bootstrap', (req: Request, res: Response) => {
  try {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (hasAnyAdminUser()) {
      res.status(409).json({
        error: 'Admin account has already been claimed. Please sign in.',
      });
      return;
    }

    const { email, full_name, password } = req.body as {
      email?: string;
      full_name?: string;
      password?: string;
    };

    if (envPasscode && password !== envPasscode) {
      res.status(403).json({
        error: 'Workspace uses a configured ADMIN_PASSCODE secret. Sign in with that passcode.',
      });
      return;
    }

    if (!email || !email.includes('@') || !password || password.length < 8) {
      res.status(400).json({
        error: 'Provide a valid email and a password of at least 8 characters.',
      });
      return;
    }

    const db = getDb();
    const id = crypto.randomUUID();
    const passwordHash = hashPassword(password);
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = (full_name || 'Workspace Administrator').trim();

    db.prepare(
      `INSERT INTO users (id, email, password_hash, full_name, role)
       VALUES (?, ?, ?, ?, 'admin')`
    ).run(id, cleanEmail, passwordHash, cleanName);

    const user = db
      .prepare('SELECT id, email, full_name, role, created_at FROM users WHERE id = ?')
      .get(id) as unknown as AuthUser;

    const token = signAuthToken(user);
    res.status(201).json({ user, token });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to initialize admin account.',
    });
  }
});

apiRouter.post('/auth/login', (req: Request, res: Response) => {
  const { email, password } = req.body as { email?: string; password?: string };
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const db = getDb();
  const cleanEmail = email.trim().toLowerCase();
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();

  // If ADMIN_PASSCODE is configured and matches, ensure/authenticate admin user
  if (envPasscode && password === envPasscode) {
    let admin = db
      .prepare("SELECT id, email, full_name, role, created_at FROM users WHERE email = ? AND role = 'admin'")
      .get(cleanEmail) as AuthUser | undefined;

    if (!admin && !hasAnyAdminUser()) {
      const id = crypto.randomUUID();
      db.prepare(
        `INSERT INTO users (id, email, password_hash, full_name, role)
         VALUES (?, ?, ?, ?, 'admin')`
      ).run(id, cleanEmail, hashPassword(envPasscode), 'Workspace Administrator');
      admin = db
        .prepare('SELECT id, email, full_name, role, created_at FROM users WHERE id = ?')
        .get(id) as unknown as AuthUser;
    }

    if (admin) {
      const token = signAuthToken(admin);
      res.json({ user: admin, token });
      return;
    }
  }

  const row = db
    .prepare('SELECT id, email, password_hash, full_name, role, created_at FROM users WHERE email = ?')
    .get(cleanEmail) as (AuthUser & { password_hash: string }) | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const user: AuthUser = {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    created_at: row.created_at,
  };
  const token = signAuthToken(user);
  res.json({ user, token });
});

apiRouter.get('/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ user: req.user });
});

apiRouter.get('/auth/users', requireAuth, requireRole(['admin']), (_req: AuthRequest, res: Response) => {
  const db = getDb();
  const users = db
    .prepare('SELECT id, email, full_name, role, created_at FROM users ORDER BY created_at DESC')
    .all();
  res.json({ users });
});

apiRouter.post('/auth/users', requireAuth, requireRole(['admin']), (req: AuthRequest, res: Response) => {
  const { email, full_name, password, role } = req.body as {
    email?: string;
    full_name?: string;
    password?: string;
    role?: UserRole;
  };
  if (!email || !email.includes('@') || !password || password.length < 8) {
    res.status(400).json({ error: 'Valid email and password (min 8 chars) required.' });
    return;
  }
  const safeRole: UserRole =
    role === 'admin' || role === 'reviewer' || role === 'viewer' ? role : 'reviewer';

  const db = getDb();
  const cleanEmail = email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (existing) {
    res.status(409).json({ error: 'A user with this email already exists.' });
    return;
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO users (id, email, password_hash, full_name, role)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, cleanEmail, hashPassword(password), (full_name || cleanEmail).trim(), safeRole);

  const user = db
    .prepare('SELECT id, email, full_name, role, created_at FROM users WHERE id = ?')
    .get(id);
  res.status(201).json({ user });
});

// 3. Dashboard Stats (100% live DB aggregation)
apiRouter.get('/dashboard/stats', requireAuth, (_req: AuthRequest, res: Response) => {
  const db = getDb();
  const counts = db
    .prepare(
      `SELECT
        COUNT(*) as total_documents,
        SUM(CASE WHEN status IN ('Completed', 'Completed with Warnings') THEN 1 ELSE 0 END) as processed_documents,
        SUM(CASE WHEN status IN ('Uploaded', 'Queued', 'Processing') THEN 1 ELSE 0 END) as pending_documents,
        SUM(CASE WHEN status = 'Failed' THEN 1 ELSE 0 END) as failed_documents,
        SUM(CASE WHEN status = 'Manual Review Required' THEN 1 ELSE 0 END) as review_required_documents,
        SUM(CASE WHEN status = 'Completed with Warnings' THEN 1 ELSE 0 END) as warning_documents
       FROM documents`
    )
    .get() as Record<string, number | null>;

  const totalInvoices = (
    db.prepare('SELECT COUNT(*) as c FROM invoices').get() as { c: number }
  ).c;
  const unresolvedErrors = (
    db.prepare('SELECT COUNT(*) as c FROM validation_errors WHERE resolved = 0').get() as { c: number }
  ).c;
  const totalVerifications = (
    db.prepare('SELECT COUNT(*) as c FROM verification_results').get() as { c: number }
  ).c;

  const avgDurRow = db
    .prepare(
      `SELECT AVG((julianday(completed_at) - julianday(started_at)) * 86400000.0) as avg_ms
       FROM processing_jobs
       WHERE status = 'completed' AND started_at IS NOT NULL AND completed_at IS NOT NULL`
    )
    .get() as { avg_ms: number | null };

  const statusBreakdown = db
    .prepare('SELECT status, COUNT(*) as count FROM documents GROUP BY status ORDER BY count DESC')
    .all() as Array<{ status: string; count: number }>;

  const typeBreakdown = db
    .prepare('SELECT file_extension as extension, COUNT(*) as count FROM documents GROUP BY file_extension ORDER BY count DESC')
    .all() as Array<{ extension: string; count: number }>;

  const recentJobs = db
    .prepare(
      `SELECT j.*, d.original_filename
       FROM processing_jobs j
       JOIN documents d ON d.id = j.document_id
       ORDER BY j.created_at DESC
       LIMIT 10`
    )
    .all();

  res.json({
    total_documents: counts.total_documents ?? 0,
    processed_documents: counts.processed_documents ?? 0,
    pending_documents: counts.pending_documents ?? 0,
    failed_documents: counts.failed_documents ?? 0,
    review_required_documents: counts.review_required_documents ?? 0,
    warning_documents: counts.warning_documents ?? 0,
    total_invoices: totalInvoices,
    unresolved_validation_errors: unresolvedErrors,
    total_verifications: totalVerifications,
    avg_processing_ms: avgDurRow.avg_ms !== null ? Math.round(avgDurRow.avg_ms) : null,
    status_breakdown: statusBreakdown,
    type_breakdown: typeBreakdown,
    recent_jobs: recentJobs,
  });
});

// 4. Document Upload (Multiple Files + Magic Bytes + SHA-256 Dedup + Background Queue)
apiRouter.post(
  '/documents/upload',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  (req: AuthRequest, res: Response) => {
    uploadMiddleware.array('files', 25)(req, res, async (uploadErr) => {
      if (uploadErr) {
        res.status(400).json({ error: uploadErr.message || 'File upload validation failed.' });
        return;
      }

      const files = req.files as Express.Multer.File[] | undefined;
      if (!files || files.length === 0) {
        res.status(400).json({ error: 'No files provided in multipart field "files".' });
        return;
      }

      const db = getDb();
      const accepted: Array<{
        document_id: string;
        job_id: string | null;
        original_filename: string;
        status: string;
        is_duplicate_file: boolean;
        duplicate_of_document_id: string | null;
      }> = [];
      const rejected: Array<{ original_filename: string; error: string }> = [];

      for (const file of files) {
        const cleanName = sanitizeFilename(file.originalname);
        const ext = path.extname(cleanName).toLowerCase();

        try {
          const magicCheck = verifyMagicBytes(file.path, ext);
          if (!magicCheck.valid) {
            fs.unlinkSync(file.path);
            rejected.push({
              original_filename: cleanName,
              error: magicCheck.reason || 'Corrupted or mismatched file content.',
            });
            continue;
          }

          const sha256 = await computeFileSha256(file.path);
          const existing = db
            .prepare('SELECT id FROM documents WHERE sha256_hash = ? ORDER BY created_at ASC LIMIT 1')
            .get(sha256) as { id: string } | undefined;

          const docId = crypto.randomUUID();
          const isDuplicate = Boolean(existing);

          db.prepare(
            `INSERT INTO documents (
              id, uploaded_by, original_filename, storage_path, mime_type, file_extension,
              file_size_bytes, sha256_hash, status, total_pages, processed_pages,
              is_duplicate_file, duplicate_of_document_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Uploaded', 0, 0, ?, ?)`
          ).run(
            docId,
            req.user!.id,
            cleanName,
            file.path,
            file.mimetype || 'application/octet-stream',
            ext,
            file.size,
            sha256,
            isDuplicate ? 1 : 0,
            existing ? existing.id : null
          );

          const jobId = enqueueDocumentJob(docId, 'full_pipeline');
          accepted.push({
            document_id: docId,
            job_id: jobId,
            original_filename: cleanName,
            status: 'Queued',
            is_duplicate_file: isDuplicate,
            duplicate_of_document_id: existing ? existing.id : null,
          });
        } catch (err) {
          if (fs.existsSync(file.path)) {
            fs.unlinkSync(file.path);
          }
          rejected.push({
            original_filename: cleanName,
            error: err instanceof Error ? err.message : 'Failed to store uploaded file.',
          });
        }
      }

      const statusCode = accepted.length > 0 ? 202 : 400;
      res.status(statusCode).json({
        accepted,
        rejected,
      });
    });
  }
);

// 5. Hybrid Document Search (MUST be placed before /documents/:id)
apiRouter.get('/documents/search', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const mode =
      req.query.mode === 'keyword' || req.query.mode === 'semantic' || req.query.mode === 'hybrid'
        ? req.query.mode
        : 'hybrid';

    const minTotal = req.query.min_total ? Number(req.query.min_total) : undefined;
    const maxTotal = req.query.max_total ? Number(req.query.max_total) : undefined;
    const minTax = req.query.min_tax ? Number(req.query.min_tax) : undefined;

    const searchResult = await executeHybridSearch({
      q,
      mode,
      invoice_number: typeof req.query.invoice_number === 'string' ? req.query.invoice_number : undefined,
      supplier_name: typeof req.query.supplier_name === 'string' ? req.query.supplier_name : undefined,
      customer_name: typeof req.query.customer_name === 'string' ? req.query.customer_name : undefined,
      currency: typeof req.query.currency === 'string' ? req.query.currency : undefined,
      document_type: typeof req.query.document_type === 'string' ? req.query.document_type : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      min_total: Number.isFinite(minTotal) ? minTotal : undefined,
      max_total: Number.isFinite(maxTotal) ? maxTotal : undefined,
      min_tax: Number.isFinite(minTax) ? minTax : undefined,
      date_from: typeof req.query.date_from === 'string' ? req.query.date_from : undefined,
      date_to: typeof req.query.date_to === 'string' ? req.query.date_to : undefined,
      excel_mismatch_only: req.query.excel_mismatch_only === 'true',
    });

    res.json(searchResult);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Search failed.',
    });
  }
});

// 6. List Documents
apiRouter.get('/documents', requireAuth, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const ext = typeof req.query.ext === 'string' ? req.query.ext : '';

  const conditions: string[] = [];
  const params: string[] = [];

  if (status) {
    conditions.push('d.status = ?');
    params.push(status);
  }
  if (ext) {
    conditions.push('LOWER(d.file_extension) = ?');
    params.push(ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const docs = db
    .prepare(
      `SELECT d.*,
        i.id as invoice_id,
        i.invoice_number,
        i.supplier_name,
        i.total,
        i.currency,
        i.validation_status,
        i.requires_review
       FROM documents d
       LEFT JOIN invoices i ON i.document_id = d.id
       ${whereSql}
       ORDER BY d.created_at DESC
       LIMIT 200`
    )
    .all(...params);

  res.json({ documents: docs });
});

// 7. Get Document Metadata
apiRouter.get('/documents/:id', requireAuth, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  res.json({ document: doc });
});

// 8. Get Document Processing Status
apiRouter.get('/documents/:id/status', requireAuth, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const doc = db
    .prepare(
      'SELECT id, original_filename, status, total_pages, processed_pages, error_summary, updated_at FROM documents WHERE id = ?'
    )
    .get(req.params.id);

  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }

  const latestJob = db
    .prepare('SELECT * FROM processing_jobs WHERE document_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(req.params.id);

  res.json({ document: doc, job: latestJob ?? null });
});

// 9. Get Full Document Extracted Result, Pages, Validation Errors & Audit Trail
apiRouter.get('/documents/:id/result', requireAuth, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }

  const invRow = db
    .prepare('SELECT * FROM invoices WHERE document_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(req.params.id) as Record<string, unknown> | undefined;

  let invoice = null;
  if (invRow) {
    const lineItems = db
      .prepare('SELECT * FROM invoice_line_items WHERE invoice_id = ? ORDER BY line_index ASC')
      .all(invRow.id as string);

    invoice = {
      id: invRow.id,
      document_id: invRow.document_id,
      invoice_number: invRow.invoice_number,
      invoice_date: invRow.invoice_date,
      supplier_name: invRow.supplier_name,
      customer_name: invRow.customer_name,
      subtotal: invRow.subtotal,
      tax: invRow.tax,
      total: invRow.total,
      currency: invRow.currency,
      extraction_status: invRow.extraction_status,
      extraction_confidence: invRow.extraction_confidence,
      source_pages: JSON.parse(String(invRow.source_pages_json || '[]')),
      uncertain_fields: JSON.parse(String(invRow.uncertain_fields_json || '[]')),
      raw_ai_json: invRow.raw_ai_json ? JSON.parse(String(invRow.raw_ai_json)) : null,
      validation_status: invRow.validation_status,
      requires_review: Boolean(invRow.requires_review),
      line_items: lineItems,
      created_at: invRow.created_at,
      updated_at: invRow.updated_at,
    };
  }

  const pages = db
    .prepare(
      `SELECT dp.*, et.raw_text, et.structured_sheets_json, et.char_count
       FROM document_pages dp
       LEFT JOIN extracted_text et ON et.page_id = dp.id
       WHERE dp.document_id = ?
       ORDER BY dp.page_number ASC
       LIMIT 100`
    )
    .all(req.params.id);

  const validationErrors = db
    .prepare('SELECT * FROM validation_errors WHERE document_id = ? ORDER BY created_at DESC')
    .all(req.params.id);

  const corrections = db
    .prepare(
      `SELECT mc.*, u.email as corrected_by_email
       FROM manual_corrections mc
       LEFT JOIN users u ON u.id = mc.corrected_by
       WHERE mc.document_id = ?
       ORDER BY mc.created_at DESC`
    )
    .all(req.params.id);

  const history = db
    .prepare('SELECT * FROM processing_history WHERE document_id = ? ORDER BY created_at ASC')
    .all(req.params.id);

  res.json({
    document: doc,
    invoice,
    pages,
    validation_errors: validationErrors,
    manual_corrections: corrections,
    processing_history: history,
  });
});

// 10. Manual Correction (Audit Trail + Re-run Deterministic Validation)
apiRouter.patch(
  '/documents/:id/correction',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  (req: AuthRequest, res: Response) => {
    const db = getDb();
    const documentId = req.params.id;
    const invRow = db
      .prepare('SELECT * FROM invoices WHERE document_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(documentId) as Record<string, unknown> | undefined;

    if (!invRow) {
      res.status(404).json({ error: 'No invoice record found for this document.' });
      return;
    }

    const body = req.body as {
      invoice_number?: string | null;
      invoice_date?: string | null;
      supplier_name?: string | null;
      customer_name?: string | null;
      subtotal?: number | null;
      tax?: number | null;
      total?: number | null;
      currency?: string | null;
      reason?: string;
      line_items?: Array<{
        description: string | null;
        quantity: number | null;
        unit_price: number | null;
        amount: number | null;
        source_page?: number | null;
      }>;
    };

    const editableFields = [
      'invoice_number',
      'invoice_date',
      'supplier_name',
      'customer_name',
      'subtotal',
      'tax',
      'total',
      'currency',
    ] as const;

    const invoiceId = String(invRow.id);
    const reason = body.reason?.trim() || 'Manual verification adjustment';

    for (const field of editableFields) {
      if (field in body) {
        const oldVal = invRow[field] !== null && invRow[field] !== undefined ? String(invRow[field]) : null;
        const rawNew = body[field];
        const newVal = rawNew !== null && rawNew !== undefined && String(rawNew).trim() !== ''
          ? String(rawNew).trim()
          : null;

        if (oldVal !== newVal) {
          db.prepare(
            `INSERT INTO manual_corrections (id, document_id, invoice_id, corrected_by, field_name, old_value, new_value, reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(crypto.randomUUID(), documentId, invoiceId, req.user!.id, field, oldVal, newVal, reason);
        }
      }
    }

    const updatedInvoiceNumber =
      'invoice_number' in body ? body.invoice_number ?? null : (invRow.invoice_number as string | null);
    const updatedInvoiceDate =
      'invoice_date' in body ? body.invoice_date ?? null : (invRow.invoice_date as string | null);
    const updatedSupplier =
      'supplier_name' in body ? body.supplier_name ?? null : (invRow.supplier_name as string | null);
    const updatedCustomer =
      'customer_name' in body ? body.customer_name ?? null : (invRow.customer_name as string | null);
    const updatedSubtotal =
      'subtotal' in body
        ? body.subtotal !== null && body.subtotal !== undefined
          ? Number(body.subtotal)
          : null
        : (invRow.subtotal as number | null);
    const updatedTax =
      'tax' in body
        ? body.tax !== null && body.tax !== undefined
          ? Number(body.tax)
          : null
        : (invRow.tax as number | null);
    const updatedTotal =
      'total' in body
        ? body.total !== null && body.total !== undefined
          ? Number(body.total)
          : null
        : (invRow.total as number | null);
    const updatedCurrency =
      'currency' in body
        ? body.currency
          ? String(body.currency).toUpperCase()
          : null
        : (invRow.currency as string | null);

    db.prepare(
      `UPDATE invoices
       SET invoice_number = ?, invoice_date = ?, supplier_name = ?, customer_name = ?,
           subtotal = ?, tax = ?, total = ?, currency = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      updatedInvoiceNumber,
      updatedInvoiceDate,
      updatedSupplier,
      updatedCustomer,
      updatedSubtotal,
      updatedTax,
      updatedTotal,
      updatedCurrency,
      invoiceId
    );

    if (Array.isArray(body.line_items)) {
      db.prepare('DELETE FROM invoice_line_items WHERE invoice_id = ?').run(invoiceId);
      body.line_items.forEach((li, idx) => {
        db.prepare(
          `INSERT INTO invoice_line_items (id, invoice_id, line_index, description, quantity, unit_price, amount, source_page)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          invoiceId,
          idx,
          li.description ?? null,
          li.quantity !== null && li.quantity !== undefined ? Number(li.quantity) : null,
          li.unit_price !== null && li.unit_price !== undefined ? Number(li.unit_price) : null,
          li.amount !== null && li.amount !== undefined ? Number(li.amount) : null,
          li.source_page ?? null
        );
      });
      db.prepare(
        `INSERT INTO manual_corrections (id, document_id, invoice_id, corrected_by, field_name, old_value, new_value, reason)
         VALUES (?, ?, ?, ?, 'line_items', 'previous_items', ?, ?)`
      ).run(
        crypto.randomUUID(),
        documentId,
        invoiceId,
        req.user!.id,
        `${body.line_items.length} line item(s) updated`,
        reason
      );
    }

    const currentLineItems = db
      .prepare('SELECT * FROM invoice_line_items WHERE invoice_id = ? ORDER BY line_index ASC')
      .all(invoiceId) as Array<{
      line_index: number;
      description: string | null;
      quantity: number | null;
      unit_price: number | null;
      amount: number | null;
      source_page: number | null;
    }>;

    // Mark prior validation errors resolved and re-validate
    db.prepare('DELETE FROM validation_errors WHERE invoice_id = ?').run(invoiceId);

    const prefs = getAppPreferences();
    const validation = validateInvoiceDeterministically({
      documentId,
      invoiceId,
      invoice_number: updatedInvoiceNumber,
      invoice_date: updatedInvoiceDate,
      supplier_name: updatedSupplier,
      customer_name: updatedCustomer,
      subtotal: updatedSubtotal,
      tax: updatedTax,
      total: updatedTotal,
      currency: updatedCurrency,
      line_items: currentLineItems,
      roundingTolerance: prefs.roundingTolerance,
    });

    for (const err of validation.errors) {
      db.prepare(
        `INSERT INTO validation_errors (
          id, document_id, invoice_id, rule_code, severity, field_name, message,
          expected_value, actual_value, difference, resolved
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      ).run(
        err.id,
        err.document_id,
        err.invoice_id,
        err.rule_code,
        err.severity,
        err.field_name,
        err.message,
        err.expected_value,
        err.actual_value,
        err.difference
      );
    }

    db.prepare(
      `UPDATE invoices SET validation_status = ?, requires_review = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(validation.validationStatus, validation.requiresManualReview ? 1 : 0, invoiceId);

    const newDocStatus =
      validation.validationStatus === 'failed'
        ? 'Manual Review Required'
        : validation.validationStatus === 'warnings'
        ? 'Completed with Warnings'
        : 'Completed';

    db.prepare("UPDATE documents SET status = ?, updated_at = datetime('now') WHERE id = ?").run(
      newDocStatus,
      documentId
    );

    res.json({
      validation_status: validation.validationStatus,
      requires_review: validation.requiresManualReview,
      document_status: newDocStatus,
      validation_errors: validation.errors,
    });
  }
);

// 11. Reprocess Document
apiRouter.post(
  '/documents/:id/reprocess',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  (req: AuthRequest, res: Response) => {
    const db = getDb();
    const doc = db.prepare('SELECT id FROM documents WHERE id = ?').get(req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const jobId = enqueueDocumentJob(req.params.id, 'reprocess');
    res.status(202).json({
      document_id: req.params.id,
      job_id: jobId,
      status: 'Queued',
    });
  }
);

// 11b. Delete Document (Cascades DB records + safely removes file from disk)
apiRouter.delete(
  '/documents/:id',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  (req: AuthRequest, res: Response) => {
    const db = getDb();
    const doc = db
      .prepare('SELECT id, storage_path, original_filename FROM documents WHERE id = ?')
      .get(req.params.id) as
      | { id: string; storage_path: string; original_filename: string }
      | undefined;

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    try {
      db.prepare('UPDATE documents SET duplicate_of_document_id = NULL WHERE duplicate_of_document_id = ?').run(
        doc.id
      );
      db.prepare('DELETE FROM documents WHERE id = ?').run(doc.id);

      const remainingSamePath = db
        .prepare('SELECT COUNT(*) as c FROM documents WHERE storage_path = ?')
        .get(doc.storage_path) as { c: number };

      if (remainingSamePath.c === 0 && doc.storage_path) {
        try {
          const safePath = resolveSafeStoragePath(doc.storage_path);
          if (fs.existsSync(safePath)) {
            fs.unlinkSync(safePath);
          }
        } catch {
          // Ignore already-removed or external test fixture paths
        }
      }

      res.json({
        deleted: true,
        document_id: doc.id,
        original_filename: doc.original_filename,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete document.',
      });
    }
  }
);

// 12. Cross-Document Verification Endpoints
apiRouter.post(
  '/verification/pdf-pdf',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  (req: AuthRequest, res: Response) => {
    try {
      const { document_ids } = req.body as { document_ids?: string[] };
      if (!Array.isArray(document_ids) || document_ids.length < 2) {
        res.status(400).json({ error: 'Provide at least 2 document_ids for PDF-to-PDF comparison.' });
        return;
      }
      const report = verifyPdfToPdf(document_ids);
      res.status(201).json({ verification: report });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'PDF-to-PDF verification failed.',
      });
    }
  }
);

apiRouter.post(
  '/verification/pdf-excel',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  (req: AuthRequest, res: Response) => {
    try {
      const { pdf_document_ids, excel_document_id } = req.body as {
        pdf_document_ids?: string[];
        excel_document_id?: string;
      };
      if (!Array.isArray(pdf_document_ids) || pdf_document_ids.length === 0 || !excel_document_id) {
        res.status(400).json({
          error: 'Provide pdf_document_ids (array) and excel_document_id.',
        });
        return;
      }
      const report = verifyPdfToExcel(pdf_document_ids, excel_document_id);
      res.status(201).json({ verification: report });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'PDF-to-Excel verification failed.',
      });
    }
  }
);

apiRouter.get('/verification', requireAuth, (_req: AuthRequest, res: Response) => {
  const reports = listVerificationResults();
  res.json({ verifications: reports });
});

apiRouter.get('/verification/:id', requireAuth, (req: AuthRequest, res: Response) => {
  const report = getVerificationResultById(req.params.id);
  if (!report) {
    res.status(404).json({ error: 'Verification report not found.' });
    return;
  }
  res.json({ verification: report });
});

// 13. Validation Errors List
apiRouter.get('/validation/errors', requireAuth, (req: AuthRequest, res: Response) => {
  const db = getDb();
  const onlyUnresolved = req.query.unresolved === 'true';
  const severity = typeof req.query.severity === 'string' ? req.query.severity : '';

  const conditions: string[] = [];
  const params: string[] = [];
  if (onlyUnresolved) {
    conditions.push('ve.resolved = 0');
  }
  if (severity === 'error' || severity === 'warning') {
    conditions.push('ve.severity = ?');
    params.push(severity);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const errors = db
    .prepare(
      `SELECT ve.*, d.original_filename, i.invoice_number, i.supplier_name, i.total, i.currency
       FROM validation_errors ve
       JOIN documents d ON d.id = ve.document_id
       JOIN invoices i ON i.id = ve.invoice_id
       ${whereSql}
       ORDER BY ve.created_at DESC
       LIMIT 200`
    )
    .all(...params);

  res.json({ errors });
});

// 14. Background Processing Jobs List
apiRouter.get('/jobs', requireAuth, (_req: AuthRequest, res: Response) => {
  const db = getDb();
  const jobs = db
    .prepare(
      `SELECT j.*, d.original_filename, d.file_extension, d.total_pages, d.processed_pages
       FROM processing_jobs j
       JOIN documents d ON d.id = j.document_id
       ORDER BY j.created_at DESC
       LIMIT 150`
    )
    .all();
  res.json({ jobs });
});

// 15. Settings & Processing Preferences (Never exposes API secrets)
apiRouter.get('/settings', requireAuth, (_req: AuthRequest, res: Response) => {
  res.json({
    preferences: getAppPreferences(),
    gemini_configured: isGeminiConfigured(),
    supported_formats: ['PDF', 'JPG', 'JPEG', 'PNG', 'TIFF', 'XLSX', 'XLS', 'CSV'],
    max_file_size_mb: 100,
  });
});

apiRouter.patch(
  '/settings',
  requireAuth,
  requireRole(['admin']),
  (req: AuthRequest, res: Response) => {
    const saved = saveAppPreferences(req.body);
    res.json({ preferences: saved });
  }
);
