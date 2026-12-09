import {
  FileImage, FileCode, FileType, FileText, FileVideo, FileAudio, FileArchive, File as FileIcon,
  type LucideIcon,
} from 'lucide-react';
import type { FileContent } from './types';

/**
 * THE ONE CLIENT DEFINITION OF A FILE'S KIND (docs/plans/2026-10-01-one-file-system.md).
 *
 * A hand mirror of `scripts/dashboard/server/lib/file-types.js`, which the
 * browser cannot import; `file-types.drift.test.ts` imports both and fails on
 * any difference. Edit the server table first, then this one.
 *
 * The SERVER decides the kind of a file it serves (its content routes answer
 * with `fileType`, sniffing any extension in no table). `kindFromName` is only
 * the pre-fetch hint -- a tree row's icon, a palette entry -- and returns null
 * for an extension it does not know rather than guessing.
 */

export const FILE_KINDS = ['text', 'markdown', 'image', 'pdf', 'video', 'audio', 'binary'] as const;
export type FileKind = typeof FILE_KINDS[number];
/** The kinds an editor may open. Every other kind is shown, never edited. */
export type EditableKind = 'text' | 'markdown';

export const FILE_KIND_EXTENSIONS: Record<FileKind, readonly string[]> = {
  markdown: ['markdown', 'md'],
  image: ['avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'svg', 'webp'],
  pdf: ['pdf'],
  video: ['m4v', 'mov', 'mp4', 'ogv', 'webm'],
  audio: ['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav'],
  text: [
    'astro', 'bash', 'bat', 'c', 'cfg', 'cjs', 'cmd', 'conf', 'cpp', 'css', 'csv', 'editorconfig',
    'env', 'eslintrc', 'gitattributes', 'gitignore', 'go', 'h', 'hpp', 'htm', 'html', 'ini', 'java',
    'js', 'json', 'jsonl', 'jsx', 'less', 'lock', 'log', 'mjs', 'php', 'prettierrc', 'ps1', 'py', 'rb',
    'rs', 'scss', 'sh', 'sql', 'svelte', 'toml', 'ts', 'tsv', 'tsx', 'txt', 'vue', 'xml', 'yaml', 'yml',
  ],
  binary: [
    '7z', 'avi', 'bin', 'bz2', 'class', 'db', 'dll', 'dmg', 'doc', 'docx', 'dylib', 'eot', 'exe',
    'flv', 'gz', 'heic', 'heif', 'iso', 'jar', 'mkv', 'msi', 'odp', 'ods', 'odt', 'otf', 'parquet',
    'ppt', 'pptx', 'psd', 'pyc', 'rar', 'rtf', 'so', 'sqlite', 'tar', 'tgz', 'tif', 'tiff', 'ttf',
    'wasm', 'wmv', 'woff', 'woff2', 'xls', 'xlsx', 'xz', 'zip',
  ],
};

const KIND_BY_EXT: ReadonlyMap<string, FileKind> = new Map(
  FILE_KINDS.flatMap(kind => FILE_KIND_EXTENSIONS[kind].map(ext => [ext, kind] as const)),
);

/** Lowercased extension without the dot, or '' (dotfiles and bare names have none). */
export function extOf(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** The kind an extension names, or null when no table lists it. */
export function kindFromName(name: string): FileKind | null {
  return KIND_BY_EXT.get(extOf(name)) ?? null;
}

export function isEditableKind(kind: FileKind): kind is EditableKind {
  return kind === 'text' || kind === 'markdown';
}

/** A server-reported `fileType`, checked. Anything else is a contract break and throws. */
export function parseFileKind(value: unknown): FileKind {
  if (typeof value === 'string' && (FILE_KINDS as readonly string[]).includes(value)) {
    return value as FileKind;
  }
  throw new Error(`Unknown file kind from server: ${String(value)}`);
}

const ICONS: Record<FileKind, LucideIcon> = {
  text: FileCode,
  markdown: FileType,
  image: FileImage,
  pdf: FileText,
  video: FileVideo,
  audio: FileAudio,
  binary: FileArchive,
};

export function iconForKind(kind: FileKind | null): LucideIcon {
  return kind ? ICONS[kind] : FileIcon;
}

export function iconForName(name: string): LucideIcon {
  return iconForKind(kindFromName(name));
}

const LABELS: Record<FileKind, string> = {
  text: 'Text',
  markdown: 'Markdown',
  image: 'Image',
  pdf: 'PDF document',
  video: 'Video',
  audio: 'Audio',
  binary: 'Binary file',
};

export function kindLabel(kind: FileKind): string {
  return LABELS[kind];
}

/** The text of a loaded file, or undefined while loading or for a non-editable kind. */
export function textOf(file: FileContent | undefined): string | undefined {
  return file && 'content' in file ? file.content : undefined;
}

/**
 * A content route's JSON answer, checked once at the boundary: the kind must be
 * one of ours and an editable kind must carry its text. A non-editable kind
 * keeps only its metadata, so no bytes can be handed to an editor by mistake.
 */
export function readFileContent(raw: unknown): FileContent {
  if (!raw || typeof raw !== 'object') throw new Error('File content response is not an object');
  const r = raw as Record<string, unknown>;
  const fileType = parseFileKind(r.fileType);
  const meta = { path: String(r.path), size: Number(r.size), modified: String(r.modified) };
  if (isEditableKind(fileType)) {
    if (typeof r.content !== 'string') throw new Error(`File content for ${meta.path} has no text content`);
    return { ...meta, fileType, content: r.content };
  }
  return { ...meta, fileType };
}
