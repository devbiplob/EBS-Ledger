import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../../services/api.ts';
import { ValidationErrorRecord } from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface ValidationViewProps {
  onOpenReview: (documentId: string) => void;
}

type EnrichedValidationError = ValidationErrorRecord & {
  original_filename: string;
  invoice_number: string | null;
  supplier_name: string | null;
  total: number | null;
  currency: string | null;
};

export const ValidationView: React.FC<ValidationViewProps> = ({ onOpenReview }) => {
  const [errors, setErrors] = useState<EnrichedValidationError[]>([]);
  const [severity, setSeverity] = useState('');
  const [unresolvedOnly, setUnresolvedOnly] = useState(true);
  const [loading, setLoading] = useState(true);
  const [fetchErr, setFetchErr] = useState<string | null>(null);

  const load = async () => {
    setFetchErr(null);
    try {
      const res = await api.listValidationErrors({
        unresolved: unresolvedOnly,
        severity: severity || undefined,
      });
      setErrors(Array.isArray(res?.errors) ? res.errors : []);
    } catch (err) {
      setFetchErr(err instanceof Error ? err.message : 'Failed to fetch validation errors.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [severity, unresolvedOnly]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Financial Validation Center</h2>
          <p className="text-sm text-slate-500">
            Deterministic checks for missing fields, line-item math, subtotal/tax/total consistency, and duplicate invoices.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={severity}
            onChange={(e) => setSeverity(e.target.value)}
            className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
          >
            <option value="">All Severities</option>
            <option value="error">Errors Only</option>
            <option value="warning">Warnings Only</option>
          </select>

          <label className="inline-flex items-center gap-2 px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={unresolvedOnly}
              onChange={(e) => setUnresolvedOnly(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Unresolved only</span>
          </label>

          <button
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {fetchErr && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {fetchErr}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <th className="py-2.5 px-4">Rule</th>
                <th className="py-2.5 px-4">Document / Invoice</th>
                <th className="py-2.5 px-4">Field</th>
                <th className="py-2.5 px-4">Details</th>
                <th className="py-2.5 px-4 text-right">Expected</th>
                <th className="py-2.5 px-4 text-right">Actual</th>
                <th className="py-2.5 px-4 text-right">Diff</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    Loading validation findings...
                  </td>
                </tr>
              ) : errors.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    No validation errors found matching current filters.
                  </td>
                </tr>
              ) : (
                errors.map((err) => (
                  <tr key={err.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <StatusLabel status={err.severity} />
                      <div className="font-mono text-[11px] text-slate-500 mt-0.5">{err.rule_code}</div>
                    </td>
                    <td className="py-2.5 px-4 max-w-[180px]">
                      <div className="font-medium text-slate-900 truncate">{err.original_filename}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {err.invoice_number || 'No Invoice #'}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{err.field_name}</td>
                    <td className="py-2.5 px-4 text-slate-700 max-w-md">{err.message}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {err.expected_value !== null ? err.expected_value.toFixed(2) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {err.actual_value !== null ? err.actual_value.toFixed(2) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-red-700 font-medium">
                      {err.difference !== null ? err.difference.toFixed(2) : '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        onClick={() => onOpenReview(err.document_id)}
                        className="px-2.5 py-1 text-xs font-medium text-cyan-700 border border-slate-200 rounded-md hover:bg-cyan-50 cursor-pointer whitespace-nowrap"
                      >
                        Resolve
                      </button>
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
