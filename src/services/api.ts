import {
  AuthUser,
  DashboardStats,
  DocumentRecord,
  InvoiceRecord,
  ManualCorrectionRecord,
  ProcessingHistoryRecord,
  ProcessingJobRecord,
  UserRole,
  ValidationErrorRecord,
  VerificationResultRecord,
} from '../types/index.ts';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

let authTokenMemory: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  authTokenMemory = token;
}

export function getAuthToken(): string | null {
  return authTokenMemory;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  const hadToken = Boolean(authTokenMemory);
  if (authTokenMemory) {
    headers.set('Authorization', `Bearer ${authTokenMemory}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(apiUrl(url), {
    ...options,
    headers,
  });

  const rawText = await res.text().catch(() => '');
  let data: Record<string, unknown> = {};
  let parsedOk = false;
  try {
    const parsed = rawText ? JSON.parse(rawText) : {};
    if (parsed && typeof parsed === 'object') {
      data = parsed as Record<string, unknown>;
      parsedOk = true;
    }
  } catch {
    data = {};
  }
  if (!res.ok) {
    if (res.status === 401 && hadToken && !url.startsWith('/api/auth/login') && unauthorizedHandler) {
      unauthorizedHandler();
    }
    const errMsg = typeof data.error === 'string' && data.error ? data.error : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  if (!parsedOk) {
    throw new Error('Server returned an unexpected non-JSON response. Please refresh and sign in again.');
  }
  return data as T;
}

export const api = {
  getAuthStatus: () =>
    apiFetch<{ initialized: boolean; requires_bootstrap: boolean; env_passcode_mode: boolean }>(
      '/api/auth/status'
    ),

  bootstrapAdmin: (payload: { email: string; full_name: string; password: string }) =>
    apiFetch<{ user: AuthUser; token: string }>('/api/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    apiFetch<{ user: AuthUser; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMe: () => apiFetch<{ user: AuthUser }>('/api/auth/me'),

  listUsers: () => apiFetch<{ users: AuthUser[] }>('/api/auth/users'),

  createUser: (payload: { email: string; full_name: string; password: string; role: UserRole }) =>
    apiFetch<{ user: AuthUser }>('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getUserCredentials: (id: string) =>
    apiFetch<{ revealable: boolean; email: string; password: string | null }>(
      `/api/auth/users/${id}/credentials`
    ),

  resetUserPassword: (id: string, password: string) =>
    apiFetch<{ updated: boolean; id: string; email: string }>(`/api/auth/users/${id}/password`, {
      method: 'PATCH',
      body: JSON.stringify({ password }),
    }),

  deleteUser: (id: string) =>
    apiFetch<{ deleted: boolean; id: string; email: string }>(`/api/auth/users/${id}`, {
      method: 'DELETE',
    }),

  getDashboardStats: () => apiFetch<DashboardStats>('/api/dashboard/stats'),

  uploadDocuments: (files: File[], onProgress?: (pct: number) => void) =>
    new Promise<{
      accepted: Array<{
        document_id: string;
        job_id: string | null;
        original_filename: string;
        status: string;
        is_duplicate_file: boolean;
        duplicate_of_document_id: string | null;
      }>;
      rejected: Array<{ original_filename: string; error: string }>;
    }>((resolve, reject) => {
      const formData = new FormData();
      files.forEach((f) => formData.append('files', f));

      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiUrl('/api/documents/upload'));
      if (authTokenMemory) {
        xhr.setRequestHeader('Authorization', `Bearer ${authTokenMemory}`);
      }
      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && onProgress) {
          onProgress(Math.round((evt.loaded / evt.total) * 100));
        }
      };
      xhr.onload = () => {
        if (xhr.status === 401 && authTokenMemory && unauthorizedHandler) {
          unauthorizedHandler();
        }
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(parsed);
          } else {
            const rejectedMsg =
              Array.isArray(parsed.rejected) && parsed.rejected.length > 0
                ? parsed.rejected
                    .map((r: { original_filename?: string; error?: string }) =>
                      r.original_filename && r.error ? `${r.original_filename}: ${r.error}` : r.error
                    )
                    .filter(Boolean)
                    .join(' | ')
                : '';
            reject(new Error(parsed.error || rejectedMsg || `Upload failed (${xhr.status})`));
          }
        } catch {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during file upload.'));
      xhr.send(formData);
    }),

  listDocuments: (params?: { status?: string; ext?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.ext) qs.set('ext', params.ext);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{
      documents: Array<
        DocumentRecord & {
          invoice_id?: string | null;
          invoice_number?: string | null;
          supplier_name?: string | null;
          total?: number | null;
          currency?: string | null;
          validation_status?: string | null;
          requires_review?: number | boolean | null;
        }
      >;
    }>(`/api/documents${suffix}`);
  },

  getDocumentStatus: (id: string) =>
    apiFetch<{ document: DocumentRecord; job: ProcessingJobRecord | null }>(
      `/api/documents/${encodeURIComponent(id)}/status`
    ),

  getDocumentResult: (id: string) =>
    apiFetch<{
      document: DocumentRecord;
      invoice: InvoiceRecord | null;
      pages: Array<{
        id: string;
        page_number: number;
        source_type: string;
        ocr_confidence: number | null;
        status: string;
        raw_text: string | null;
        structured_sheets_json: string | null;
        char_count: number;
      }>;
      validation_errors: ValidationErrorRecord[];
      manual_corrections: ManualCorrectionRecord[];
      processing_history: ProcessingHistoryRecord[];
    }>(`/api/documents/${encodeURIComponent(id)}/result`),

  saveManualCorrection: (
    id: string,
    payload: {
      invoice_number?: string | null;
      invoice_date?: string | null;
      supplier_name?: string | null;
      customer_name?: string | null;
      subtotal?: number | null;
      tax?: number | null;
      total?: number | null;
      currency?: string | null;
      reason?: string;
      line_items?: Array<{
        description: string | null;
        quantity: number | null;
        unit_price: number | null;
        amount: number | null;
        source_page?: number | null;
      }>;
    }
  ) =>
    apiFetch<{
      validation_status: string;
      requires_review: boolean;
      document_status: string;
      validation_errors: ValidationErrorRecord[];
    }>(`/api/documents/${encodeURIComponent(id)}/correction`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  reprocessDocument: (id: string) =>
    apiFetch<{ document_id: string; job_id: string; status: string }>(
      `/api/documents/${encodeURIComponent(id)}/reprocess`,
      { method: 'POST' }
    ),

  deleteDocument: (id: string) =>
    apiFetch<{ deleted: boolean; document_id: string; original_filename: string }>(
      `/api/documents/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  searchDocuments: (params: Record<string, string | number | boolean | undefined>) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        qs.set(k, String(v));
      }
    });
    return apiFetch<{
      results: Array<{
        document_id: string;
        original_filename: string;
        file_extension: string;
        status: string;
        created_at: string;
        invoice_id: string | null;
        invoice_number: string | null;
        invoice_date: string | null;
        supplier_name: string | null;
        customer_name: string | null;
        subtotal: number | null;
        tax: number | null;
        total: number | null;
        currency: string | null;
        validation_status: string | null;
        requires_review: boolean;
        similarity_score: number | null;
        matched_snippet: string | null;
      }>;
      applied_filters: Record<string, unknown>;
    }>(`/api/documents/search?${qs.toString()}`);
  },

  verifyPdfToPdf: (documentIds: string[]) =>
    apiFetch<{ verification: VerificationResultRecord }>('/api/verification/pdf-pdf', {
      method: 'POST',
      body: JSON.stringify({ document_ids: documentIds }),
    }),

  verifyPdfToExcel: (pdfDocumentIds: string[], excelDocumentId: string) =>
    apiFetch<{ verification: VerificationResultRecord }>('/api/verification/pdf-excel', {
      method: 'POST',
      body: JSON.stringify({
        pdf_document_ids: pdfDocumentIds,
        excel_document_id: excelDocumentId,
      }),
    }),

  listVerifications: () =>
    apiFetch<{ verifications: VerificationResultRecord[] }>('/api/verification'),

  listValidationErrors: (params?: { unresolved?: boolean; severity?: string }) => {
    const qs = new URLSearchParams();
    if (params?.unresolved) qs.set('unresolved', 'true');
    if (params?.severity) qs.set('severity', params.severity);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{
      errors: Array<
        ValidationErrorRecord & {
          original_filename: string;
          invoice_number: string | null;
          supplier_name: string | null;
          total: number | null;
          currency: string | null;
        }
      >;
    }>(`/api/validation/errors${suffix}`);
  },

  listJobs: () =>
    apiFetch<{
      jobs: Array<
        ProcessingJobRecord & {
          file_extension: string;
          total_pages: number;
          processed_pages: number;
        }
      >;
    }>('/api/jobs'),

  getSettings: () =>
    apiFetch<{
      preferences: {
        roundingTolerance: number;
        workerConcurrency: number;
        maxJobAttempts: number;
        ocrLowConfidenceThreshold: number;
      };
      gemini_configured: boolean;
      supported_formats: string[];
      max_file_size_mb: number;
    }>('/api/settings'),

  updateSettings: (payload: {
    roundingTolerance?: number;
    workerConcurrency?: number;
    maxJobAttempts?: number;
    ocrLowConfidenceThreshold?: number;
  }) =>
    apiFetch<{
      preferences: {
        roundingTolerance: number;
        workerConcurrency: number;
        maxJobAttempts: number;
        ocrLowConfidenceThreshold: number;
      };
    }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
};
