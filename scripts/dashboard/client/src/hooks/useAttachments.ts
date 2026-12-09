import { useState, useCallback, useRef, useEffect } from 'react';
import { admitInlineAttachments, isInlineImageType, MAX_INLINE_ATTACHMENTS } from '../lib/composer-drop';
import { useSurfaceNotice } from './useSurfaceNotice';
import { isEditableKind, kindFromName } from '../lib/file-types';

// PDF.js worker (same pattern as PdfViewer.tsx); the literal URL keeps Vite emitting the asset.
const PDF_WORKER_SRC = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

// Pi SDK ImageContent format
export interface ImageAttachment {
  type: 'image';
  data: string;      // base64 (no prefix)
  mimeType: string;  // e.g. 'image/png'
}

export interface DocumentAttachment {
  type: 'document';
  name: string;
  textContent: string;
}

export type ProcessedAttachment = ImageAttachment | DocumentAttachment;

export interface AttachmentEntry {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  previewUrl: string | null;  // blob URL for images, null for docs
  status: 'processing' | 'ready' | 'error';
  error?: string;
  processed?: ProcessedAttachment;
}

const MAX_IMAGE_DIMENSION = 2000;  // Pi SDK limit

const TEXT_MIME_TYPES = new Set([
  'application/json', 'application/xml', 'application/javascript',
  'application/typescript', 'application/x-yaml',
]);

// A file the browser gave no text MIME is still text when the one file-kind
// table (lib/file-types.ts, mirrored from the server) says its extension is.
function isTextType(mimeType: string, fileName: string): boolean {
  if (mimeType.startsWith('text/')) return true;
  if (TEXT_MIME_TYPES.has(mimeType)) return true;
  const kind = kindFromName(fileName);
  return kind !== null && isEditableKind(kind);
}

function isPdfType(mimeType: string): boolean {
  return mimeType === 'application/pdf';
}

/** The types the inline path can turn into something the model reads. */
function isSupportedInline(file: File): boolean {
  return isInlineImageType(file.type) || isTextType(file.type, file.name) || isPdfType(file.type);
}

function generateId(): string {
  return 'att-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
}

/** Resize an image using Canvas API. Returns base64 string (no data: prefix). */
async function resizeImage(file: File): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(url);

      let { width, height } = img;
      const outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';

      // Only resize if larger than max dimension
      if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
        const scale = Math.min(MAX_IMAGE_DIMENSION / width, MAX_IMAGE_DIMENSION / height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Failed to get canvas context'));
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);

      const quality = outputMime === 'image/jpeg' ? 0.85 : undefined;
      const dataUrl = canvas.toDataURL(outputMime, quality);

      // Strip the data:image/...;base64, prefix
      const base64 = dataUrl.split(',')[1];
      if (!base64) {
        reject(new Error('Failed to encode image'));
        return;
      }

      resolve({ data: base64, mimeType: outputMime });
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image: ' + file.name));
    };

    img.src = url;
  });
}

/** Read a text file as UTF-8 string. */
async function readTextFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Failed to read file: ' + file.name));
    reader.readAsText(file, 'utf-8');
  });
}

const PDF_MAX_TEXT_CHARS = 200_000;
const PDF_MIN_TOTAL_CHARS = 100;
const PDF_MIN_CHARS_PER_KB = 10;
const PDF_MAX_EMPTY_PAGE_RATIO = 0.5;

/**
 * Extract text from a PDF using pdfjs-dist.
 * Returns extracted text or null if the PDF has insufficient text content
 * (e.g. scanned/image-only PDFs).
 */
async function extractPdfText(file: File): Promise<string | null> {
  try {
    // Dynamic import: pdfjs-dist (~750 KB) stays out of the entry chunk until a PDF is attached.
    const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist');
    GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;
    const arrayBuffer = await file.arrayBuffer();
    const pdf = await getDocument({ data: arrayBuffer }).promise;
    const numPages = pdf.numPages;

    const pageTexts: string[] = [];
    let totalChars = 0;
    let emptyPages = 0;

    for (let i = 1; i <= numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const pageText = content.items
        .map((item) => ('str' in item ? (item as { str: string }).str : ''))
        .join(' ')
        .trim();

      pageTexts.push(pageText);
      totalChars += pageText.length;
      if (pageText.length === 0) emptyPages++;
    }

    // Quality checks
    const fileSizeKB = file.size / 1024;
    const charsPerKB = fileSizeKB > 0 ? totalChars / fileSizeKB : 0;
    const emptyPageRatio = numPages > 0 ? emptyPages / numPages : 1;

    if (totalChars < PDF_MIN_TOTAL_CHARS) return null;
    if (charsPerKB < PDF_MIN_CHARS_PER_KB) return null;
    if (emptyPageRatio >= PDF_MAX_EMPTY_PAGE_RATIO) return null;

    // Build formatted text with page markers
    let result = '';
    for (let i = 0; i < pageTexts.length; i++) {
      if (pageTexts[i]) {
        result += `--- Page ${i + 1} ---\n${pageTexts[i]}\n\n`;
      }
    }

    // Truncate very large PDFs
    if (result.length > PDF_MAX_TEXT_CHARS) {
      result = result.slice(0, PDF_MAX_TEXT_CHARS) + '\n\n[Text truncated - PDF content exceeds 200K characters]';
    }

    return result.trim();
  } catch (err) {
    console.warn('[PDF] Text extraction failed for', file.name, '-', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Process a file into an attachment ready for sending. */
async function processFile(file: File): Promise<ProcessedAttachment> {
  if (isInlineImageType(file.type)) {
    const { data, mimeType } = await resizeImage(file);
    return { type: 'image', data, mimeType };
  }

  if (isTextType(file.type, file.name)) {
    const text = await readTextFile(file);
    return { type: 'document', name: file.name, textContent: text };
  }

  if (isPdfType(file.type)) {
    const extractedText = await extractPdfText(file);
    if (extractedText) {
      return { type: 'document', name: file.name, textContent: extractedText };
    }
    // A scanned PDF has no text to inline. It used to become a base64
    // 'pdf-fallback' the server wrote to a 1-hour temp dir -- which two of the
    // three composers never read, so the chip said 'ready' and the document was
    // dropped on send. Dropping the file on the composer saves the real file,
    // so the honest answer here is to fail this attachment and say so.
    throw new Error(`No text could be extracted from ${file.name} (it looks scanned). Drop it on the composer instead -- that saves the file and references it by path.`);
  }

  throw new Error('Unsupported file type: ' + file.type);
}

export interface UseAttachmentsReturn {
  attachments: AttachmentEntry[];
  addFiles: (files: FileList | File[]) => void;
  /**
   * Attach an image that is ALREADY encoded -- a screen capture, which arrives
   * as base64 at the size and quality `captureOneFrame` chose. There is no File
   * to decode, and pushing it back through `addFiles` would re-encode it on a
   * canvas at a different quality, compounding JPEG artifacts on the screen
   * text the model has to read.
   */
  addImage: (image: { data: string; mimeType: string; name: string }) => void;
  removeAttachment: (id: string) => void;
  clearAll: () => void;
  /** Every ready attachment, split into the two lanes a composer can send. */
  getProcessedData: () => { images: ImageAttachment[]; textParts: string[] };
  hasAttachments: boolean;
}

export function useAttachments(): UseAttachmentsReturn {
  const [attachments, setAttachments] = useState<AttachmentEntry[]>([]);
  const previewUrlsRef = useRef<string[]>([]);
  // The refusal channel. Every file this hook declines is a file the user
  // handed the app, so it is reported the same way `useComposerDrop` reports a
  // refusal -- an error toast. The three checks below used to `console.warn`.
  const showNotice = useSurfaceNotice();

  // Cleanup blob URLs on unmount
  useEffect(() => {
    return () => {
      for (const url of previewUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  const addFiles = useCallback((files: FileList | File[]) => {
    const { accepted, refusals } = admitInlineAttachments(
      attachments.length,
      Array.from(files),
      isSupportedInline,
    );

    // Nothing is skipped quietly: a refused file is named, with the reason.
    for (const message of refusals) showNotice('error', message);
    if (accepted.length === 0) return;

    // The whole batch becomes entries first, so one setState adds them all and
    // no async work runs inside a state updater.
    const newEntries: AttachmentEntry[] = accepted.map((file) => {
      const previewUrl = isInlineImageType(file.type) ? URL.createObjectURL(file) : null;
      if (previewUrl) previewUrlsRef.current.push(previewUrl);
      return {
        id: generateId(),
        name: file.name,
        size: file.size,
        mimeType: file.type,
        previewUrl,
        status: 'processing',
      };
    });

    setAttachments(prev => [...prev, ...newEntries]);

    for (let i = 0; i < accepted.length; i++) {
      const { id } = newEntries[i];
      processFile(accepted[i]).then(processed => {
        setAttachments(curr =>
          curr.map(a => a.id === id ? { ...a, status: 'ready' as const, processed } : a)
        );
      }).catch(err => {
        setAttachments(curr =>
          curr.map(a => a.id === id ? { ...a, status: 'error' as const, error: err.message } : a)
        );
      });
    }
  }, [attachments.length, showNotice]);

  const addImage = useCallback((image: { data: string; mimeType: string; name: string }) => {
    setAttachments((prev) => {
      // The SAME ceiling a dropped file meets. A capture is not privileged just
      // because it skipped the file system, and a silent overflow would be
      // indistinguishable from a broken button.
      if (prev.length >= MAX_INLINE_ATTACHMENTS) {
        showNotice(
          'error',
          `Only ${MAX_INLINE_ATTACHMENTS} files can be attached at once, so the model will not see ${image.name}.`,
        );
        return prev;
      }
      // Already encoded, so it is 'ready' on arrival -- there is no async
      // processing step that could leave it stuck at 'processing'.
      const previewUrl = `data:${image.mimeType};base64,${image.data}`;
      return [...prev, {
        id: generateId(),
        name: image.name,
        size: Math.round((image.data.length * 3) / 4),   // base64 -> bytes
        mimeType: image.mimeType,
        // A data URL, not an object URL: there is no Blob to revoke, and the
        // cleanup path only knows how to revoke object URLs.
        previewUrl,
        status: 'ready' as const,
        processed: { type: 'image', data: image.data, mimeType: image.mimeType },
      }];
    });
  }, [showNotice]);

  const removeAttachment = useCallback((id: string) => {
    setAttachments(prev => {
      const att = prev.find(a => a.id === id);
      if (att?.previewUrl) {
        URL.revokeObjectURL(att.previewUrl);
        previewUrlsRef.current = previewUrlsRef.current.filter(u => u !== att.previewUrl);
      }
      return prev.filter(a => a.id !== id);
    });
  }, []);

  const clearAll = useCallback(() => {
    setAttachments(prev => {
      for (const att of prev) {
        if (att.previewUrl) {
          URL.revokeObjectURL(att.previewUrl);
        }
      }
      previewUrlsRef.current = [];
      return [];
    });
  }, []);

  const getProcessedData = useCallback((): { images: ImageAttachment[]; textParts: string[] } => {
    const images: ImageAttachment[] = [];
    const textParts: string[] = [];

    for (const att of attachments) {
      if (att.status !== 'ready' || !att.processed) continue;

      if (att.processed.type === 'image') {
        images.push(att.processed);
      } else if (att.processed.type === 'document') {
        textParts.push(`[File: ${att.processed.name}]\n${att.processed.textContent}`);
      } else {
        // Exhaustive on purpose: a new ProcessedAttachment kind that no lane
        // carries is a compile error here, which is exactly how 'pdf-fallback'
        // came to be marked ready and then dropped by two of three composers.
        const unhandled: never = att.processed;
        throw new Error('Unhandled attachment kind: ' + JSON.stringify(unhandled));
      }
    }

    return { images, textParts };
  }, [attachments]);

  return {
    attachments,
    addFiles,
    addImage,
    removeAttachment,
    clearAll,
    getProcessedData,
    hasAttachments: attachments.length > 0,
  };
}
