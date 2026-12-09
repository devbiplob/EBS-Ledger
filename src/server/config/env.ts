import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const WORKSPACE_ROOT = process.cwd();

export const STORAGE_ROOT = path.resolve(WORKSPACE_ROOT, 'storage');
export const UPLOAD_DIR = path.resolve(STORAGE_ROOT, 'uploads');

export function getDbPath(): string {
  return process.env.DOCINTEL_DB_PATH
    ? path.resolve(WORKSPACE_ROOT, process.env.DOCINTEL_DB_PATH)
    : path.resolve(STORAGE_ROOT, 'docintel.db');
}

export function ensureStorageDirectories(): void {
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

export const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.tif',
  '.tiff',
  '.xlsx',
  '.xls',
  '.csv',
]);

export const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB per file

// Ephemeral fallback signing key when SESSION_SECRET is not provided via environment
const EPHEMERAL_SIGNING_KEY = crypto.randomBytes(32).toString('hex');

export function getTokenSecret(): string {
  return process.env.SESSION_SECRET || EPHEMERAL_SIGNING_KEY;
}

export interface AppPreferences {
  roundingTolerance: number;
  workerConcurrency: number;
  maxJobAttempts: number;
  ocrLowConfidenceThreshold: number;
}

export const defaultPreferences: AppPreferences = {
  roundingTolerance: 0.02,
  workerConcurrency: 2,
  maxJobAttempts: 3,
  ocrLowConfidenceThreshold: 65,
};
