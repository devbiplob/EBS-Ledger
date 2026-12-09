import React, { useEffect, useState } from 'react';
import { RefreshCw, Eye, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '../../services/api.ts';
import { DocumentRecord } from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface DocumentsViewProps {
  onInspect: (documentId: string) => void;
  onReview: (documentId: string) => void;
  onDeleted?: (documentId: string) => void;
}

type EnrichedDoc = DocumentRecord & {
  invoice_number?: string | null;
  supplier_name?: string | null;
  total?: number | null;
  currency?: string | null;
  validation_status?: string | null;
};

export const DocumentsView: React.FC<DocumentsViewProps> = ({
  onInspect,
  onReview,
  onDeleted,
}) => {
  const [docs, setDocs] = useState<EnrichedDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [extFilter, setExtFilter] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDocs = async () => {
    setError(null);
    try {
      const res = await api.listDocuments({
        status: statusFilter || undefined,
        ext: extFilter || undefined,
      });
      setDocs(Array.isArray(res?.documents) ? res.documents : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load documents.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDocs();
  }, [statusFilter, extFilter]);

  useEffect(() => {
    const hasPending = docs.some((d) => ['Uploaded', 'Queued', 'Processing'].includes(d.status));
    if (!hasPending) return;
    const timer = setInterval(() => {
      void loadDocs();
    }, 3000);
    return () => clearInterval(timer);
  }, [docs, statusFilter, extFilter]);

  const handleReprocess = async (id: string) => {
    try {
      await api.reprocessDocument(id);
      await loadDocs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reprocess trigger failed.');
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setError(null);
    try {
      await api.deleteDocument(id);
      setConfirmDeleteId(null);
      setDocs((prev) => prev.filter((d) => d.id !== id));
      onDeleted?.(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete document.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Document Management</h2>
          <p className="text-sm text-slate-500">
            Track ingested files, page extraction progress, duplicate flags, and validation outcomes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          >
            <option value="">All Statuses</option>
            <option value="Completed">Completed</option>
            <option value="Completed with Warnings">Completed with Warnings</option>
            <option value="Manual Review Required">Manual Review Required</option>
            <option value="Processing">Processing</option>
            <option value="Queued">Queued</option>
            <option value="Failed">Failed</option>
          </select>

          <select
            value={extFilter}
            onChange={(e) => setExtFilter(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          >
            <option value="">All File Types</option>
            <option value=".pdf">PDF</option>
            <option value=".png">PNG</option>
            <option value=".jpg">JPG</option>
            <option value=".tiff">TIFF</option>
            <option value=".xlsx">XLSX</option>
            <option value=".xls">XLS</option>
            <option value=".csv">CSV</option>
          </select>

          <button
            onClick={() => void loadDocs()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Filename</th>
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4">Pages</th>
                <th className="py-2.5 px-4">Invoice #</th>
                <th className="py-2.5 px-4">Supplier</th>
                <th className="py-2.5 px-4 text-right">Total</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    Loading documents...
                  </td>
                </tr>
              ) : docs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    No documents match the current filters.
                  </td>
                </tr>
              ) : (
                docs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-medium text-slate-900 max-w-xs">
                      <div className="truncate">{doc.original_filename}</div>
                      {Boolean(doc.is_duplicate_file) && (
                        <div className="text-[11px] text-amber-700">Duplicate file checksum</div>
                      )}
                      {doc.error_summary && (
                        <div className="text-[11px] text-red-600 truncate">{doc.error_summary}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {doc.file_extension.replace('.', '').toUpperCase()}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600">
                      {doc.processed_pages}/{doc.total_pages}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-800">
                      {doc.invoice_number || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 max-w-[160px] truncate">
                      {doc.supplier_name || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                      {doc.total !== null && doc.total !== undefined
                        ? `${doc.total.toFixed(2)} ${doc.currency || ''}`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-4">
                      <StatusLabel status={doc.status} />
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        onClick={() => onInspect(doc.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>Inspect</span>
                      </button>
                      <button
                        onClick={() => onReview(doc.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-cyan-700 border border-slate-200 rounded-md hover:bg-cyan-50 cursor-pointer"
                      >
                        <span>Review</span>
                      </button>
                      <button
                        onClick={() => void handleReprocess(doc.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer"
                        title="Reprocess document"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                      {confirmDeleteId === doc.id ? (
                        <span className="inline-flex items-center gap-1">
                          <button
                            onClick={() => void handleDelete(doc.id)}
                            disabled={deletingId === doc.id}
                            className="px-2 py-1 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-md cursor-pointer disabled:opacity-60"
                          >
                            {deletingId === doc.id ? 'Deleting...' : 'Confirm'}
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteId(doc.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-600 border border-slate-200 rounded-md hover:bg-red-50 cursor-pointer"
                          title="Delete document"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
