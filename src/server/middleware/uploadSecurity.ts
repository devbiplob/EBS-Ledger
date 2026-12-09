import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import {
  ALLOWED_EXTENSIONS,
  MAX_FILE_SIZE_BYTES,
  UPLOAD_DIR,
  ensureStorageDirectories,
} from '../config/env.ts';

ensureStorageDirectories();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureStorageDirectories();
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '';
    const uniqueName = `${Date.now()}-${crypto.randomUUID()}${safeExt}`;
    cb(null, uniqueName);
  },
});

export const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 25,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      cb(
        new Error(
          `Unsupported file type "${ext}". Allowed formats: PDF, JPG, JPEG, PNG, WEBP, TIFF, XLSX, XLS, CSV.`
        )
      );
      return;
    }
    cb(null, true);
  },
});

export function resolveSafeStoragePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  const safeBase = path.resolve(UPLOAD_DIR) + path.sep;
  if (!resolved.startsWith(safeBase)) {
    throw new Error('Invalid storage path outside upload boundary.');
  }
  return resolved;
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const safePath = resolveSafeStoragePath(filePath);
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(safePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function isSupportedRasterImageHeader(header: Buffer): boolean {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    header.length >= 8 &&
    header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  // JPEG: FF D8 FF
  const isJpeg = header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  // TIFF: II*\0 or MM\0*
  const isTiff =
    header.length >= 4 &&
    ((header[0] === 0x49 && header[1] === 0x49 && header[2] === 0x2a && header[3] === 0x00) ||
      (header[0] === 0x4d && header[1] === 0x4d && header[2] === 0x00 && header[3] === 0x2a));
  // WebP: RIFF....WEBP
  const isWebp =
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP';
  // GIF: GIF87a / GIF89a
  const isGif =
    header.length >= 6 &&
    (header.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      header.subarray(0, 6).toString('ascii') === 'GIF89a');
  // BMP: BM
  const isBmp = header.length >= 2 && header[0] === 0x42 && header[1] === 0x4d;
  // AVIF / HEIC: ....ftyp(avif|avis|heic|heix|mif1)
  const isAvifHeic =
    header.length >= 12 &&
    header.subarray(4, 8).toString('ascii') === 'ftyp' &&
    ['avif', 'avis', 'heic', 'heix', 'mif1'].includes(header.subarray(8, 12).toString('ascii'));

  return isPng || isJpeg || isTiff || isWebp || isGif || isBmp || isAvifHeic;
}

export function verifyMagicBytes(filePath: string, ext: string): { valid: boolean; reason?: string } {
  const safePath = resolveSafeStoragePath(filePath);
  const fd = fs.openSync(safePath, 'r');
  try {
    const stats = fs.fstatSync(fd);
    if (stats.size === 0) {
      return { valid: false, reason: 'Uploaded file is empty (0 bytes).' };
    }
    const header = Buffer.alloc(Math.min(512, stats.size));
    fs.readSync(fd, header, 0, header.length, 0);

    if (ext === '.pdf') {
      const ascii = header.subarray(0, 16).toString('latin1');
      if (!ascii.includes('%PDF-')) {
        return { valid: false, reason: 'File does not contain a valid PDF header (%PDF-).' };
      }
      return { valid: true };
    }

    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') {
      if (!isSupportedRasterImageHeader(header)) {
        return {
          valid: false,
          reason: `File "${ext}" does not contain a valid raster image signature (PNG, JPEG, WebP, TIFF, GIF, or BMP).`,
        };
      }
      return { valid: true };
    }

    if (ext === '.tif' || ext === '.tiff') {
      const isLittleEndian = header[0] === 0x49 && header[1] === 0x49 && header[2] === 0x2a && header[3] === 0x00;
      const isBigEndian = header[0] === 0x4d && header[1] === 0x4d && header[2] === 0x00 && header[3] === 0x2a;
      if (!isLittleEndian && !isBigEndian) {
        return { valid: false, reason: 'File does not match TIFF signature.' };
      }
      return { valid: true };
    }

    if (ext === '.xlsx') {
      // XLSX is a ZIP archive starting with PK\x03\x04
      if (header[0] !== 0x50 || header[1] !== 0x4b) {
        return { valid: false, reason: 'File does not match XLSX (ZIP) signature.' };
      }
      return { valid: true };
    }

    if (ext === '.xls') {
      // Legacy XLS can be OLE2 compound binary (\xD0\xCF\x11\xE0) or XML/HTML/TSV export
      const isOle2 =
        header[0] === 0xd0 && header[1] === 0xcf && header[2] === 0x11 && header[3] === 0xe0;
      const isTextXml = header.toString('utf8').trimStart().startsWith('<');
      if (!isOle2 && !isTextXml) {
        return { valid: false, reason: 'File does not match XLS binary or XML header.' };
      }
      return { valid: true };
    }

    if (ext === '.csv') {
      // Reject binary files disguised as .csv (null bytes in header)
      if (header.includes(0x00)) {
        return { valid: false, reason: 'CSV file appears to contain binary null bytes.' };
      }
      return { valid: true };
    }

    return { valid: false, reason: `Unsupported extension ${ext}.` };
  } finally {
    fs.closeSync(fd);
  }
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name).replace(/[^\w.\- ()]/g, '_');
  return base.slice(0, 180) || 'document';
}
