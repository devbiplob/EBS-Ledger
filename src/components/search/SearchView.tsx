import React, { useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '../../services/api.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface SearchViewProps {
  onInspectDocument: (id: string) => void;
}

const SAMPLE_QUERIES = [
  'Find all invoices from ABC Technologies with tax above 100 USD.',
  'Show invoices where the total amount does not match the Excel records.',
  'Find documents containing software development service charges.',
];

export const SearchView: React.FC<SearchViewProps> = ({ onInspectDocument }) => {
  const [q, setQ] = useState('');
  const [mode, setMode] = useState<'hybrid' | 'semantic' | 'keyword'>('hybrid');
  const [supplier, setSupplier] = useState('');
  const [currency, setCurrency] = useState('');
  const [docType, setDocType] = useState('');
  const [minTax, setMinTax] = useState('');
  const [minTotal, setMinTotal] = useState('');
  const [excelMismatchOnly, setExcelMismatchOnly] = useState(false);

  const [results, setResults] = useState<
    Array<{
      document_id: string;
      original_filename: string;
      file_extension: string;
      status: string;
      invoice_number: string | null;
      invoice_date: string | null;
      supplier_name: string | null;
      total: number | null;
      tax: number | null;
      currency: string | null;
      similarity_score: number | null;
      matched_snippet: string | null;
    }>
  >([]);
  const [appliedFilters, setAppliedFilters] = useState<Record<string, unknown> | null>(null);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runSearch = async (overrideQ?: string) => {
    setSearching(true);
    setError(null);
    setHasSearched(true);
    try {
      const res = await api.searchDocuments({
        q: overrideQ !== undefined ? overrideQ : q,
        mode,
        supplier_name: supplier,
        currency,
        document_type: docType,
        min_tax: minTax ? Number(minTax) : undefined,
        min_total: minTotal ? Number(minTotal) : undefined,
        excel_mismatch_only: excelMismatchOnly ? 'true' : undefined,
      });
      setResults(Array.isArray(res?.results) ? res.results : []);
      setAppliedFilters(res?.applied_filters ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Intelligent Document Search</h2>
          <p className="text-sm text-slate-500">
            Combine structured SQL financial filters with vector semantic search over processed invoices.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {(['hybrid', 'semantic', 'keyword'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer ${
                mode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch();
        }}
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder='Ask naturally (e.g. "Find all invoices from ABC Technologies with tax above 100 USD") or search keywords...'
              className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-cyan-600"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="px-5 py-2.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
          >
            {searching ? 'Searching...' : 'Search'}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Try:</span>
          {SAMPLE_QUERIES.map((sq) => (
            <button
              key={sq}
              type="button"
              onClick={() => {
                setQ(sq);
                void runSearch(sq);
              }}
              className="text-left px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded cursor-pointer"
            >
              {sq}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-slate-100 text-xs">
          <input
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            placeholder="Supplier name"
            className="px-2.5 py-1.5 border border-slate-200 rounded-md"
          />
          <input
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            placeholder="Currency (USD)"
            className="px-2.5 py-1.5 border border-slate-200 rounded-md font-mono uppercase"
          />
          <select
            value={docType}
            onChange={(e) => setDocType(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-200 rounded-md bg-white"
          >
            <option value="">Any Type</option>
            <option value=".pdf">PDF</option>
            <option value=".png">PNG</option>
            <option value=".jpg">JPG</option>
            <option value=".tiff">TIFF</option>
            <option value=".xlsx">XLSX</option>
            <option value=".csv">CSV</option>
          </select>
          <input
            type="number"
            value={minTax}
            onChange={(e) => setMinTax(e.target.value)}
            placeholder="Tax > ($)"
            className="px-2.5 py-1.5 border border-slate-200 rounded-md font-mono tabular-nums"
          />
          <input
            type="number"
            value={minTotal}
            onChange={(e) => setMinTotal(e.target.value)}
            placeholder="Total >= ($)"
            className="px-2.5 py-1.5 border border-slate-200 rounded-md font-mono tabular-nums"
          />
          <label className="inline-flex items-center gap-2 px-2.5 py-1.5 border border-slate-200 rounded-md cursor-pointer">
            <input
              type="checkbox"
              checked={excelMismatchOnly}
              onChange={(e) => setExcelMismatchOnly(e.target.checked)}
            />
            <span>Excel mismatch</span>
          </label>
        </div>
      </form>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {appliedFilters && Object.keys(appliedFilters).length > 0 && (
        <div className="text-xs text-slate-500 font-mono">
          Active structured filters: {JSON.stringify(appliedFilters)}
        </div>
      )}

      {hasSearched && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-800">
            Search Results ({results.length})
          </div>
          <div className="divide-y divide-slate-100">
            {results.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No matching documents found.
              </div>
            ) : (
              results.map((r) => (
                <div
                  key={r.document_id}
                  onClick={() => onInspectDocument(r.document_id)}
                  className="p-4 hover:bg-slate-50 cursor-pointer flex flex-wrap items-start justify-between gap-4"
                >
                  <div className="space-y-1 max-w-2xl">
                    <div className="text-sm font-semibold text-slate-900">{r.original_filename}</div>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                      <span className="font-mono">{r.invoice_number || 'No Invoice #'}</span>
                      <span>·</span>
                      <span>{r.supplier_name || 'Unknown Supplier'}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        Tax: {r.tax !== null ? r.tax.toFixed(2) : '—'}
                      </span>
                      <span>·</span>
                      <span className="font-mono tabular-nums font-semibold text-slate-800">
                        Total: {r.total !== null ? `${r.total.toFixed(2)} ${r.currency || ''}` : '—'}
                      </span>
                    </div>
                    {r.matched_snippet && (
                      <p className="text-xs text-slate-600 line-clamp-2 pt-1">{r.matched_snippet}</p>
                    )}
                  </div>

                  <div className="flex flex-col items-end gap-1.5">
                    <StatusLabel status={r.status} />
                    {r.similarity_score !== null && (
                      <span className="text-[11px] font-mono tabular-nums text-cyan-700">
                        Relevance: {(r.similarity_score * 100).toFixed(1)}%
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
