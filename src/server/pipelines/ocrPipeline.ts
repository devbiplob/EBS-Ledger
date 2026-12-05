import sharp from 'sharp';
import { createWorker, Worker } from 'tesseract.js';
import { resolveSafeStoragePath } from '../middleware/uploadSecurity.ts';

export interface OcrPageOutput {
  pageNumber: number;
  sourceType: 'image_ocr' | 'tiff_frame' | 'scanned_pdf_ocr';
  text: string;
  confidence: number | null;
  status: 'completed' | 'warning' | 'failed';
  warningMessage?: string;
}

let workerPromise: Promise<Worker> | null = null;

async function getOcrWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng').catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export async function terminateOcrWorker(): Promise<void> {
  if (workerPromise) {
    const worker = await workerPromise;
    await worker.terminate();
    workerPromise = null;
  }
}

export async function preprocessImageBuffer(inputBuffer: Buffer): Promise<Buffer> {
  const image = sharp(inputBuffer, { failOn: 'truncated' });
  const meta = await image.metadata();

  let pipeline = image
    .rotate() // Auto-orient based on EXIF
    .grayscale()
    .normalize()
    .median(3)
    .sharpen();

  // Upscale low-resolution scans so Tesseract has crisp character height
  if (meta.width && meta.width < 1200) {
    const scale = Math.min(3, Math.ceil(1400 / meta.width));
    pipeline = pipeline.resize({
      width: meta.width * scale,
      kernel: sharp.kernel.lanczos3,
    });
  }

  return pipeline.png().toBuffer();
}

export async function recognizeBufferWithOcr(
  inputBuffer: Buffer,
  pageNumber: number,
  sourceType: OcrPageOutput['sourceType'],
  lowConfidenceThreshold: number
): Promise<OcrPageOutput> {
  try {
    const preprocessed = await preprocessImageBuffer(inputBuffer);
    const worker = await getOcrWorker();
    const result = await worker.recognize(preprocessed);
    const rawText = (result.data.text || '').trim();
    const confidence =
      typeof result.data.confidence === 'number' && !Number.isNaN(result.data.confidence)
        ? Math.round(result.data.confidence * 100) / 100
        : null;

    if (!rawText) {
      return {
        pageNumber,
        sourceType,
        text: '',
        confidence,
        status: 'warning',
        warningMessage: `No readable text detected by OCR on page ${pageNumber}.`,
      };
    }

    if (confidence !== null && confidence < lowConfidenceThreshold) {
      return {
        pageNumber,
        sourceType,
        text: rawText,
        confidence,
        status: 'warning',
        warningMessage: `Low OCR confidence (${confidence}%) on page ${pageNumber}.`,
      };
    }

    return {
      pageNumber,
      sourceType,
      text: rawText,
      confidence,
      status: 'completed',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'OCR processing failed';
    return {
      pageNumber,
      sourceType,
      text: '',
      confidence: null,
      status: 'failed',
      warningMessage: msg,
    };
  }
}

export async function processImageFile(
  filePath: string,
  ext: string,
  lowConfidenceThreshold: number,
  onPage?: (page: OcrPageOutput, totalPages: number) => void | Promise<void>
): Promise<{ totalPages: number; pages: OcrPageOutput[] }> {
  const safePath = resolveSafeStoragePath(filePath);
  const isTiff = ext === '.tif' || ext === '.tiff';

  if (isTiff) {
    // Inspect frame count without decoding all frames at once
    const meta = await sharp(safePath, { pages: -1 }).metadata();
    const totalPages = Math.max(1, meta.pages ?? 1);
    const pages: OcrPageOutput[] = [];

    for (let idx = 0; idx < totalPages; idx++) {
      const frameBuffer = await sharp(safePath, { page: idx }).png().toBuffer();
      const pageOut = await recognizeBufferWithOcr(
        frameBuffer,
        idx + 1,
        'tiff_frame',
        lowConfidenceThreshold
      );
      pages.push(pageOut);
      if (onPage) {
        await onPage(pageOut, totalPages);
      }
    }

    return { totalPages, pages };
  }

  // Single JPG / PNG
  const fileBuffer = await sharp(safePath).toBuffer();
  const pageOut = await recognizeBufferWithOcr(
    fileBuffer,
    1,
    'image_ocr',
    lowConfidenceThreshold
  );
  if (onPage) {
    await onPage(pageOut, 1);
  }
  return { totalPages: 1, pages: [pageOut] };
}
