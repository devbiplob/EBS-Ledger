import fs from 'fs';
import sharp from 'sharp';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { resolveSafeStoragePath } from '../middleware/uploadSecurity.ts';
import { recognizeBufferWithOcr } from './ocrPipeline.ts';

export interface PdfPageResult {
  pageNumber: number;
  sourceType: 'digital_pdf' | 'scanned_pdf_ocr';
  text: string;
  ocrConfidence: number | null;
  status: 'completed' | 'warning' | 'failed';
  warningMessage?: string;
}

class FileStreamRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private fd: number;
  public rangeReadCalls = 0;
  public bytesReadTotal = 0;

  constructor(length: number, fd: number) {
    super(length, null);
    this.fd = fd;
  }

  override requestDataRange(begin: number, end: number): void {
    const size = Math.max(0, end - begin);
    const buf = Buffer.alloc(size);
    fs.read(this.fd, buf, 0, size, begin, (err, bytesRead) => {
      if (err) {
        this.abort();
        return;
      }
      this.rangeReadCalls++;
      this.bytesReadTotal += bytesRead;
      const chunk = new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
      this.onDataRange(begin, chunk);
    });
  }
}

interface TextItemLike {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
}

function reconstructTextLines(items: TextItemLike[]): string {
  const lines: Array<{ y: number; tokens: Array<{ x: number; text: string }> }> = [];

  for (const item of items) {
    const text = item.str ?? '';
    if (!text.trim()) continue;
    const x = item.transform?.[4] ?? 0;
    const y = item.transform?.[5] ?? 0;

    let line = lines.find((l) => Math.abs(l.y - y) <= 3);
    if (!line) {
      line = { y, tokens: [] };
      lines.push(line);
    }
    line.tokens.push({ x, text });
  }

  // Sort top-to-bottom (higher Y is higher on PDF page) and left-to-right
  lines.sort((a, b) => b.y - a.y);
  return lines
    .map((l) =>
      l.tokens
        .sort((a, b) => a.x - b.x)
        .map((t) => t.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean)
    .join('\n');
}

async function extractEmbeddedImagesFromPage(
  page: pdfjsLib.PDFPageProxy
): Promise<Buffer[]> {
  const opList = await page.getOperatorList();
  const OPS = pdfjsLib.OPS;
  const imageNames = new Set<string>();

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    if (fn === OPS.paintImageXObject || fn === OPS.paintImageMaskXObject) {
      const name = opList.argsArray[i]?.[0];
      if (typeof name === 'string') {
        imageNames.add(name);
      }
    }
  }

  const buffers: Buffer[] = [];
  for (const name of imageNames) {
    try {
      const imgObj = await new Promise<unknown>((resolve) => {
        if (page.objs.has(name)) {
          resolve(page.objs.get(name));
        } else {
          page.objs.get(name, (obj: unknown) => resolve(obj));
        }
      });

      const img = imgObj as {
        width?: number;
        height?: number;
        data?: Uint8Array | Uint8ClampedArray;
        kind?: number;
      } | null;

      if (!img || !img.width || !img.height || !img.data) continue;

      const pixelCount = img.width * img.height;
      let channels: 1 | 3 | 4 = 4;
      if (img.data.length === pixelCount * 3) {
        channels = 3;
      } else if (img.data.length === pixelCount) {
        channels = 1;
      } else if (img.data.length !== pixelCount * 4) {
        continue;
      }

      const pngBuffer = await sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), {
        raw: {
          width: img.width,
          height: img.height,
          channels,
        },
      })
        .png()
        .toBuffer();

      buffers.push(pngBuffer);
    } catch {
      // Skip malformed image object and continue checking remaining images
    }
  }

  return buffers;
}

export async function processPdfFile(
  filePath: string,
  lowConfidenceThreshold: number,
  onTotalPages?: (totalPages: number) => void | Promise<void>,
  onPage?: (page: PdfPageResult, totalPages: number) => void | Promise<void>
): Promise<{
  totalPages: number;
  pages: PdfPageResult[];
  streamingStats: { fileSizeBytes: number; rangeReadCalls: number; bytesReadTotal: number };
}> {
  const safePath = resolveSafeStoragePath(filePath);
  const stats = fs.statSync(safePath);
  const fd = fs.openSync(safePath, 'r');

  let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
  try {
    const rangeTransport = new FileStreamRangeTransport(stats.size, fd);
    loadingTask = pdfjsLib.getDocument({
      range: rangeTransport,
      rangeChunkSize: 65536,
      disableAutoFetch: true,
      disableStream: true,
      verbosity: 0,
      disableFontFace: true,
      useSystemFonts: false,
    });

    const pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;

    if (onTotalPages) {
      await onTotalPages(totalPages);
    }

    const pages: PdfPageResult[] = [];

    // Page-by-page streaming processing to keep RAM flat even on ~1,000-page PDFs
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      let page: pdfjsLib.PDFPageProxy | null = null;
      try {
        page = await pdfDoc.getPage(pageNumber);
        const textContent = await page.getTextContent();
        const digitalText = reconstructTextLines(textContent.items as TextItemLike[]);

        let pageResult: PdfPageResult;
        if (digitalText.replace(/\s+/g, '').length >= 20) {
          pageResult = {
            pageNumber,
            sourceType: 'digital_pdf',
            text: digitalText,
            ocrConfidence: null,
            status: 'completed',
          };
        } else {
          // Scanned PDF page fallback: extract embedded raster image(s) and run Tesseract OCR
          const imageBuffers = await extractEmbeddedImagesFromPage(page);
          if (imageBuffers.length === 0) {
            pageResult = {
              pageNumber,
              sourceType: digitalText ? 'digital_pdf' : 'scanned_pdf_ocr',
              text: digitalText,
              ocrConfidence: null,
              status: digitalText ? 'completed' : 'warning',
              warningMessage: digitalText
                ? undefined
                : `Page ${pageNumber} contains no extractable text or embedded raster image.`,
            };
          } else {
            const ocrTexts: string[] = [];
            const confidences: number[] = [];
            let hasFailure = false;
            let warningMsg: string | undefined;

            for (const buf of imageBuffers) {
              const ocrOut = await recognizeBufferWithOcr(
                buf,
                pageNumber,
                'scanned_pdf_ocr',
                lowConfidenceThreshold
              );
              if (ocrOut.text) ocrTexts.push(ocrOut.text);
              if (ocrOut.confidence !== null) confidences.push(ocrOut.confidence);
              if (ocrOut.status === 'failed') hasFailure = true;
              if (ocrOut.warningMessage) warningMsg = ocrOut.warningMessage;
            }

            const combinedText = [digitalText, ...ocrTexts].filter(Boolean).join('\n').trim();
            const avgConfidence =
              confidences.length > 0
                ? Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 100) / 100
                : null;

            pageResult = {
              pageNumber,
              sourceType: 'scanned_pdf_ocr',
              text: combinedText,
              ocrConfidence: avgConfidence,
              status:
                hasFailure && !combinedText
                  ? 'failed'
                  : !combinedText || (avgConfidence !== null && avgConfidence < lowConfidenceThreshold)
                  ? 'warning'
                  : 'completed',
              warningMessage: warningMsg,
            };
          }
        }

        pages.push(pageResult);
        if (onPage) {
          await onPage(pageResult, totalPages);
        }
      } finally {
        if (page) {
          page.cleanup();
        }
      }
    }

    return {
      totalPages,
      pages,
      streamingStats: {
        fileSizeBytes: stats.size,
        rangeReadCalls: rangeTransport.rangeReadCalls,
        bytesReadTotal: rangeTransport.bytesReadTotal,
      },
    };
  } finally {
    if (loadingTask) {
      await loadingTask.destroy();
    }
    fs.closeSync(fd);
  }
}
