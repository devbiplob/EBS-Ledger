import React, { useEffect, useRef, useState } from 'react';
import { UploadCloud, FileText, X, CheckCircle2, AlertTriangle } from 'lucide-react';
import { api } from '../../services/api.ts';
import { DocumentRecord, ProcessingJobRecord } from '../../types/index.ts';
import { StatusLabel } from '../common/StatusLabel.tsx';

interface UploadViewProps {
  onInspectDocument: (documentId: string) => void;
}

const SUPPORTED_EXTS = ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.xlsx', '.xls', '.csv'];

export const UploadView: React.FC<UploadViewProps> = ({ onInspectDocument }) => {
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<
    Array<{
      document_id: string;
      original_filename: string;
      status: string;
      is_duplicate_file: boolean;
    }>
  >([]);
  const [rejected, setRejected] = useState<Array<{ original_filename: string; error: string }>>([]);
  const [liveStatuses, setLiveStatuses] = useState<
    Record<string, { doc: DocumentRecord; job: ProcessingJobRecord | null }>
  >({});

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const addFiles = (incoming: FileList | File[]) => {
    const list = Array.from(incoming);
    setSelectedFiles((prev) => [...prev, ...list]);
    setError(null);
  };

  const removeFile = (idx: number) => {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUpload = async () => {
    if (selectedFiles.length === 0) return;
    setUploading(true);
    setUploadPct(0);
    setError(null);
    setRejected([]);

    try {
      const res = await api.uploadDocuments(selectedFiles, (pct) => setUploadPct(pct));
      const nextAccepted = Array.isArray(res?.accepted) ? res.accepted : [];
      const nextRejected = Array.isArray(res?.rejected) ? res.rejected : [];
      setAccepted((prev) => [...nextAccepted, ...prev]);
      setRejected(nextRejected);
      setSelectedFiles([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  // Poll processing status of recently uploaded documents
  useEffect(() => {
    if (accepted.length === 0) return;
    const activeIds = accepted
      .map((a) => a.document_id)
      .filter((id) => {
        const st = liveStatuses[id]?.doc.status;
        return !st || ['Uploaded', 'Queued', 'Processing'].includes(st);
      });

    if (activeIds.length === 0) return;

    const poll = async () => {
      const updates: Record<string, { doc: DocumentRecord; job: ProcessingJobRecord | null }> = {};
      await Promise.all(
        activeIds.map(async (id) => {
          try {
            const res = await api.getDocumentStatus(id);
            updates[id] = { doc: res.document, job: res.job };
          } catch {
            // ignore transient polling error
          }
        })
      );
      if (Object.keys(updates).length > 0) {
        setLiveStatuses((prev) => ({ ...prev, ...updates }));
      }
    };

    void poll();
    const timer = setInterval(() => {
      void poll();
    }, 2000);
    return () => clearInterval(timer);
  }, [accepted, liveStatuses]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900">Document Upload & Ingestion</h2>
        <p className="text-sm text-slate-500">
          Upload multiple business documents for background OCR, spreadsheet parsing, Gemini extraction,
          and financial validation.
        </p>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files.length > 0) {
            addFiles(e.dataTransfer.files);
          }
        }}
        className={`bg-white border-2 border-dashed rounded-xl p-10 text-center transition-colors ${
          isDragging ? 'border-cyan-600 bg-cyan-50/40' : 'border-slate-300 hover:border-slate-400'
        }`}
      >
        <UploadCloud className="w-10 h-10 text-slate-400 mx-auto mb-3" />
        <p className="text-sm font-semibold text-slate-900">
          Drag and drop documents here, or select files from disk
        </p>
        <p className="text-xs text-slate-500 mt-1">
          Supported formats: PDF (including 1,000-page streaming), JPG, PNG, WEBP, Multi-page TIFF, XLSX, XLS, CSV · Max 100 MB per file
        </p>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={SUPPORTED_EXTS.join(',')}
          onChange={(e) => {
            if (e.target.files) {
              addFiles(e.target.files);
              e.target.value = '';
            }
          }}
          className="hidden"
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="mt-4 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
        >
          Choose Files
        </button>
      </div>

      {error && (
        <div className="p-3.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {error}
        </div>
      )}

      {/* Selected queue */}
      {selectedFiles.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">
              Ready to Upload ({selectedFiles.length} file{selectedFiles.length > 1 ? 's' : ''})
            </span>
            <button
              type="button"
              disabled={uploading}
              onClick={handleUpload}
              className="px-4 py-1.5 text-xs font-semibold text-white bg-cyan-700 hover:bg-cyan-800 rounded-lg disabled:opacity-60 cursor-pointer"
            >
              {uploading ? `Uploading ${uploadPct}%...` : 'Start Processing Batch'}
            </button>
          </div>

          {uploading && (
            <div className="w-full h-1.5 bg-slate-100">
              <div
                className="h-1.5 bg-cyan-600 transition-all"
                style={{ width: `${uploadPct}%` }}
              />
            </div>
          )}

          <div className="divide-y divide-slate-100">
            {selectedFiles.map((file, idx) => (
              <div key={`${file.name}-${idx}`} className="px-4 py-2.5 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5 min-w-0">
                  <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="font-medium text-slate-800 truncate">{file.name}</span>
                  <span className="text-slate-400 font-mono tabular-nums shrink-0">
                    {(file.size / 1024).toFixed(1)} KB
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => removeFile(idx)}
                  className="text-slate-400 hover:text-red-600 p-1 cursor-pointer"
                  aria-label="Remove file"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Rejected files */}
      {rejected.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-red-800">
            <AlertTriangle className="w-4 h-4" />
            <span>Rejected Files ({rejected.length})</span>
          </div>
          {rejected.map((r, i) => (
            <div key={i} className="text-xs text-red-700">
              <span className="font-semibold">{r.original_filename}:</span> {r.error}
            </div>
          ))}
        </div>
      )}

      {/* Live Batch Monitor */}
      {accepted.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <h3 className="text-xs font-semibold text-slate-900">
              Active Batch Processing Tracker
            </h3>
          </div>
          <div className="divide-y divide-slate-100">
            {accepted.map((item) => {
              const live = liveStatuses[item.document_id];
              const currentStatus = live?.doc.status ?? item.status;
              const pagesText =
                live && live.doc.total_pages > 0
                  ? `${live.doc.processed_pages}/${live.doc.total_pages} pages`
                  : '';
              const pct = live?.job?.progress_percent ?? 0;

              return (
                <div
                  key={item.document_id}
                  className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">
                      {item.original_filename}
                    </div>
                    <div className="text-slate-500 flex items-center gap-2 mt-0.5">
                      <span className="font-mono">{item.document_id.slice(0, 8)}</span>
                      {item.is_duplicate_file && (
                        <>
                          <span>·</span>
                          <span className="text-amber-700 font-medium">Duplicate checksum detected</span>
                        </>
                      )}
                      {pagesText && (
                        <>
                          <span>·</span>
                          <span className="font-mono tabular-nums">{pagesText}</span>
                        </>
                      )}
                      {live?.doc.error_summary && (
                        <>
                          <span>·</span>
                          <span className="text-red-700">{live.doc.error_summary}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-4">
                    <span className="font-mono tabular-nums text-slate-600">{pct}%</span>
                    <StatusLabel status={currentStatus} />
                    <button
                      type="button"
                      onClick={() => onInspectDocument(item.document_id)}
                      className="px-2.5 py-1 text-xs font-medium text-cyan-700 hover:text-cyan-900 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      Inspect
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
