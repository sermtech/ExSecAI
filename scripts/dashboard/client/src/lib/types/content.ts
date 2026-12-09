import type { FileKind, EditableKind } from '../file-types';

// File Browser types
export interface FileTreeNode {
  name: string;
  path: string; // Relative to PROJECT_ROOT, forward slashes
  type: 'file' | 'directory';
  size?: number;
  modified?: string;
  children?: FileTreeNode[];
}

/**
 * What every content route answers (docs/plans/2026-10-01-one-file-system.md):
 * the text of an editable kind, or metadata with NO bytes for every other kind
 * -- those are fetched from the route's `?raw=1` URL. Read it through
 * `lib/file-types.ts#readFileContent`, which checks the shape.
 */
interface FileMeta {
  path: string;
  size: number;
  modified: string;
}
export interface TextFileContent extends FileMeta {
  fileType: EditableKind;
  content: string;
}
export interface BinaryFileMeta extends FileMeta {
  fileType: Exclude<FileKind, EditableKind>;
}
export type FileContent = TextFileContent | BinaryFileMeta;

export interface OpenFile {
  path: string;
  name: string;
  content?: string;
  isDirty?: boolean;
  savedContent?: string;
  /**
   * The file's mtime when this buffer was last in step with disk -- set when
   * it loads and after every successful save. Sent with the next save so the
   * server can refuse to overwrite a file something else has since written.
   */
  baseModified?: string;
  /**
   * Set when a save was refused because the file moved underneath it. Holds
   * the text now on disk, so the user can be offered it.
   */
  conflict?: { content: string; modified: string };
}

export interface EditorActions {
  undo: () => void;
  redo: () => void;
}

export interface MemoryFile {
  name: string;
  type: 'markdown' | 'json';
  content: string;
}

/** One file under `MEMORY/knowledge/<domain>/`. Metadata only -- no content. */
export interface KnowledgeFile {
  name: string;
  /** Memory-relative, e.g. `knowledge/health/playbook.md`. Reads use it verbatim. */
  path: string;
  type: string;
  size: number;
  mtime: string;
}

/**
 * A knowledge domain listing. A domain whose folder is MISSING answers 200 with
 * `exists: false`, not 404 -- that is a state the Expert Page exists to show,
 * so it must not arrive as a query error.
 */
export interface KnowledgeDomain {
  domain: string;
  path: string;
  exists: boolean;
  files: KnowledgeFile[];
}

// Task Templates
export interface TaskTemplate {
  id: string;
  title: string;
  category: 'Personal' | 'Work' | 'Content' | 'Masters' | 'Custom';
  description: string;
  pattern?: string;
  frontmatter: Record<string, unknown>;
  content: string;
  fileName: string;
}
