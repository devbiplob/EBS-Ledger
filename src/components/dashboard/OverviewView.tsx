import React, { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { RefreshCw, Upload } from 'lucide-react';
import { api } from '../../services/api.ts';
import { DashboardStats } from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface OverviewViewProps {
  onNavigate: (tab: string, documentId?: string) => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({ onNavigate }) => {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStats = async () => {
    setError(null);
    try {
      const data = await api.getDashboardStats();
      setStats(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard metrics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStats();
    const timer = setInterval(() => {
      void loadStats();
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (error || !stats) {
    return (
      <div className="bg-white border border-red-200 rounded-lg p-6 text-sm text-red-700">
        {error || 'Metrics unavailable.'}
      </div>
    );
  }

  const kpis = [
    { label: 'Total Documents', value: stats.total_documents ?? 0, tone: 'text-slate-900' },
    { label: 'Processed', value: stats.processed_documents ?? 0, tone: 'text-emerald-700' },
    { label: 'Pending / Active', value: stats.pending_documents ?? 0, tone: 'text-cyan-700' },
    { label: 'Review Required', value: stats.review_required_documents ?? 0, tone: 'text-amber-700' },
    { label: 'Failed', value: stats.failed_documents ?? 0, tone: 'text-red-700' },
  ];

  const statusBreakdown = Array.isArray(stats.status_breakdown) ? stats.status_breakdown : [];
  const typeBreakdown = Array.isArray(stats.type_breakdown) ? stats.type_breakdown : [];
  const recentJobs = Array.isArray(stats.recent_jobs) ? stats.recent_jobs : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Operations Overview</h2>
          <p className="text-sm text-slate-500">
            Live throughput, validation alerts, and processing durations from database records.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void loadStats()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            onClick={() => onNavigate('upload')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload Documents</span>
          </button>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {kpis.map((item) => (
          <div key={item.label} className="bg-white border border-slate-200 rounded-lg p-4">
            <div className="text-xs font-medium text-slate-500">{item.label}</div>
            <div className={`mt-2 text-2xl font-bold font-mono tabular-nums ${item.tone}`}>
              {item.value}
            </div>
          </div>
        ))}
      </div>

      {/* Secondary Aggregations */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Extracted Invoices</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
            {stats.total_invoices ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Unresolved Validation Issues</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-amber-700">
            {stats.unresolved_validation_errors ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Cross-Verification Reports</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
            {stats.total_verifications ?? 0}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Avg. Job Duration</div>
          <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-slate-900">
            {stats.avg_processing_ms !== null && stats.avg_processing_ms !== undefined
              ? `${(stats.avg_processing_ms / 1000).toFixed(2)}s`
              : '—'}
          </div>
        </div>
      </div>

      {(stats.total_documents ?? 0) === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
          <h3 className="text-base font-semibold text-slate-900">No documents processed yet</h3>
          <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
            Upload PDF invoices, scanned images, TIFFs, Excel workbooks, or CSV ledgers to start
            automated extraction, financial validation, and cross-document verification.
          </p>
          <button
            onClick={() => onNavigate('upload')}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-cyan-700 hover:bg-cyan-800 rounded-lg cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload First Batch</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-900 mb-4">Document Status Distribution</h3>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={statusBreakdown}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="status" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#0e7490" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-900 mb-4">Ingested Formats</h3>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={typeBreakdown}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="extension" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="count" fill="#0f172a" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Recent Processing Jobs */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Recent Background Jobs</h3>
          <button
            onClick={() => onNavigate('jobs')}
            className="text-xs font-medium text-cyan-700 hover:text-cyan-800 cursor-pointer"
          >
            View all jobs
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Document</th>
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Progress</th>
                <th className="py-2.5 px-4 text-right">Attempts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {recentJobs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 px-4 text-center text-slate-500">
                    No processing jobs recorded.
                  </td>
                </tr>
              ) : (
                recentJobs.map((job) => (
                  <tr
                    key={job.id}
                    onClick={() => onNavigate('extraction', job.document_id)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="py-2.5 px-4 font-medium text-slate-900 max-w-xs truncate">
                      {job.original_filename || job.document_id}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{job.job_type}</td>
                    <td className="py-2.5 px-4">
                      <StatusLabel status={job.status} />
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700">
                      {job.progress_percent}%
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {job.attempt_count}/{job.max_attempts}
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
