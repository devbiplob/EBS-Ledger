import crypto from 'crypto';
import fs from 'fs';
import { getAppPreferences, getDb } from '../db/index.ts';
import { processPdfFile } from '../pipelines/pdfPipeline.ts';
import { processImageFile } from '../pipelines/ocrPipeline.ts';
import { processCsvFile, processExcelFile } from '../pipelines/spreadsheetPipeline.ts';
import { extractInvoiceWithGemini, ExtractedInvoiceOutput } from '../ai/geminiExtractor.ts';
import { chunkTextForEmbedding, generateEmbeddingVector } from '../ai/embeddings.ts';
import { isGeminiConfigured } from '../ai/geminiClient.ts';
import { validateInvoiceDeterministically } from '../validation/financialValidator.ts';
import { DocumentStatus } from '../../types/index.ts';

interface QueuedJobItem {
  jobId: string;
  documentId: string;
  jobType: 'full_pipeline' | 'reprocess';
}

const pendingQueue: QueuedJobItem[] = [];
let activeWorkers = 0;

async function logStage(
  documentId: string,
  jobId: string,
  stage: string,
  status: 'started' | 'completed' | 'warning' | 'failed',
  durationMs: number,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO processing_history (id, document_id, job_id, stage, status, duration_ms, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [crypto.randomUUID(), documentId, jobId, stage, status, durationMs, JSON.stringify(metadata)]
  );
}

export async function enqueueDocumentJob(
  documentId: string,
  jobType: 'full_pipeline' | 'reprocess' = 'full_pipeline'
): Promise<string> {
  const db = await getDb();
  const prefs = await getAppPreferences();
  const jobId = crypto.randomUUID();

  await db.execute(
    `INSERT INTO processing_jobs (id, document_id, job_type, status, attempt_count, max_attempts, progress_percent)
     VALUES (?, ?, ?, 'queued', 0, ?, 0)`,
    [jobId, documentId, jobType, prefs.maxJobAttempts]
  );

  await db.execute(
    `UPDATE documents SET status = 'Queued', error_summary = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [documentId]
  );

  pendingQueue.push({ jobId, documentId, jobType });
  setImmediate(() => {
    void pumpQueue();
  });

  return jobId;
}

async function pumpQueue(): Promise<void> {
  const concurrency = (await getAppPreferences()).workerConcurrency;
  while (activeWorkers < concurrency && pendingQueue.length > 0) {
    const nextItem = pendingQueue.shift();
    if (!nextItem) break;
    activeWorkers++;
    void executeJob(nextItem).finally(() => {
      activeWorkers--;
      void pumpQueue();
    });
  }
}

export async function resumeInterruptedJobs(): Promise<void> {
  const db = await getDb();
  const stuckDocs = await db.queryAll<{ id: string; storage_path: string }>(
    `SELECT id, storage_path FROM documents WHERE status IN ('Uploaded', 'Queued', 'Processing')`
  );

  for (const doc of stuckDocs) {
    await db.execute(
      `UPDATE processing_jobs
       SET status = 'failed', error_message = 'Interrupted by server restart.', completed_at = CURRENT_TIMESTAMP
       WHERE document_id = ? AND status IN ('queued', 'running', 'retrying')`,
      [doc.id]
    );

    if (doc.storage_path && fs.existsSync(doc.storage_path)) {
      await enqueueDocumentJob(doc.id, 'reprocess');
    } else {
      await db.execute(
        `UPDATE documents
         SET status = 'Failed',
             error_summary = 'Source file missing from ephemeral disk after server restart. Please re-upload.',
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [doc.id]
      );
    }
  }
}

async function executeJob(item: QueuedJobItem): Promise<void> {
  const db = await getDb();
  const stageStart = Date.now();
  let attempt = 1;
  let maxAttempts = 3;

  try {
    const prefs = await getAppPreferences();
    const doc = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM documents WHERE id = ?',
      [item.documentId]
    );

    if (!doc) return;

    const jobRow = await db.queryOne<{ attempt_count: number; max_attempts: number }>(
      'SELECT attempt_count, max_attempts FROM processing_jobs WHERE id = ?',
      [item.jobId]
    );

    attempt = Number(jobRow?.attempt_count ?? 0) + 1;
    maxAttempts = Number(jobRow?.max_attempts ?? prefs.maxJobAttempts);

    await db.execute(
      `UPDATE processing_jobs
       SET status = 'running', attempt_count = ?, started_at = COALESCE(started_at, ?), progress_percent = 5
       WHERE id = ?`,
      [attempt, new Date().toISOString(), item.jobId]
    );

    await db.execute(
      `UPDATE documents SET status = 'Processing', processed_pages = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [item.documentId]
    );

    // Clear previous derived extraction records on reprocess
    await db.execute('DELETE FROM document_pages WHERE document_id = ?', [item.documentId]);
    await db.execute('DELETE FROM extracted_text WHERE document_id = ?', [item.documentId]);
    await db.execute('DELETE FROM validation_errors WHERE document_id = ?', [item.documentId]);
    await db.execute('DELETE FROM invoices WHERE document_id = ?', [item.documentId]);
    await db.execute('DELETE FROM document_embeddings WHERE document_id = ?', [item.documentId]);

    const ext = String(doc.file_extension).toLowerCase();
    const storagePath = String(doc.storage_path);
    const filename = String(doc.original_filename);

    await logStage(item.documentId, item.jobId, 'document_parsing', 'started', 0, { ext, attempt });

    const pageTexts: Array<{ pageNumber: number; text: string }> = [];
    let hasPageWarnings = false;
    let avgOcrConfidence: number | null = null;
    const ocrConfidences: number[] = [];

    if (ext === '.pdf') {
      let writeChain = Promise.resolve();
      const pdfResult = await processPdfFile(
        storagePath,
        prefs.ocrLowConfidenceThreshold,
        (totalPages) => {
          writeChain = writeChain.then(() =>
            db.execute(
              'UPDATE documents SET total_pages = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
              [totalPages, item.documentId]
            )
          );
        },
        (page, totalPages) => {
          pageTexts.push({ pageNumber: page.pageNumber, text: page.text });
          if (page.ocrConfidence !== null) ocrConfidences.push(page.ocrConfidence);
          if (page.status !== 'completed') hasPageWarnings = true;

          writeChain = writeChain.then(async () => {
            const pageId = crypto.randomUUID();
            await db.execute(
              `INSERT INTO document_pages (id, document_id, page_number, source_type, ocr_confidence, status)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [pageId, item.documentId, page.pageNumber, page.sourceType, page.ocrConfidence, page.status]
            );

            await db.execute(
              `INSERT INTO extracted_text (id, document_id, page_id, page_number, raw_text, char_count)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [
                crypto.randomUUID(),
                item.documentId,
                pageId,
                page.pageNumber,
                page.text,
                page.text.length,
              ]
            );

            if (page.pageNumber === totalPages || page.pageNumber % 5 === 0 || totalPages <= 25) {
              const pct = Math.min(60, 10 + Math.round((page.pageNumber / Math.max(1, totalPages)) * 50));
              await db.execute(
                'UPDATE documents SET processed_pages = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
                [page.pageNumber, item.documentId]
              );
              await db.execute('UPDATE processing_jobs SET progress_percent = ? WHERE id = ?', [
                pct,
                item.jobId,
              ]);
            }
          });
        }
      );
      await writeChain;
      if (pdfResult.totalPages === 0) {
        throw new Error('PDF contains 0 readable pages.');
      }
    } else if (['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff'].includes(ext)) {
      let writeChain = Promise.resolve();
      const imgRes = await processImageFile(
        storagePath,
        ext,
        prefs.ocrLowConfidenceThreshold,
        (page, totalPages) => {
          pageTexts.push({ pageNumber: page.pageNumber, text: page.text });
          if (page.confidence !== null) ocrConfidences.push(page.confidence);
          if (page.status !== 'completed') hasPageWarnings = true;

          writeChain = writeChain.then(async () => {
            await db.execute('UPDATE documents SET total_pages = ?, processed_pages = ? WHERE id = ?', [
              totalPages,
              page.pageNumber,
              item.documentId,
            ]);
            const pageId = crypto.randomUUID();
            await db.execute(
              `INSERT INTO document_pages (id, document_id, page_number, source_type, ocr_confidence, status)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [pageId, item.documentId, page.pageNumber, page.sourceType, page.confidence, page.status]
            );

            await db.execute(
              `INSERT INTO extracted_text (id, document_id, page_id, page_number, raw_text, char_count)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [
                crypto.randomUUID(),
                item.documentId,
                pageId,
                page.pageNumber,
                page.text,
                page.text.length,
              ]
            );
          });
        }
      );
      await writeChain;
      if (imgRes.pages.every((p) => p.status === 'failed')) {
        throw new Error(imgRes.pages[0]?.warningMessage || 'OCR failed on image document.');
      }
    } else if (['.xlsx', '.xls', '.csv'].includes(ext)) {
      const sheetOut =
        ext === '.csv' ? await processCsvFile(storagePath) : await processExcelFile(storagePath);

      await db.execute('UPDATE documents SET total_pages = ?, processed_pages = ? WHERE id = ?', [
        sheetOut.sheets.length,
        sheetOut.sheets.length,
        item.documentId,
      ]);

      for (const sheet of sheetOut.sheets) {
        const pageId = crypto.randomUUID();
        await db.execute(
          `INSERT INTO document_pages (id, document_id, page_number, source_type, ocr_confidence, status)
           VALUES (?, ?, ?, ?, NULL, 'completed')`,
          [pageId, item.documentId, sheet.sheetIndex, sheetOut.sourceType]
        );

        await db.execute(
          `INSERT INTO extracted_text (id, document_id, page_id, page_number, raw_text, structured_sheets_json, char_count)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            item.documentId,
            pageId,
            sheet.sheetIndex,
            sheet.formattedText,
            sheet.sheetIndex === 1 ? JSON.stringify(sheetOut.sheets) : null,
            sheet.formattedText.length,
          ]
        );

        pageTexts.push({ pageNumber: sheet.sheetIndex, text: sheet.formattedText });
      }
    }

    if (ocrConfidences.length > 0) {
      avgOcrConfidence =
        Math.round((ocrConfidences.reduce((a, b) => a + b, 0) / ocrConfidences.length) * 100) / 100;
    }

    await logStage(
      item.documentId,
      item.jobId,
      'document_parsing',
      hasPageWarnings ? 'warning' : 'completed',
      Date.now() - stageStart,
      {
        pages: pageTexts.length,
        avgOcrConfidence,
      }
    );

    await db.execute('UPDATE processing_jobs SET progress_percent = 65 WHERE id = ?', [item.jobId]);

    // Stage 2: AI Information Extraction (Gemini)
    const aiStart = Date.now();
    await logStage(item.documentId, item.jobId, 'ai_extraction', 'started', 0);

    const extracted: ExtractedInvoiceOutput = await extractInvoiceWithGemini(pageTexts, filename);
    const mergedConfidence = extracted.confidence ?? avgOcrConfidence;

    await logStage(item.documentId, item.jobId, 'ai_extraction', 'completed', Date.now() - aiStart, {
      invoice_number: extracted.invoice_number,
      confidence: mergedConfidence,
    });

    await db.execute('UPDATE processing_jobs SET progress_percent = 80 WHERE id = ?', [item.jobId]);

    // Stage 3: Save extracted invoice & line items
    const invoiceId = crypto.randomUUID();
    await db.execute(
      `INSERT INTO invoices (
        id, document_id, invoice_number, invoice_date, supplier_name, customer_name,
        subtotal, tax, total, currency, extraction_status, extraction_confidence,
        source_pages_json, uncertain_fields_json, raw_ai_json, validation_status, requires_review
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [
        invoiceId,
        item.documentId,
        extracted.invoice_number,
        extracted.invoice_date,
        extracted.supplier_name,
        extracted.customer_name,
        extracted.subtotal,
        extracted.tax,
        extracted.total,
        extracted.currency,
        extracted.extraction_status,
        mergedConfidence,
        JSON.stringify(extracted.source_pages),
        JSON.stringify(extracted.uncertain_fields),
        JSON.stringify(extracted),
        extracted.requires_review ? 1 : 0,
      ]
    );

    for (let index = 0; index < extracted.line_items.length; index++) {
      const li = extracted.line_items[index];
      await db.execute(
        `INSERT INTO invoice_line_items (
          id, invoice_id, line_index, description, quantity, unit_price, amount, source_page
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          invoiceId,
          index,
          li.description,
          li.quantity,
          li.unit_price,
          li.amount,
          li.source_page,
        ]
      );
    }

    // Stage 4: Deterministic Financial Validation
    const valStart = Date.now();
    const validation = await validateInvoiceDeterministically({
      documentId: item.documentId,
      invoiceId,
      invoice_number: extracted.invoice_number,
      invoice_date: extracted.invoice_date,
      supplier_name: extracted.supplier_name,
      customer_name: extracted.customer_name,
      subtotal: extracted.subtotal,
      tax: extracted.tax,
      total: extracted.total,
      currency: extracted.currency,
      line_items: extracted.line_items.map((li, idx) => ({
        line_index: idx,
        description: li.description,
        quantity: li.quantity,
        unit_price: li.unit_price,
        amount: li.amount,
        source_page: li.source_page,
      })),
      uncertain_fields: extracted.uncertain_fields,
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

    const requiresReview = validation.requiresManualReview || extracted.requires_review;
    await db.execute(
      `UPDATE invoices SET validation_status = ?, requires_review = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [validation.validationStatus, requiresReview ? 1 : 0, invoiceId]
    );

    await logStage(
      item.documentId,
      item.jobId,
      'financial_validation',
      validation.validationStatus === 'failed' ? 'warning' : 'completed',
      Date.now() - valStart,
      { validation_status: validation.validationStatus, error_count: validation.errors.length }
    );

    // Stage 5: Semantic Embeddings Indexing
    if (isGeminiConfigured()) {
      const embStart = Date.now();
      const summaryChunk = [
        `Filename: ${filename}`,
        `Invoice: ${extracted.invoice_number ?? 'N/A'}`,
        `Date: ${extracted.invoice_date ?? 'N/A'}`,
        `Supplier: ${extracted.supplier_name ?? 'N/A'}`,
        `Customer: ${extracted.customer_name ?? 'N/A'}`,
        `Subtotal: ${extracted.subtotal ?? 'N/A'} Tax: ${extracted.tax ?? 'N/A'} Total: ${extracted.total ?? 'N/A'} ${extracted.currency ?? ''}`,
        extracted.line_items.map((l) => `${l.description ?? ''} (${l.amount ?? ''})`).join('; '),
      ].join('\n');

      const rawChunks = [summaryChunk, ...chunkTextForEmbedding(pageTexts.map((p) => p.text).join('\n\n')).slice(0, 4)];
      for (let idx = 0; idx < rawChunks.length; idx++) {
        try {
          const vec = await generateEmbeddingVector(rawChunks[idx]);
          if (vec) {
            await db.execute(
              `INSERT INTO document_embeddings (id, document_id, chunk_index, chunk_text, embedding_json, metadata_json)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [
                crypto.randomUUID(),
                item.documentId,
                idx,
                rawChunks[idx],
                JSON.stringify(vec),
                JSON.stringify({ invoice_number: extracted.invoice_number, supplier_name: extracted.supplier_name }),
              ]
            );
          }
        } catch {
          // Embedding generation is non-fatal for extraction completion
        }
      }
      await logStage(item.documentId, item.jobId, 'semantic_indexing', 'completed', Date.now() - embStart);
    }

    // Final Document Status
    let finalDocStatus: DocumentStatus = 'Completed';
    if (validation.validationStatus === 'failed' || requiresReview) {
      finalDocStatus = 'Manual Review Required';
    } else if (validation.validationStatus === 'warnings' || hasPageWarnings) {
      finalDocStatus = 'Completed with Warnings';
    }

    await db.execute(
      `UPDATE documents SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [finalDocStatus, item.documentId]
    );

    await db.execute(
      `UPDATE processing_jobs SET status = 'completed', progress_percent = 100, completed_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [item.jobId]
    );
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Unexpected processing error';
    await logStage(item.documentId, item.jobId, 'pipeline_error', 'failed', Date.now() - stageStart, {
      error: errorMsg,
      attempt,
    });

    const isFatalConfigError =
      errorMsg.includes('GEMINI_API_KEY') ||
      errorMsg.includes('API_KEY_INVALID') ||
      errorMsg.includes('PERMISSION_DENIED');

    if (!isFatalConfigError && attempt < maxAttempts) {
      await db.execute(
        `UPDATE processing_jobs SET status = 'retrying', attempt_count = ?, error_message = ? WHERE id = ?`,
        [attempt, errorMsg, item.jobId]
      );

      setTimeout(() => {
        pendingQueue.push(item);
        void pumpQueue();
      }, 1000 * attempt);
    } else {
      await db.execute(
        `UPDATE processing_jobs SET status = 'failed', error_message = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [errorMsg, item.jobId]
      );
      await db.execute(
        `UPDATE documents SET status = 'Failed', error_summary = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [errorMsg, item.documentId]
      );
    }
  }
}
