import React, { useEffect, useState } from 'react';
import { Plus, Trash2, Save } from 'lucide-react';
import { api } from '../../services/api.ts';
import {
  DocumentRecord,
  InvoiceLineItem,
  InvoiceRecord,
  ManualCorrectionRecord,
  ValidationErrorRecord,
} from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface ManualReviewViewProps {
  selectedDocumentId: string | null;
  onSelectDocument: (id: string) => void;
}

export const ManualReviewView: React.FC<ManualReviewViewProps> = ({
  selectedDocumentId,
  onSelectDocument,
}) => {
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [invoice, setInvoice] = useState<InvoiceRecord | null>(null);
  const [validationErrors, setValidationErrors] = useState<ValidationErrorRecord[]>([]);
  const [history, setHistory] = useState<ManualCorrectionRecord[]>([]);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Editable form state
  const [form, setForm] = useState({
    invoice_number: '',
    invoice_date: '',
    supplier_name: '',
    customer_name: '',
    subtotal: '',
    tax: '',
    total: '',
    currency: '',
  });
  const [lineItems, setLineItems] = useState<InvoiceLineItem[]>([]);

  useEffect(() => {
    api
      .listDocuments()
      .then((res) => {
        const list = Array.isArray(res?.documents) ? res.documents : [];
        setDocs(list);
        if (!selectedDocumentId) {
          const flagged = list.find((d) => d.status === 'Manual Review Required');
          if (flagged) onSelectDocument(flagged.id);
          else if (list[0]) onSelectDocument(list[0].id);
        }
      })
      .catch(() => {});
  }, []);

  const loadResult = async (docId: string) => {
    setError(null);
    setMessage(null);
    try {
      const res = await api.getDocumentResult(docId);
      setInvoice(res.invoice);
      setValidationErrors(Array.isArray(res.validation_errors) ? res.validation_errors : []);
      setHistory(Array.isArray(res.manual_corrections) ? res.manual_corrections : []);
      if (res.invoice) {
        setForm({
          invoice_number: res.invoice.invoice_number ?? '',
          invoice_date: res.invoice.invoice_date ?? '',
          supplier_name: res.invoice.supplier_name ?? '',
          customer_name: res.invoice.customer_name ?? '',
          subtotal: res.invoice.subtotal !== null ? String(res.invoice.subtotal) : '',
          tax: res.invoice.tax !== null ? String(res.invoice.tax) : '',
          total: res.invoice.total !== null ? String(res.invoice.total) : '',
          currency: res.invoice.currency ?? '',
        });
        setLineItems(Array.isArray(res.invoice.line_items) ? res.invoice.line_items : []);
      } else {
        setLineItems([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load document for review.');
    }
  };

  useEffect(() => {
    if (selectedDocumentId) {
      void loadResult(selectedDocumentId);
    }
  }, [selectedDocumentId]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDocumentId) return;
    setSaving(true);
    setError(null);
    setMessage(null);

    const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));

    try {
      const res = await api.saveManualCorrection(selectedDocumentId, {
        invoice_number: form.invoice_number.trim() || null,
        invoice_date: form.invoice_date.trim() || null,
        supplier_name: form.supplier_name.trim() || null,
        customer_name: form.customer_name.trim() || null,
        subtotal: numOrNull(form.subtotal),
        tax: numOrNull(form.tax),
        total: numOrNull(form.total),
        currency: form.currency.trim().toUpperCase() || null,
        reason: reason.trim() || 'Manual review verification',
        line_items: lineItems.map((li, idx) => ({
          line_index: idx,
          description: li.description,
          quantity: li.quantity !== null ? Number(li.quantity) : null,
          unit_price: li.unit_price !== null ? Number(li.unit_price) : null,
          amount: li.amount !== null ? Number(li.amount) : null,
          source_page: li.source_page ?? null,
        })),
      });

      const findingsCount = Array.isArray(res.validation_errors) ? res.validation_errors.length : 0;
      setMessage(
        `Saved corrections and re-validated. New status: ${res.document_status} (${findingsCount} finding(s)).`
      );
      setReason('');
      await loadResult(selectedDocumentId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save corrections.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Manual Review & Audit Trail</h2>
          <p className="text-sm text-slate-500">
            Correct extracted invoice values, re-run deterministic validation, and inspect immutable before/after logs.
          </p>
        </div>

        <select
          value={selectedDocumentId || ''}
          onChange={(e) => onSelectDocument(e.target.value)}
          className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 max-w-xs"
        >
          <option value="" disabled>
            Select document
          </option>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.original_filename} ({d.status})
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg">
          {message}
        </div>
      )}

      {!invoice ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
          Select a document with an extracted invoice to review or correct its fields.
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-6">
          {validationErrors.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 space-y-1.5">
              <div className="text-xs font-semibold text-amber-900">
                Active Validation Findings ({validationErrors.length})
              </div>
              {validationErrors.map((ve) => (
                <div key={ve.id} className="text-xs text-amber-800">
                  <span className="font-mono font-semibold">[{ve.rule_code}]</span> {ve.message}
                </div>
              ))}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Editable Invoice Fields</h3>
              <StatusLabel status={invoice.validation_status} />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Invoice Number</label>
                <input
                  value={form.invoice_number}
                  onChange={(e) => setForm({ ...form, invoice_number: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Invoice Date</label>
                <input
                  value={form.invoice_date}
                  onChange={(e) => setForm({ ...form, invoice_date: e.target.value })}
                  placeholder="YYYY-MM-DD"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Supplier Name</label>
                <input
                  value={form.supplier_name}
                  onChange={(e) => setForm({ ...form, supplier_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Customer Name</label>
                <input
                  value={form.customer_name}
                  onChange={(e) => setForm({ ...form, customer_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Subtotal</label>
                <input
                  type="number"
                  step="any"
                  value={form.subtotal}
                  onChange={(e) => setForm({ ...form, subtotal: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Tax</label>
                <input
                  type="number"
                  step="any"
                  value={form.tax}
                  onChange={(e) => setForm({ ...form, tax: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Total</label>
                <input
                  type="number"
                  step="any"
                  value={form.total}
                  onChange={(e) => setForm({ ...form, total: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Currency</label>
                <input
                  value={form.currency}
                  onChange={(e) => setForm({ ...form, currency: e.target.value })}
                  placeholder="USD"
                  maxLength={3}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono uppercase"
                />
              </div>
            </div>

            {/* Line Items Editor */}
            <div className="pt-2">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-800">Line Items</span>
                <button
                  type="button"
                  onClick={() =>
                    setLineItems((prev) => [
                      ...prev,
                      {
                        line_index: prev.length,
                        description: '',
                        quantity: 1,
                        unit_price: 0,
                        amount: 0,
                        source_page: 1,
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Row</span>
                </button>
              </div>

              <div className="space-y-2">
                {lineItems.map((li, idx) => (
                  <div key={idx} className="grid grid-cols-12 gap-2 items-center text-xs">
                    <input
                      value={li.description ?? ''}
                      placeholder="Description"
                      onChange={(e) => {
                        const next = [...lineItems];
                        next[idx] = { ...next[idx], description: e.target.value };
                        setLineItems(next);
                      }}
                      className="col-span-5 px-2.5 py-1.5 border border-slate-300 rounded"
                    />
                    <input
                      type="number"
                      step="any"
                      value={li.quantity ?? ''}
                      placeholder="Qty"
                      onChange={(e) => {
                        const next = [...lineItems];
                        next[idx] = {
                          ...next[idx],
                          quantity: e.target.value === '' ? null : Number(e.target.value),
                        };
                        setLineItems(next);
                      }}
                      className="col-span-2 px-2.5 py-1.5 border border-slate-300 rounded font-mono tabular-nums"
                    />
                    <input
                      type="number"
                      step="any"
                      value={li.unit_price ?? ''}
                      placeholder="Unit Price"
                      onChange={(e) => {
                        const next = [...lineItems];
                        next[idx] = {
                          ...next[idx],
                          unit_price: e.target.value === '' ? null : Number(e.target.value),
                        };
                        setLineItems(next);
                      }}
                      className="col-span-2 px-2.5 py-1.5 border border-slate-300 rounded font-mono tabular-nums"
                    />
                    <input
                      type="number"
                      step="any"
                      value={li.amount ?? ''}
                      placeholder="Amount"
                      onChange={(e) => {
                        const next = [...lineItems];
                        next[idx] = {
                          ...next[idx],
                          amount: e.target.value === '' ? null : Number(e.target.value),
                        };
                        setLineItems(next);
                      }}
                      className="col-span-2 px-2.5 py-1.5 border border-slate-300 rounded font-mono tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={() => setLineItems((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 flex justify-center text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-end justify-between gap-4 border-t border-slate-100">
              <div className="flex-1 min-w-[240px]">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Correction Audit Reason
                </label>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g., Verified total against page 1 scan"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>

              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg disabled:opacity-60 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>{saving ? 'Saving & Re-validating...' : 'Save Corrections'}</span>
              </button>
            </div>
          </div>

          {/* Audit Trail Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Manual Correction Audit Trail ({history.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="py-2.5 px-4">Timestamp</th>
                    <th className="py-2.5 px-4">Reviewer</th>
                    <th className="py-2.5 px-4">Field</th>
                    <th className="py-2.5 px-4">Original Value</th>
                    <th className="py-2.5 px-4">Corrected Value</th>
                    <th className="py-2.5 px-4">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {history.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No manual edits recorded for this document.
                      </td>
                    </tr>
                  ) : (
                    history.map((h) => (
                      <tr key={h.id}>
                        <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">
                          {h.created_at}
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">
                          {h.corrected_by_email || h.corrected_by}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-800">{h.field_name}</td>
                        <td className="py-2.5 px-4 font-mono text-red-700">{h.old_value ?? 'null'}</td>
                        <td className="py-2.5 px-4 font-mono text-emerald-700">{h.new_value ?? 'null'}</td>
                        <td className="py-2.5 px-4 text-slate-600">{h.reason || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};
