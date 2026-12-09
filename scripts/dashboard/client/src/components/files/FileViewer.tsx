import { lazy, Suspense, createElement, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import MarkdownEditor from '../markdown/MarkdownEditor';
import { iconForKind, isEditableKind, kindLabel, type EditableKind, type FileKind } from '../../lib/file-types';
import { formatSize } from './file-utils';

const SimpleMonacoEditor = lazy(() => import('./SimpleMonacoEditor'));
const PdfViewer = lazy(() => import('./PdfViewer'));

/** The most text a peek shows; the full file is one "Open" away. */
const PEEK_CHARS = 4000;

export interface FileViewerText {
  content: string;
  /** Absent means read-only. */
  onChange?: (content: string) => void;
  onSave?: () => void;
  /** Where the markdown editor remembers its mode for this surface. */
  modeKey?: string;
}

export interface FileViewerProps {
  path: string;
  /**
   * The SERVER's `fileType` for this file -- never a guess from the name, so an
   * unknown extension is whatever the server's sniff said it is.
   */
  kind: FileKind;
  /** The `?raw=1` bytes URL: what image, pdf, video and audio play from. */
  rawUrl: string;
  downloadUrl: string;
  size?: number;
  /** `peek` is Quick Look: read-only and light (no editor, no pdf.js). */
  variant?: 'full' | 'peek';
  /** The buffer for an editable kind. Ignored for every other kind. */
  text?: FileViewerText;
  /**
   * A host's own editor for an editable kind (the Files page's auto-saving
   * editors, the preview modal's HTML and JSONL views). Return undefined to
   * take the default. Never consulted for a non-editable kind, which is how a
   * binary file is kept out of every editor.
   */
  renderEditable?: (kind: EditableKind) => ReactNode | undefined;
}

/**
 * THE ONE FILE VIEWER (docs/plans/2026-10-01-one-file-system.md). Every surface
 * that shows a file -- FileViewerPanel, FilePreviewModal, AgentFileEditorModal,
 * the column view's Quick Look -- renders through here, so what a kind looks
 * like and whether it may be edited is decided once.
 */
export default function FileViewer({
  path, kind, rawUrl, downloadUrl, size, variant = 'full', text, renderEditable,
}: FileViewerProps) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const peek = variant === 'peek';

  if (isEditableKind(kind)) {
    if (peek) {
      return (
        <pre className="m-0 p-3 rounded-lg bg-bg border border-line font-mono text-mini leading-relaxed text-fg-2 whitespace-pre-wrap break-words max-h-[260px] overflow-auto">
          {text ? (text.content.slice(0, PEEK_CHARS) || '(empty file)') : 'Loading...'}
        </pre>
      );
    }
    const hostEditor = renderEditable?.(kind);
    if (hostEditor !== undefined) return <>{hostEditor}</>;
    if (!text) return <Centered>Loading...</Centered>;
    const readOnly = !text.onChange;
    const onChange = text.onChange ?? noop;
    if (kind === 'markdown') {
      return (
        <MarkdownEditor
          content={text.content}
          onChange={onChange}
          onSave={text.onSave}
          readOnly={readOnly}
          filePath={path}
          modeKey={text.modeKey}
          className="h-full !rounded-none !border-0"
        />
      );
    }
    return (
      <Suspense fallback={<Centered>Loading editor...</Centered>}>
        <SimpleMonacoEditor
          content={text.content}
          filePath={path}
          onChange={onChange}
          onSave={text.onSave}
          readOnly={readOnly}
        />
      </Suspense>
    );
  }

  switch (kind) {
    case 'image':
      return (
        <div className={`${peek ? 'max-h-[260px]' : 'h-full p-8'} flex items-center justify-center overflow-auto bg-[repeating-conic-gradient(rgba(255,255,255,0.03)_0%_25%,transparent_0%_50%)] bg-[length:20px_20px]`}>
          <img src={rawUrl} alt={name} className="max-w-full max-h-full object-contain rounded shadow-lg" />
        </div>
      );
    case 'video':
      return (
        <div className={`${peek ? '' : 'h-full p-4'} flex items-center justify-center bg-black`}>
          <video src={rawUrl} controls preload="metadata" className="max-w-full max-h-full" />
        </div>
      );
    case 'audio':
      return (
        <div className={`${peek ? 'py-2' : 'h-full'} flex items-center justify-center`}>
          <audio src={rawUrl} controls preload="metadata" className="w-full max-w-md" />
        </div>
      );
    case 'pdf':
      if (!peek) {
        return (
          <Suspense fallback={<Centered>Loading PDF viewer...</Centered>}>
            <PdfViewer url={rawUrl} />
          </Suspense>
        );
      }
      return <FileCard name={name} kind={kind} size={size} downloadUrl={downloadUrl} />;
    case 'binary':
      return <FileCard name={name} kind={kind} size={size} downloadUrl={downloadUrl} />;
  }
}

function noop() {}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="h-full flex items-center justify-center text-fg-muted text-body">
      {children}
    </div>
  );
}

/** What a file this app cannot show looks like: who it is, and the way out. */
function FileCard({ name, kind, size, downloadUrl }: {
  name: string; kind: FileKind; size?: number; downloadUrl: string;
}) {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-3 text-center p-6">
      {createElement(iconForKind(kind), { className: 'w-12 h-12 text-fg-muted' })}
      <div className="text-note font-semibold text-fg break-all">{name}</div>
      <div className="flex gap-3 text-cap text-fg-muted">
        <span>{kindLabel(kind)}</span>
        <span>{formatSize(size)}</span>
      </div>
      <a
        href={downloadUrl}
        download
        className="inline-flex items-center gap-2 px-4 py-2 bg-accent text-on-accent text-body font-semibold rounded-md hover:bg-[var(--accent-primary-hover)] transition-colors"
      >
        <Download className="w-4 h-4" /> Download
      </a>
    </div>
  );
}
