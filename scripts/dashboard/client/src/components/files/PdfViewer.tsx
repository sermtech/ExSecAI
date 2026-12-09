import { useState, useCallback } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

interface PdfViewerProps {
  /** The pdf's raw-bytes URL (a content route's `?raw=1`). FileViewer is the one caller. */
  url: string;
}

export default function PdfViewer({ url }: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(1.0);

  const onDocumentLoadSuccess = useCallback(({ numPages: total }: { numPages: number }) => {
    setNumPages(total);
    setPageNumber(1);
  }, []);

  return (
    <div className="h-full flex flex-col">
      {/* Toolbar */}
      <div className="h-10 border-b border-line flex items-center justify-center gap-3 px-3 shrink-0 bg-surface">
        <button
          onClick={() => setPageNumber(p => Math.max(1, p - 1))}
          disabled={pageNumber <= 1}
          className="active:opacity-70 p-1 text-fg-2 hover:text-fg hover:bg-surface-2 rounded transition-colors disabled:opacity-30"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span className="text-body text-fg-2 min-w-[80px] text-center">
          {numPages > 0 ? `${pageNumber} / ${numPages}` : '...'}
        </span>
        <button
          onClick={() => setPageNumber(p => Math.min(numPages, p + 1))}
          disabled={pageNumber >= numPages}
          className="active:opacity-70 p-1 text-fg-2 hover:text-fg hover:bg-surface-2 rounded transition-colors disabled:opacity-30"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <div className="w-px h-5 bg-line" />
        <button
          onClick={() => setScale(s => Math.max(0.5, s - 0.2))}
          className="active:opacity-70 p-1 text-fg-2 hover:text-fg hover:bg-surface-2 rounded transition-colors"
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <span className="text-cap text-fg-muted min-w-[40px] text-center">
          {Math.round(scale * 100)}%
        </span>
        <button
          onClick={() => setScale(s => Math.min(3, s + 0.2))}
          className="active:opacity-70 p-1 text-fg-2 hover:text-fg hover:bg-surface-2 rounded transition-colors"
        >
          <ZoomIn className="w-4 h-4" />
        </button>
      </div>

      {/* PDF Content */}
      <div className="flex-1 overflow-auto flex justify-center p-4 bg-surface-2">
        <Document
          file={url}
          onLoadSuccess={onDocumentLoadSuccess}
          loading={<div className="text-fg-muted text-body">Loading PDF...</div>}
          error={<div className="text-err text-body">Failed to load PDF</div>}
        >
          <Page
            pageNumber={pageNumber}
            scale={scale}
            renderAnnotationLayer={true}
            renderTextLayer={true}
          />
        </Document>
      </div>
    </div>
  );
}
