import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { NextFunction, Request, Response } from 'express';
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

const asyncHandler =
  (fn: (req: AuthRequest, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req as AuthRequest, res, next)).catch(next);
  };

function parseDbTimestampMs(raw: unknown): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const iso = s.includes('T') || s.includes('+') || s.endsWith('Z') ? s : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

// 0. Lightweight Keep-Alive Ping (for uptime monitors / cold-start prevention)
apiRouter.get('/ping', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ status: 'awake', timestamp: new Date().toISOString() });
});

// 1. Health Check
apiRouter.get('/health', async (_req: Request, res: Response) => {
  try {
    const db = await getDb();
    await db.queryOne('SELECT 1 as ok');
    res.json({
      status: 'healthy',
      database: 'connected',
      database_engine: db.isPostgres ? 'postgresql' : 'sqlite',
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
apiRouter.get(
  '/auth/status',
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const hasAdmin = await hasAnyAdminUser();
    const envPasscodeConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim());
    res.json({
      initialized: hasAdmin,
      requires_bootstrap: !hasAdmin && !envPasscodeConfigured,
      env_passcode_mode: envPasscodeConfigured,
    });
  })
);

apiRouter.post(
  '/auth/bootstrap',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    try {
      const envPasscode = process.env.ADMIN_PASSCODE?.trim();
      if (await hasAnyAdminUser()) {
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

      const db = await getDb();
      const id = crypto.randomUUID();
      const passwordHash = hashPassword(password);
      const cleanEmail = email.trim().toLowerCase();
      const cleanName = (full_name || 'Workspace Administrator').trim();

      await db.execute(
        `INSERT INTO users (id, email, password_hash, full_name, role)
         VALUES (?, ?, ?, ?, 'admin')`,
        [id, cleanEmail, passwordHash, cleanName]
      );

      const user = (await db.queryOne<AuthUser>(
        'SELECT id, email, full_name, role, created_at FROM users WHERE id = ?',
        [id]
      ))!;

      const token = signAuthToken(user);
      res.status(201).json({ user, token });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to initialize admin account.',
      });
    }
  })
);

apiRouter.post(
  '/auth/login',
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { email, password } = req.body as { email?: string; password?: string };
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const db = await getDb();
    const cleanEmail = email.trim().toLowerCase();
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();

    // If ADMIN_PASSCODE is configured and matches, ensure/authenticate admin user
    if (envPasscode && password === envPasscode) {
      let admin = await db.queryOne<AuthUser>(
        "SELECT id, email, full_name, role, created_at FROM users WHERE email = ? AND role = 'admin'",
        [cleanEmail]
      );

      if (!admin && !(await hasAnyAdminUser())) {
        const id = crypto.randomUUID();
        await db.execute(
          `INSERT INTO users (id, email, password_hash, full_name, role)
           VALUES (?, ?, ?, ?, 'admin')`,
          [id, cleanEmail, hashPassword(envPasscode), 'Workspace Administrator']
        );
        admin = await db.queryOne<AuthUser>(
          'SELECT id, email, full_name, role, created_at FROM users WHERE id = ?',
          [id]
        );
      }

      if (admin) {
        const token = signAuthToken(admin);
        res.json({ user: admin, token });
        return;
      }
    }

    const row = await db.queryOne<AuthUser & { password_hash: string }>(
      'SELECT id, email, password_hash, full_name, role, created_at FROM users WHERE email = ?',
      [cleanEmail]
    );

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
  })
);

apiRouter.get('/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ user: req.user });
});

apiRouter.get(
  '/auth/users',
  requireAuth,
  requireRole(['admin']),
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const db = await getDb();
    const users = await db.queryAll<AuthUser>(
      'SELECT id, email, full_name, role, created_at FROM users ORDER BY created_at DESC'
    );
    res.json({ users });
  })
);

apiRouter.post(
  '/auth/users',
  requireAuth,
  requireRole(['admin']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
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

    const db = await getDb();
    const cleanEmail = email.trim().toLowerCase();
    const existing = await db.queryOne<{ id: string }>('SELECT id FROM users WHERE email = ?', [cleanEmail]);
    if (existing) {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }

    const id = crypto.randomUUID();
    await db.execute(
      `INSERT INTO users (id, email, password_hash, full_name, role)
       VALUES (?, ?, ?, ?, ?)`,
      [id, cleanEmail, hashPassword(password), (full_name || cleanEmail).trim(), safeRole]
    );

    const user = await db.queryOne<AuthUser>(
      'SELECT id, email, full_name, role, created_at FROM users WHERE id = ?',
      [id]
    );
    res.status(201).json({ user });
  })
);

apiRouter.get(
  '/auth/users/:id/credentials',
  requireAuth,
  requireRole(['admin']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const db = await getDb();
    const target = await db.queryOne<{ id: string; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE id = ?',
      [id]
    );
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const demoEmail = process.env.DEMO_USER_EMAIL?.trim().toLowerCase();
    const demoPassword = process.env.DEMO_USER_PASSWORD?.trim();
    if (
      demoEmail &&
      demoPassword &&
      target.email.toLowerCase() === demoEmail &&
      verifyPassword(demoPassword, target.password_hash)
    ) {
      res.json({ revealable: true, email: target.email, password: demoPassword });
      return;
    }

    res.json({ revealable: false, email: target.email, password: null });
  })
);

apiRouter.patch(
  '/auth/users/:id/password',
  requireAuth,
  requireRole(['admin']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    const { password } = req.body as { password?: string };
    if (!password || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }

    const db = await getDb();
    const target = await db.queryOne<{ id: string; email: string }>(
      'SELECT id, email FROM users WHERE id = ?',
      [id]
    );
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    await db.execute('UPDATE users SET password_hash = ? WHERE id = ?', [
      hashPassword(password),
      id,
    ]);
    res.json({ updated: true, id: target.id, email: target.email });
  })
);

apiRouter.delete(
  '/auth/users/:id',
  requireAuth,
  requireRole(['admin']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const { id } = req.params;
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (id === req.user.id) {
      res.status(400).json({ error: 'You cannot delete your own active admin account.' });
      return;
    }

    const db = await getDb();
    const target = await db.queryOne<{ id: string; email: string }>(
      'SELECT id, email FROM users WHERE id = ?',
      [id]
    );
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const actingAdminId = req.user.id;
    await db.transaction(async (tx) => {
      await tx.execute('UPDATE documents SET uploaded_by = ? WHERE uploaded_by = ?', [actingAdminId, id]);
      await tx.execute('UPDATE manual_corrections SET corrected_by = ? WHERE corrected_by = ?', [
        actingAdminId,
        id,
      ]);
      await tx.execute('DELETE FROM users WHERE id = ?', [id]);
    });

    res.json({ deleted: true, id, email: target.email });
  })
);

// 3. Dashboard Stats (100% live DB aggregation)
apiRouter.get(
  '/dashboard/stats',
  requireAuth,
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const db = await getDb();
    const counts = await db.queryOne<Record<string, string | number | null>>(
      `SELECT
        COUNT(*) as total_documents,
        SUM(CASE WHEN status IN ('Completed', 'Completed with Warnings') THEN 1 ELSE 0 END) as processed_documents,
        SUM(CASE WHEN status IN ('Uploaded', 'Queued', 'Processing') THEN 1 ELSE 0 END) as pending_documents,
        SUM(CASE WHEN status = 'Failed' THEN 1 ELSE 0 END) as failed_documents,
        SUM(CASE WHEN status = 'Manual Review Required' THEN 1 ELSE 0 END) as review_required_documents,
        SUM(CASE WHEN status = 'Completed with Warnings' THEN 1 ELSE 0 END) as warning_documents
       FROM documents`
    );

    const totalInvoicesRow = await db.queryOne<{ c: string | number }>('SELECT COUNT(*) as c FROM invoices');
    const unresolvedErrorsRow = await db.queryOne<{ c: string | number }>(
      'SELECT COUNT(*) as c FROM validation_errors WHERE resolved = 0'
    );
    const totalVerificationsRow = await db.queryOne<{ c: string | number }>(
      'SELECT COUNT(*) as c FROM verification_results'
    );

    const completedJobTimes = await db.queryAll<{ started_at: string | null; completed_at: string | null }>(
      `SELECT started_at, completed_at
       FROM processing_jobs
       WHERE status = 'completed' AND started_at IS NOT NULL AND completed_at IS NOT NULL
       ORDER BY completed_at DESC
       LIMIT 200`
    );

    const durationsMs = completedJobTimes
      .map((r) => {
        const s = parseDbTimestampMs(r.started_at);
        const c = parseDbTimestampMs(r.completed_at);
        return s !== null && c !== null && c >= s ? c - s : null;
      })
      .filter((v): v is number => v !== null);

    const avgProcessingMs =
      durationsMs.length > 0
        ? Math.round(durationsMs.reduce((a, b) => a + b, 0) / durationsMs.length)
        : null;

    const statusRows = await db.queryAll<{ status: string; count: string | number }>(
      'SELECT status, COUNT(*) as count FROM documents GROUP BY status ORDER BY count DESC'
    );
    const statusBreakdown = statusRows.map((r) => ({ status: r.status, count: Number(r.count) }));

    const typeRows = await db.queryAll<{ extension: string; count: string | number }>(
      'SELECT file_extension as extension, COUNT(*) as count FROM documents GROUP BY file_extension ORDER BY count DESC'
    );
    const typeBreakdown = typeRows.map((r) => ({ extension: r.extension, count: Number(r.count) }));

    const recentJobs = await db.queryAll(
      `SELECT j.*, d.original_filename
       FROM processing_jobs j
       JOIN documents d ON d.id = j.document_id
       ORDER BY j.created_at DESC
       LIMIT 10`
    );

    res.json({
      total_documents: Number(counts?.total_documents ?? 0),
      processed_documents: Number(counts?.processed_documents ?? 0),
      pending_documents: Number(counts?.pending_documents ?? 0),
      failed_documents: Number(counts?.failed_documents ?? 0),
      review_required_documents: Number(counts?.review_required_documents ?? 0),
      warning_documents: Number(counts?.warning_documents ?? 0),
      total_invoices: Number(totalInvoicesRow?.c ?? 0),
      unresolved_validation_errors: Number(unresolvedErrorsRow?.c ?? 0),
      total_verifications: Number(totalVerificationsRow?.c ?? 0),
      avg_processing_ms: avgProcessingMs,
      status_breakdown: statusBreakdown,
      type_breakdown: typeBreakdown,
      recent_jobs: recentJobs,
    });
  })
);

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

      const db = await getDb();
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
          const existing = await db.queryOne<{ id: string }>(
            'SELECT id FROM documents WHERE sha256_hash = ? ORDER BY created_at ASC LIMIT 1',
            [sha256]
          );

          const docId = crypto.randomUUID();
          const isDuplicate = Boolean(existing);

          await db.execute(
            `INSERT INTO documents (
              id, uploaded_by, original_filename, storage_path, mime_type, file_extension,
              file_size_bytes, sha256_hash, status, total_pages, processed_pages,
              is_duplicate_file, duplicate_of_document_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Uploaded', 0, 0, ?, ?)`,
            [
              docId,
              req.user!.id,
              cleanName,
              file.path,
              file.mimetype || 'application/octet-stream',
              ext,
              file.size,
              sha256,
              isDuplicate ? 1 : 0,
              existing ? existing.id : null,
            ]
          );

          const jobId = await enqueueDocumentJob(docId, 'full_pipeline');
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
      const rejectionSummary =
        accepted.length === 0 && rejected.length > 0
          ? rejected.map((r) => `${r.original_filename}: ${r.error}`).join(' | ')
          : undefined;
      res.status(statusCode).json({
        ...(rejectionSummary ? { error: rejectionSummary } : {}),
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
apiRouter.get(
  '/documents',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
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
    const docs = await db.queryAll(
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
       LIMIT 200`,
      params
    );

    res.json({ documents: docs });
  })
);

// 7. Get Document Metadata
apiRouter.get(
  '/documents/:id',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
    const doc = await db.queryOne('SELECT * FROM documents WHERE id = ?', [req.params.id]);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json({ document: doc });
  })
);

// 8. Get Document Processing Status
apiRouter.get(
  '/documents/:id/status',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
    const doc = await db.queryOne(
      'SELECT id, original_filename, status, total_pages, processed_pages, error_summary, updated_at FROM documents WHERE id = ?',
      [req.params.id]
    );

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const latestJob = await db.queryOne(
      'SELECT * FROM processing_jobs WHERE document_id = ? ORDER BY created_at DESC LIMIT 1',
      [req.params.id]
    );

    res.json({ document: doc, job: latestJob ?? null });
  })
);

// 9. Get Full Document Extracted Result, Pages, Validation Errors & Audit Trail
apiRouter.get(
  '/documents/:id/result',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
    const doc = await db.queryOne('SELECT * FROM documents WHERE id = ?', [req.params.id]);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const invRow = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM invoices WHERE document_id = ? ORDER BY created_at DESC LIMIT 1',
      [req.params.id]
    );

    let invoice = null;
    if (invRow) {
      const lineItems = await db.queryAll(
        'SELECT * FROM invoice_line_items WHERE invoice_id = ? ORDER BY line_index ASC',
        [invRow.id as string]
      );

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

    const pages = await db.queryAll(
      `SELECT dp.*, et.raw_text, et.structured_sheets_json, et.char_count
       FROM document_pages dp
       LEFT JOIN extracted_text et ON et.page_id = dp.id
       WHERE dp.document_id = ?
       ORDER BY dp.page_number ASC
       LIMIT 100`,
      [req.params.id]
    );

    const validationErrors = await db.queryAll(
      'SELECT * FROM validation_errors WHERE document_id = ? ORDER BY created_at DESC',
      [req.params.id]
    );

    const corrections = await db.queryAll(
      `SELECT mc.*, u.email as corrected_by_email
       FROM manual_corrections mc
       LEFT JOIN users u ON u.id = mc.corrected_by
       WHERE mc.document_id = ?
       ORDER BY mc.created_at DESC`,
      [req.params.id]
    );

    const history = await db.queryAll(
      'SELECT * FROM processing_history WHERE document_id = ? ORDER BY created_at ASC',
      [req.params.id]
    );

    res.json({
      document: doc,
      invoice,
      pages,
      validation_errors: validationErrors,
      manual_corrections: corrections,
      processing_history: history,
    });
  })
);

// 10. Manual Correction (Audit Trail + Re-run Deterministic Validation)
apiRouter.patch(
  '/documents/:id/correction',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
    const documentId = req.params.id;
    const invRow = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM invoices WHERE document_id = ? ORDER BY created_at DESC LIMIT 1',
      [documentId]
    );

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
        const newVal =
          rawNew !== null && rawNew !== undefined && String(rawNew).trim() !== ''
            ? String(rawNew).trim()
            : null;

        if (oldVal !== newVal) {
          await db.execute(
            `INSERT INTO manual_corrections (id, document_id, invoice_id, corrected_by, field_name, old_value, new_value, reason)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), documentId, invoiceId, req.user!.id, field, oldVal, newVal, reason]
          );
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

    await db.execute(
      `UPDATE invoices
       SET invoice_number = ?, invoice_date = ?, supplier_name = ?, customer_name = ?,
           subtotal = ?, tax = ?, total = ?, currency = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        updatedInvoiceNumber,
        updatedInvoiceDate,
        updatedSupplier,
        updatedCustomer,
        updatedSubtotal,
        updatedTax,
        updatedTotal,
        updatedCurrency,
        invoiceId,
      ]
    );

    if (Array.isArray(body.line_items)) {
      await db.execute('DELETE FROM invoice_line_items WHERE invoice_id = ?', [invoiceId]);
      for (let idx = 0; idx < body.line_items.length; idx++) {
        const li = body.line_items[idx];
        await db.execute(
          `INSERT INTO invoice_line_items (id, invoice_id, line_index, description, quantity, unit_price, amount, source_page)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            invoiceId,
            idx,
            li.description ?? null,
            li.quantity !== null && li.quantity !== undefined ? Number(li.quantity) : null,
            li.unit_price !== null && li.unit_price !== undefined ? Number(li.unit_price) : null,
            li.amount !== null && li.amount !== undefined ? Number(li.amount) : null,
            li.source_page ?? null,
          ]
        );
      }
      await db.execute(
        `INSERT INTO manual_corrections (id, document_id, invoice_id, corrected_by, field_name, old_value, new_value, reason)
         VALUES (?, ?, ?, ?, 'line_items', 'previous_items', ?, ?)`,
        [
          crypto.randomUUID(),
          documentId,
          invoiceId,
          req.user!.id,
          `${body.line_items.length} line item(s) updated`,
          reason,
        ]
      );
    }

    const currentLineItems = await db.queryAll<{
      line_index: number;
      description: string | null;
      quantity: number | null;
      unit_price: number | null;
      amount: number | null;
      source_page: number | null;
    }>('SELECT * FROM invoice_line_items WHERE invoice_id = ? ORDER BY line_index ASC', [invoiceId]);

    // Mark prior validation errors resolved and re-validate
    await db.execute('DELETE FROM validation_errors WHERE invoice_id = ?', [invoiceId]);

    const prefs = await getAppPreferences();
    const validation = await validateInvoiceDeterministically({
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
      await db.execute(
        `INSERT INTO validation_errors (
          id, document_id, invoice_id, rule_code, severity, field_name, message,
          expected_value, actual_value, difference, resolved
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [
          err.id,
          err.document_id,
          err.invoice_id,
          err.rule_code,
          err.severity,
          err.field_name,
          err.message,
          err.expected_value,
          err.actual_value,
          err.difference,
        ]
      );
    }

    await db.execute(
      `UPDATE invoices SET validation_status = ?, requires_review = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [validation.validationStatus, validation.requiresManualReview ? 1 : 0, invoiceId]
    );

    const newDocStatus =
      validation.validationStatus === 'failed'
        ? 'Manual Review Required'
        : validation.validationStatus === 'warnings'
        ? 'Completed with Warnings'
        : 'Completed';

    await db.execute('UPDATE documents SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [
      newDocStatus,
      documentId,
    ]);

    res.json({
      validation_status: validation.validationStatus,
      requires_review: validation.requiresManualReview,
      document_status: newDocStatus,
      validation_errors: validation.errors,
    });
  })
);

// 11. Reprocess Document
apiRouter.post(
  '/documents/:id/reprocess',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
    const doc = await db.queryOne('SELECT id FROM documents WHERE id = ?', [req.params.id]);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const jobId = await enqueueDocumentJob(req.params.id, 'reprocess');
    res.status(202).json({
      document_id: req.params.id,
      job_id: jobId,
      status: 'Queued',
    });
  })
);

// 11b. Delete Document (Cascades DB records + safely removes file from disk)
apiRouter.delete(
  '/documents/:id',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
    const doc = await db.queryOne<{ id: string; storage_path: string; original_filename: string }>(
      'SELECT id, storage_path, original_filename FROM documents WHERE id = ?',
      [req.params.id]
    );

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    try {
      await db.execute('UPDATE documents SET duplicate_of_document_id = NULL WHERE duplicate_of_document_id = ?', [
        doc.id,
      ]);
      await db.execute('DELETE FROM documents WHERE id = ?', [doc.id]);

      const remainingSamePath = await db.queryOne<{ c: string | number }>(
        'SELECT COUNT(*) as c FROM documents WHERE storage_path = ?',
        [doc.storage_path]
      );

      if (Number(remainingSamePath?.c ?? 0) === 0 && doc.storage_path) {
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
  })
);

// 12. Cross-Document Verification Endpoints
apiRouter.post(
  '/verification/pdf-pdf',
  requireAuth,
  requireRole(['admin', 'reviewer']),
  async (req: AuthRequest, res: Response) => {
    try {
      const { document_ids } = req.body as { document_ids?: string[] };
      if (!Array.isArray(document_ids) || document_ids.length < 2) {
        res.status(400).json({ error: 'Provide at least 2 document_ids for PDF-to-PDF comparison.' });
        return;
      }
      const report = await verifyPdfToPdf(document_ids);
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
  async (req: AuthRequest, res: Response) => {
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
      const report = await verifyPdfToExcel(pdf_document_ids, excel_document_id);
      res.status(201).json({ verification: report });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'PDF-to-Excel verification failed.',
      });
    }
  }
);

apiRouter.get(
  '/verification',
  requireAuth,
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const reports = await listVerificationResults();
    res.json({ verifications: reports });
  })
);

apiRouter.get(
  '/verification/:id',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const report = await getVerificationResultById(req.params.id);
    if (!report) {
      res.status(404).json({ error: 'Verification report not found.' });
      return;
    }
    res.json({ verification: report });
  })
);

// 13. Validation Errors List
apiRouter.get(
  '/validation/errors',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const db = await getDb();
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

    const errors = await db.queryAll(
      `SELECT ve.*, d.original_filename, i.invoice_number, i.supplier_name, i.total, i.currency
       FROM validation_errors ve
       JOIN documents d ON d.id = ve.document_id
       JOIN invoices i ON i.id = ve.invoice_id
       ${whereSql}
       ORDER BY ve.created_at DESC
       LIMIT 200`,
      params
    );

    res.json({ errors });
  })
);

// 14. Background Processing Jobs List
apiRouter.get(
  '/jobs',
  requireAuth,
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    const db = await getDb();
    const jobs = await db.queryAll(
      `SELECT j.*, d.original_filename, d.file_extension, d.total_pages, d.processed_pages
       FROM processing_jobs j
       JOIN documents d ON d.id = j.document_id
       ORDER BY j.created_at DESC
       LIMIT 150`
    );
    res.json({ jobs });
  })
);

// 15. Settings & Processing Preferences (Never exposes API secrets)
apiRouter.get(
  '/settings',
  requireAuth,
  asyncHandler(async (_req: AuthRequest, res: Response) => {
    res.json({
      preferences: await getAppPreferences(),
      gemini_configured: isGeminiConfigured(),
      supported_formats: ['PDF', 'JPG', 'JPEG', 'PNG', 'TIFF', 'XLSX', 'XLS', 'CSV'],
      max_file_size_mb: 100,
    });
  })
);

apiRouter.patch(
  '/settings',
  requireAuth,
  requireRole(['admin']),
  asyncHandler(async (req: AuthRequest, res: Response) => {
    const saved = await saveAppPreferences(req.body);
    res.json({ preferences: saved });
  })
);
