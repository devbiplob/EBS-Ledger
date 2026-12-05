import React, { useEffect, useState } from 'react';
import { GitCompare } from 'lucide-react';
import { api } from '../../services/api.ts';
import { DocumentRecord, VerificationResultRecord } from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

export const CrossVerificationView: React.FC = () => {
  const [mode, setMode] = useState<'PDF_TO_EXCEL' | 'PDF_TO_PDF'>('PDF_TO_EXCEL');
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [selectedPdfIds, setSelectedPdfIds] = useState<string[]>([]);
  const [selectedExcelId, setSelectedExcelId] = useState<string>('');
  const [reports, setReports] = useState<VerificationResultRecord[]>([]);
  const [activeReport, setActiveReport] = useState<VerificationResultRecord | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadInitial = async () => {
    try {
      const [docsRes, verRes] = await Promise.all([api.listDocuments(), api.listVerifications()]);
      const docList = Array.isArray(docsRes?.documents) ? docsRes.documents : [];
      const verList = Array.isArray(verRes?.verifications) ? verRes.verifications : [];
      setDocs(docList);
      setReports(verList);
      if (verList.length > 0 && !activeReport) {
        setActiveReport(verList[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load verification workspace.');
    }
  };

  useEffect(() => {
    void loadInitial();
  }, []);

  const invoiceDocs = docs.filter((d) =>
    ['.pdf', '.jpg', '.jpeg', '.png', '.tif', '.tiff'].includes(d.file_extension.toLowerCase())
  );
  const spreadsheetDocs = docs.filter((d) =>
    ['.xlsx', '.xls', '.csv'].includes(d.file_extension.toLowerCase())
  );

  const togglePdf = (id: string) => {
    setSelectedPdfIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRunVerification = async () => {
    setError(null);
    setRunning(true);
    try {
      const res =
        mode === 'PDF_TO_PDF'
          ? await api.verifyPdfToPdf(selectedPdfIds)
          : await api.verifyPdfToExcel(selectedPdfIds, selectedExcelId);

      setActiveReport(res.verification);
      setReports((prev) => [res.verification, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Cross-Document Verification Center</h2>
          <p className="text-sm text-slate-500">
            Reconcile PDF invoices against other PDFs or Excel/CSV ledgers with field-level discrepancy reporting.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setMode('PDF_TO_EXCEL')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
              mode === 'PDF_TO_EXCEL'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            PDF to Excel
          </button>
          <button
            type="button"
            onClick={() => setMode('PDF_TO_PDF')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
              mode === 'PDF_TO_PDF'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            PDF to PDF
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {/* Selection Panel */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <label className="block text-xs font-semibold text-slate-800 mb-2">
              {mode === 'PDF_TO_PDF'
                ? 'Select 2 or more PDF / Image Invoice Documents'
                : 'Select 1 or more PDF / Image Invoice Documents'}
            </label>
            <div className="border border-slate-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
              {invoiceDocs.length === 0 ? (
                <div className="p-4 text-xs text-slate-500">No PDF or image documents uploaded yet.</div>
              ) : (
                invoiceDocs.map((d) => (
                  <label
                    key={d.id}
                    className="flex items-center justify-between px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedPdfIds.includes(d.id)}
                        onChange={() => togglePdf(d.id)}
                      />
                      <span className="font-medium text-slate-800 truncate">{d.original_filename}</span>
                    </div>
                    <StatusLabel status={d.status} />
                  </label>
                ))
              )}
            </div>
          </div>

          {mode === 'PDF_TO_EXCEL' ? (
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-2">
                Select Target Excel / CSV Ledger
              </label>
              <div className="border border-slate-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
                {spreadsheetDocs.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500">
                    No XLSX, XLS, or CSV spreadsheets uploaded yet.
                  </div>
                ) : (
                  spreadsheetDocs.map((d) => (
                    <label
                      key={d.id}
                      className="flex items-center justify-between px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="radio"
                          name="excel-doc"
                          checked={selectedExcelId === d.id}
                          onChange={() => setSelectedExcelId(d.id)}
                        />
                        <span className="font-medium text-slate-800 truncate">
                          {d.original_filename}
                        </span>
                      </div>
                      <StatusLabel status={d.status} />
                    </label>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col justify-center bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs text-slate-600">
              <p className="font-semibold text-slate-800 mb-1">PDF-to-PDF Comparison Rules</p>
              <p>
                The first selected document acts as the baseline invoice. Subsequent selected documents
                are compared across invoice number, dates, supplier/customer names, subtotal, tax,
                total, currency, and line items.
              </p>
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={
              running ||
              (mode === 'PDF_TO_PDF' && selectedPdfIds.length < 2) ||
              (mode === 'PDF_TO_EXCEL' && (selectedPdfIds.length === 0 || !selectedExcelId))
            }
            onClick={() => void handleRunVerification()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-cyan-700 hover:bg-cyan-800 rounded-lg disabled:opacity-50 cursor-pointer"
          >
            <GitCompare className="w-4 h-4" />
            <span>{running ? 'Comparing Records...' : 'Run Cross-Verification'}</span>
          </button>
        </div>
      </div>

      {/* Active Comparison Report */}
      {activeReport && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-slate-900">
                Verification Report · {activeReport.comparison_type.replace(/_/g, ' ')}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                <span>Matched: <strong className="font-mono text-emerald-700">{activeReport.summary.matched_count}</strong></span>
                <span>·</span>
                <span>Mismatched: <strong className="font-mono text-red-700">{activeReport.summary.mismatch_count}</strong></span>
                <span>·</span>
                <span>Missing: <strong className="font-mono text-amber-700">{activeReport.summary.missing_count}</strong></span>
              </div>
            </div>
            <StatusLabel status={activeReport.overall_status} />
          </div>

          <div className="divide-y divide-slate-200">
            {(Array.isArray(activeReport.comparisons) ? activeReport.comparisons : []).map((comp, idx) => {
              const lineIssues = Array.isArray(comp.line_item_issues) ? comp.line_item_issues : [];
              const fieldsList = Object.values(comp.fields || {});
              return (
              <div key={idx} className="p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-slate-900">
                    Invoice: <span className="font-mono">{comp.invoice_number}</span>
                  </div>
                  <StatusLabel status={comp.overall_status} />
                </div>

                {lineIssues.length > 0 && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 space-y-1">
                    {lineIssues.map((iss, j) => (
                      <div key={j}>{iss}</div>
                    ))}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                        <th className="py-2 px-3">Field</th>
                        <th className="py-2 px-3">Primary Value</th>
                        <th className="py-2 px-3">Secondary Value</th>
                        <th className="py-2 px-3 text-right">Difference</th>
                        <th className="py-2 px-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {fieldsList.map((f) => (
                        <tr key={f.field}>
                          <td className="py-2 px-3 font-mono text-slate-700">{f.field}</td>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-900">
                            {f.primary_value !== null ? String(f.primary_value) : 'null'}
                          </td>
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-900">
                            {f.secondary_value !== null ? String(f.secondary_value) : 'null'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums text-red-700 font-medium">
                            {f.difference !== null ? f.difference.toFixed(2) : '—'}
                          </td>
                          <td className="py-2 px-3">
                            <StatusLabel status={f.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Past Reports */}
      {reports.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Recent Verification History</h3>
          </div>
          <div className="divide-y divide-slate-100">
            {reports.map((rep) => (
              <button
                key={rep.id}
                type="button"
                onClick={() => setActiveReport(rep)}
                className="w-full px-5 py-3 text-left flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50 cursor-pointer"
              >
                <div>
                  <span className="font-semibold text-slate-900">{rep.comparison_type}</span>
                  <span className="text-slate-400 mx-2">·</span>
                  <span className="text-slate-600">
                    {rep.primary_filename || rep.primary_document_id.slice(0, 8)} vs{' '}
                    {rep.secondary_filename || rep.secondary_document_id.slice(0, 8)}
                  </span>
                </div>
                <StatusLabel status={rep.overall_status} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
