import React, { useEffect, useState } from 'react';
import { api } from '../../services/api.ts';
import {
  DocumentRecord,
  InvoiceRecord,
  ProcessingHistoryRecord,
  ValidationErrorRecord,
} from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface ExtractionViewProps {
  selectedDocumentId: string | null;
  onSelectDocument: (id: string) => void;
  onGoToReview: (id: string) => void;
}

export const ExtractionView: React.FC<ExtractionViewProps> = ({
  selectedDocumentId,
  onSelectDocument,
  onGoToReview,
}) => {
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [detail, setDetail] = useState<{
    document: DocumentRecord;
    invoice: InvoiceRecord | null;
    pages: Array<{
      id: string;
      page_number: number;
      source_type: string;
      ocr_confidence: number | null;
      status: string;
      raw_text: string | null;
      char_count: number;
    }>;
    validation_errors: ValidationErrorRecord[];
    processing_history: ProcessingHistoryRecord[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listDocuments()
      .then((res) => {
        const list = Array.isArray(res?.documents) ? res.documents : [];
        setDocs(list);
        if (!selectedDocumentId && list.length > 0) {
          onSelectDocument(list[0].id);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedDocumentId) return;
    setLoading(true);
    setError(null);
    api
      .getDocumentResult(selectedDocumentId)
      .then((res) => setDetail(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load extraction details.'))
      .finally(() => setLoading(false));
  }, [selectedDocumentId]);

  // Auto-refresh while document is still queued or processing in the background
  useEffect(() => {
    if (!selectedDocumentId || !detail) return;
    const st = detail.document.status;
    if (!['Uploaded', 'Queued', 'Processing'].includes(st)) return;

    const timer = setInterval(() => {
      api
        .getDocumentResult(selectedDocumentId)
        .then((res) => {
          setDetail(res);
          if (!['Uploaded', 'Queued', 'Processing'].includes(res.document.status)) {
            api
              .listDocuments()
              .then((listRes) => setDocs(Array.isArray(listRes?.documents) ? listRes.documents : []))
              .catch(() => {});
          }
        })
        .catch(() => {});
    }, 2000);

    return () => clearInterval(timer);
  }, [selectedDocumentId, detail?.document.status]);

  const inv = detail?.invoice;
  const uncertainFields = Array.isArray(inv?.uncertain_fields) ? inv.uncertain_fields : [];
  const lineItems = Array.isArray(inv?.line_items) ? inv.line_items : [];
  const pages = Array.isArray(detail?.pages) ? detail.pages : [];
  const validationErrors = Array.isArray(detail?.validation_errors) ? detail.validation_errors : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">AI Extraction Results</h2>
          <p className="text-sm text-slate-500">
            Inspect structured JSON output, confidence scores, source page references, and raw OCR/text.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={selectedDocumentId || ''}
            onChange={(e) => onSelectDocument(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 max-w-xs"
          >
            <option value="" disabled>
              Select a document
            </option>
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.original_filename} ({d.status})
              </option>
            ))}
          </select>

          {selectedDocumentId && (
            <button
              onClick={() => onGoToReview(selectedDocumentId)}
              className="px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
            >
              Open Manual Review
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
      ) : !detail ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
          Select a processed document to inspect its extracted invoice fields and raw text.
        </div>
      ) : (
        <div className="space-y-6">
          {/* Document Summary */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-slate-900">{detail.document.original_filename}</div>
              <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-2">
                <span className="font-mono">{detail.document.file_extension.toUpperCase()}</span>
                <span>·</span>
                <span className="font-mono tabular-nums">
                  {detail.document.processed_pages}/{detail.document.total_pages} pages
                </span>
                <span>·</span>
                <span>
                  Confidence:{' '}
                  <strong className="font-mono tabular-nums text-slate-800">
                    {inv?.extraction_confidence !== null && inv?.extraction_confidence !== undefined
                      ? `${inv.extraction_confidence}%`
                      : 'N/A'}
                  </strong>
                </span>
                {inv?.source_pages && inv.source_pages.length > 0 && (
                  <>
                    <span>·</span>
                    <span className="font-mono">Source pages: {inv.source_pages.join(', ')}</span>
                  </>
                )}
              </div>
            </div>
            <StatusLabel status={detail.document.status} />
          </div>

          {inv ? (
            <>
              {/* Extracted Fields Grid */}
              <div className="bg-white border border-slate-200 rounded-lg p-5">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-sm font-semibold text-slate-900">Structured Invoice Fields</h3>
                  <StatusLabel status={inv.validation_status} />
                </div>

                {uncertainFields.length > 0 && (
                  <div className="mb-4 p-3 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg">
                    Uncertain fields flagged by AI: <strong>{uncertainFields.join(', ')}</strong>
                  </div>
                )}

                {validationErrors.length > 0 && (
                  <div className="mb-4 p-3 text-xs bg-red-50 border border-red-200 rounded-lg space-y-1.5">
                    <div className="font-semibold text-red-900">
                      Validation Findings ({validationErrors.length})
                    </div>
                    {validationErrors.map((ve) => (
                      <div key={ve.id} className="text-red-800">
                        <span className="font-mono font-semibold">[{ve.rule_code}]</span> {ve.message}
                        {ve.difference !== null && (
                          <span className="ml-2 font-mono text-red-900">
                            (Expected: {ve.expected_value?.toFixed(2) ?? '—'}, Actual:{' '}
                            {ve.actual_value?.toFixed(2) ?? '—'}, Diff: {ve.difference.toFixed(2)})
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  {[
                    ['Invoice Number', inv.invoice_number, true],
                    ['Invoice Date', inv.invoice_date, true],
                    ['Supplier Name', inv.supplier_name, false],
                    ['Customer Name', inv.customer_name, false],
                    ['Subtotal', inv.subtotal !== null ? inv.subtotal.toFixed(2) : null, true],
                    ['Tax', inv.tax !== null ? inv.tax.toFixed(2) : null, true],
                    ['Total Amount', inv.total !== null ? inv.total.toFixed(2) : null, true],
                    ['Currency', inv.currency, true],
                  ].map(([label, val, mono]) => (
                    <div key={String(label)} className="border border-slate-100 rounded-lg p-3 bg-slate-50/60">
                      <div className="text-slate-500">{label}</div>
                      <div
                        className={`mt-1 font-semibold text-slate-900 ${
                          mono ? 'font-mono tabular-nums' : ''
                        }`}
                      >
                        {val !== null && val !== undefined && val !== '' ? String(val) : 'null'}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Line Items Table */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Extracted Line Items ({lineItems.length})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                        <th className="py-2.5 px-4">#</th>
                        <th className="py-2.5 px-4">Description</th>
                        <th className="py-2.5 px-4 text-right">Qty</th>
                        <th className="py-2.5 px-4 text-right">Unit Price</th>
                        <th className="py-2.5 px-4 text-right">Amount</th>
                        <th className="py-2.5 px-4 text-right">Page</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {lineItems.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-500">
                            No line items extracted.
                          </td>
                        </tr>
                      ) : (
                        lineItems.map((li, idx) => (
                          <tr key={li.id || idx}>
                            <td className="py-2.5 px-4 font-mono text-slate-500">{idx + 1}</td>
                            <td className="py-2.5 px-4 text-slate-900">{li.description ?? 'null'}</td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {li.quantity ?? 'null'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {li.unit_price !== null ? li.unit_price.toFixed(2) : 'null'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium">
                              {li.amount !== null ? li.amount.toFixed(2) : 'null'}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono text-slate-500">
                              {li.source_page ?? '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : ['Uploaded', 'Queued', 'Processing'].includes(detail.document.status) ? (
            <div className="bg-cyan-50 border border-cyan-200 rounded-lg p-6 text-xs text-cyan-900">
              OCR text recognition and AI structured extraction are currently running in the background. This view refreshes automatically as soon as results are ready.
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-xs text-slate-600">
              No structured invoice JSON has been extracted yet.
              {detail.document.error_summary && (
                <div className="mt-2 text-red-700 font-medium">Error: {detail.document.error_summary}</div>
              )}
            </div>
          )}

          {/* Extracted Page Text & OCR Confidence */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Extracted Page Text ({pages.length} pages shown)
              </h3>
            </div>
            <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
              {pages.length === 0 ? (
                <div className="p-6 text-xs text-slate-500">No page text extracted.</div>
              ) : (
                pages.map((p) => (
                  <div key={p.id} className="p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <div className="font-semibold text-slate-800">
                        Page {p.page_number} · <span className="font-mono text-slate-500">{p.source_type}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        {p.ocr_confidence !== null && (
                          <span className="font-mono tabular-nums text-slate-500">
                            OCR Conf: {p.ocr_confidence}%
                          </span>
                        )}
                        <StatusLabel status={p.status} />
                      </div>
                    </div>
                    <pre className="text-xs font-mono bg-slate-50 border border-slate-200 rounded p-3 overflow-x-auto whitespace-pre-wrap text-slate-700">
                      {p.raw_text || '(empty page text)'}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
