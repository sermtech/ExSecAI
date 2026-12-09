/**
 * The decisions behind dropping a file onto a chat composer, with no React and
 * no network: where the file is saved, what text is inserted afterwards, which
 * files also go to the inline vision path, and which internal drags a composer
 * may accept at all.
 *
 * `hooks/useComposerDrop.ts` is the one caller; it owns the DOM events and the
 * upload. Everything worth arguing about lives here so it can be tested without
 * a browser.
 */

import type { FileDragPayload } from '../components/files/dragPayload';

/**
 * Where a surface with no workspace (the main chat) saves a dropped file: the
 * `UPLOADS/` data dir under DATA_ROOT, reached through the project upload route.
 */
export const PROJECT_UPLOAD_DIR = 'UPLOADS';

/**
 * The composer's own scope. `null` means the composer is not bound to anything
 * that can hold a file -- an AgentDock mounted without a workspace id -- and is
 * a refusal, never a silent fallback to some other root.
 */
export type ComposerScope =
  | { kind: 'workspace'; workspaceId: string }
  | { kind: 'project' };

/** The one project scope value, so a composer does not re-create it per render. */
export const PROJECT_COMPOSER_SCOPE: ComposerScope = { kind: 'project' };

/**
 * Directory a dropped OS file is uploaded into.
 *
 * A workspace composer follows the folder selected in the file rail, falling
 * back to the workspace root (''). A project composer always uses `UPLOADS/`:
 * the main chat has no rail of its own, and a workspace rail's selection names
 * a folder that does not exist under the project root.
 */
export function resolveUploadDir(scope: ComposerScope, selectedDir?: string): string {
  if (scope.kind === 'project') return PROJECT_UPLOAD_DIR;
  const dir = (selectedDir ?? '').trim();
  return dir;
}

/**
 * The text inserted into the composer for a set of paths.
 *
 * ONE format for both insertions -- the internal drag from the file browser and
 * the post-upload reference -- so there is a single thing to learn: the plain
 * relative path, exactly what a row's drag already puts on `text/plain`, and
 * exactly what the agent can act on (its cwd is the workspace root).
 */
export function buildFileReference(paths: string[]): string {
  if (paths.length === 0) {
    throw new Error('buildFileReference: no file paths to reference');
  }
  return paths.join(' ');
}

/**
 * Adds the reference to what is already in the composer without touching it.
 * Appending (rather than splicing at the caret) matches the surrounding
 * behaviour -- voice dictation appends the same way.
 */
export function appendReference(current: string, reference: string): string {
  if (!current) return reference;
  return /\s$/.test(current) ? current + reference : current + ' ' + reference;
}

/**
 * The image types the inline vision path can encode (canvas -> base64). This is
 * the ONE definition; `hooks/useAttachments.ts` imports it rather than keeping
 * its own copy.
 */
const IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
]);

export function isInlineImageType(mimeType: string): boolean {
  return IMAGE_MIME_TYPES.has(mimeType);
}

/**
 * Splits a drop two ways.
 *
 * EVERY file is uploaded, whatever its type (B4) -- a .docx, .xlsx, .zip or .mp4
 * used to be dropped on the floor with a console warning. Images are ALSO sent
 * down the inline path (B5) so the model still sees them and the existing
 * fail-fast for a non-vision model still fires.
 */
export function partitionDroppedFiles(files: File[]): { toUpload: File[]; toInline: File[] } {
  return {
    toUpload: [...files],
    toInline: files.filter((f) => isInlineImageType(f.type)),
  };
}

/**
 * How many files the inline path carries at once, and how big one may be.
 *
 * These are Pi SDK payload limits, not preferences: base64 images ride the chat
 * socket in the prompt itself. They live here, beside `isInlineImageType`, so
 * the whole "what the inline path will take" decision is in one pure place.
 */
export const MAX_INLINE_ATTACHMENTS = 5;
export const MAX_INLINE_FILE_BYTES = 10 * 1024 * 1024;

export interface InlineAdmission {
  /** The files the inline path will carry. */
  accepted: File[];
  /** One message per refusal, in the caller's words for the user, never empty
   *  when a file was left out. */
  refusals: string[];
}

function megabytes(bytes: number): string {
  // One decimal, but a whole number reads as "10MB" rather than "10.0MB".
  return (bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + 'MB';
}

/**
 * Which of these files the inline attachment path will carry, and what to tell
 * the user about the rest.
 *
 * Every refusal produces a message. The three checks used to be `console.warn`
 * plus `continue` inside `useAttachments`, which meant a file the user handed
 * the app was dropped with no trace anywhere the user could see. The limits
 * themselves are unchanged -- only their visibility is.
 *
 * `isSupportedInline` stays with the caller: the text-extension table that
 * answers it belongs to `useAttachments`, not here.
 */
export function admitInlineAttachments(
  existingCount: number,
  files: File[],
  isSupportedInline: (file: File) => boolean,
): InlineAdmission {
  const accepted: File[] = [];
  const refusals: string[] = [];
  const overflow: string[] = [];

  for (const file of files) {
    if (existingCount + accepted.length >= MAX_INLINE_ATTACHMENTS) {
      overflow.push(file.name);
      continue;
    }
    if (file.size > MAX_INLINE_FILE_BYTES) {
      refusals.push(
        `${file.name} is ${megabytes(file.size)}, over the ${megabytes(MAX_INLINE_FILE_BYTES)} limit for an attachment the model can read, so the model will not see it.`,
      );
      continue;
    }
    if (!isSupportedInline(file)) {
      refusals.push(
        `${file.name} cannot be attached inline (${file.type || 'unknown type'}), so the model will not see it.`,
      );
      continue;
    }
    accepted.push(file);
  }

  if (overflow.length > 0) {
    refusals.push(
      `Only ${MAX_INLINE_ATTACHMENTS} files can be attached at once, so the model will not see ${overflow.join(', ')}.`,
    );
  }

  return { accepted, refusals };
}

/**
 * Why this composer may not accept an internal file drag, or null when it may.
 *
 * A path is only meaningful inside the root it came from: the workspace agent
 * runs with the workspace as its cwd, so a project-relative path names a file
 * that is not there. Refusing loudly beats inserting a reference that resolves
 * to nothing.
 */
export function dragScopeRefusal(payload: FileDragPayload, scope: ComposerScope | null): string | null {
  if (!scope) {
    return 'This panel is not bound to a workspace, so it cannot reference files.';
  }
  if (scope.kind === 'project') {
    if (payload.scope === 'project') return null;
    return `"${payload.path}" belongs to a workspace, and this chat runs against the project root.`;
  }
  if (payload.scope !== 'workspace') {
    return `"${payload.path}" comes from the project file browser, so that path does not exist in this workspace.`;
  }
  if (payload.workspaceId !== scope.workspaceId) {
    return `"${payload.path}" comes from a different workspace, so that path does not exist here.`;
  }
  return null;
}
