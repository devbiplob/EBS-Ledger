import React, { useEffect, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { api } from '../../services/api.ts';
import { ProcessingJobRecord } from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

type EnrichedJob = ProcessingJobRecord & {
  file_extension: string;
  total_pages: number;
  processed_pages: number;
};

export const JobsView: React.FC = () => {
  const [jobs, setJobs] = useState<EnrichedJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = async () => {
    setError(null);
    try {
      const res = await api.listJobs();
      setJobs(Array.isArray(res?.jobs) ? res.jobs : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load processing jobs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadJobs();
    const timer = setInterval(() => void loadJobs(), 4000);
    return () => clearInterval(timer);
  }, []);

  const handleRetry = async (documentId: string) => {
    try {
      await api.reprocessDocument(documentId);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reprocess job.');
    }
  };

  const calcDuration = (start: string | null, end: string | null): string => {
    if (!start || !end) return '—';
    const ms = new Date(end + 'Z').getTime() - new Date(start + 'Z').getTime();
    if (!Number.isFinite(ms) || ms < 0) return '—';
    return `${(ms / 1000).toFixed(2)}s`;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Processing History & Job Queue</h2>
          <p className="text-sm text-slate-500">
            Monitor background OCR/AI execution, page progress, durations, and retry failed jobs.
          </p>
        </div>

        <button
          onClick={() => void loadJobs()}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <th className="py-2.5 px-4">Document</th>
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Pages</th>
                <th className="py-2.5 px-4 text-right">Progress</th>
                <th className="py-2.5 px-4 text-right">Duration</th>
                <th className="py-2.5 px-4">Error Message</th>
                <th className="py-2.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    Loading job queue...
                  </td>
                </tr>
              ) : jobs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    No processing jobs recorded yet.
                  </td>
                </tr>
              ) : (
                jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-medium text-slate-900 max-w-xs truncate">
                      {job.original_filename || job.document_id}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{job.job_type}</td>
                    <td className="py-2.5 px-4">
                      <StatusLabel status={job.status} />
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {job.processed_pages}/{job.total_pages}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                      {job.progress_percent}%
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                      {calcDuration(job.started_at, job.completed_at)}
                    </td>
                    <td className="py-2.5 px-4 text-red-700 max-w-xs truncate">
                      {job.error_message || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      <button
                        onClick={() => void handleRetry(job.document_id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reprocess</span>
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
