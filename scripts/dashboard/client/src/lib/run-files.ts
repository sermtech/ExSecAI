import { extOf, isEditableKind, kindFromName } from './file-types';

/**
 * What the Runs panel does with one file a run produced.
 *
 * `html` opens in a new browser tab through the raw file route -- it is a page a
 * run made (a hosted result), and rendering it inside this app would run its
 * scripts with this app's origin. Text (the shared kind table's text and
 * markdown) shows inline, size-capped so a 40 MB log
 * cannot freeze the panel. Everything else is offered as a link only.
 */
export type RunFileAction = 'inline' | 'html' | 'too-large' | 'link';

/** The largest file shown inline, in bytes. */
export const MAX_INLINE_BYTES = 256 * 1024;

export function classifyRunFile(path: string, size: number): RunFileAction {
  // HTML is text to the shared table; it is split out here deliberately so a
  // run's page never runs its scripts inside this app's origin.
  const ext = extOf(path);
  if (ext === 'html' || ext === 'htm') return 'html';
  const kind = kindFromName(path);
  if (!kind || !isEditableKind(kind)) return 'link';
  return size > MAX_INLINE_BYTES ? 'too-large' : 'inline';
}
