export type UserRole = 'admin' | 'reviewer' | 'viewer';

export type DocumentStatus =
  | 'Uploaded'
  | 'Queued'
  | 'Processing'
  | 'Completed'
  | 'Completed with Warnings'
  | 'Failed'
  | 'Manual Review Required';

export type ValidationStatus = 'passed' | 'warnings' | 'failed' | 'pending';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'retrying';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  created_at: string;
}

export interface DocumentRecord {
  id: string;
  uploaded_by: string;
  original_filename: string;
  storage_path: string;
  mime_type: string;
  file_extension: string;
  file_size_bytes: number;
  sha256_hash: string;
  status: DocumentStatus;
  total_pages: number;
  processed_pages: number;
  is_duplicate_file: boolean;
  duplicate_of_document_id: string | null;
  error_summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentPageRecord {
  id: string;
  document_id: string;
  page_number: number;
  source_type: 'digital_pdf' | 'scanned_pdf_ocr' | 'image_ocr' | 'tiff_frame' | 'spreadsheet_sheet' | 'csv_table';
  ocr_confidence: number | null;
  status: 'completed' | 'warning' | 'failed';
  processed_at: string;
}

export interface ExtractedTextRecord {
  id: string;
  document_id: string;
  page_id: string | null;
  page_number: number;
  raw_text: string;
  structured_sheets_json: string | null;
  char_count: number;
  created_at: string;
}

export interface InvoiceLineItem {
  id?: string;
  invoice_id?: string;
  line_index: number;
  description: string | null;
  quantity: number | null;
  unit_price: number | null;
  amount: number | null;
  source_page: number | null;
}

export interface InvoiceRecord {
  id: string;
  document_id: string;
  invoice_number: string | null;
  invoice_date: string | null;
  supplier_name: string | null;
  customer_name: string | null;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  currency: string | null;
  extraction_status: string;
  extraction_confidence: number | null;
  source_pages: number[];
  uncertain_fields: string[];
  raw_ai_json: Record<string, unknown> | null;
  validation_status: ValidationStatus;
  requires_review: boolean;
  line_items: InvoiceLineItem[];
  created_at: string;
  updated_at: string;
}

export interface ValidationErrorRecord {
  id: string;
  document_id: string;
  invoice_id: string;
  rule_code: string;
  severity: 'error' | 'warning';
  field_name: string;
  message: string;
  expected_value: number | null;
  actual_value: number | null;
  difference: number | null;
  resolved: boolean;
  created_at: string;
}

export interface FieldComparisonItem {
  field: string;
  primary_value: string | number | null;
  secondary_value: string | number | null;
  difference: number | null;
  status: 'match' | 'mismatch' | 'missing';
}

export interface VerificationInvoiceComparison {
  invoice_number: string;
  primary_document_id: string | null;
  secondary_document_id: string | null;
  fields: Record<string, FieldComparisonItem>;
  line_item_issues: string[];
  overall_status: 'match' | 'requires_review' | 'missing_in_primary' | 'missing_in_secondary';
}

export interface VerificationResultRecord {
  id: string;
  comparison_type: 'PDF_TO_PDF' | 'PDF_TO_EXCEL';
  primary_document_id: string;
  secondary_document_id: string;
  primary_filename?: string;
  secondary_filename?: string;
  invoice_number: string | null;
  overall_status: 'matched' | 'requires_review' | 'mismatched';
  comparisons: VerificationInvoiceComparison[];
  summary: {
    total_records_compared: number;
    matched_count: number;
    mismatch_count: number;
    missing_count: number;
  };
  created_at: string;
}

export interface ProcessingJobRecord {
  id: string;
  document_id: string;
  original_filename?: string;
  job_type: 'full_pipeline' | 'reprocess';
  status: JobStatus;
  attempt_count: number;
  max_attempts: number;
  progress_percent: number;
  error_message: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface ProcessingHistoryRecord {
  id: string;
  document_id: string;
  job_id: string;
  stage: string;
  status: 'started' | 'completed' | 'warning' | 'failed';
  duration_ms: number;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface ManualCorrectionRecord {
  id: string;
  document_id: string;
  invoice_id: string;
  corrected_by: string;
  corrected_by_email?: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  reason: string | null;
  created_at: string;
}

export interface DashboardStats {
  total_documents: number;
  processed_documents: number;
  pending_documents: number;
  failed_documents: number;
  review_required_documents: number;
  warning_documents: number;
  total_invoices: number;
  unresolved_validation_errors: number;
  total_verifications: number;
  avg_processing_ms: number | null;
  status_breakdown: Array<{ status: string; count: number }>;
  type_breakdown: Array<{ extension: string; count: number }>;
  recent_jobs: ProcessingJobRecord[];
}
