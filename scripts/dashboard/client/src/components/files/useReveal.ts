import { useCallback } from 'react';
import { revealPath, revealOutputs } from '../../lib/api/system';
import { useToast } from '../../hooks/useToast';

/**
 * Where "Open in Explorer" points. Most surfaces hold a path relative to their
 * own scope (`endpoint` + `path`); task and prompt views hold only an
 * identifier (`outputs`). The server resolves either; containment is FileService's.
 */
export type RevealTarget =
  | { endpoint: string; path: string; outputs?: never }
  | { outputs: { kind: 'task' | 'prompt'; name: string }; endpoint?: never; path?: never };

/**
 * The one "open this on the PC's Explorer" action, shared by RevealButton and
 * by menus that carry the same item (FileTreePanel's toolbar "...", CODE-08).
 */
export function useReveal(): (target: RevealTarget) => Promise<void> {
  const { showToast } = useToast();
  return useCallback(async (target: RevealTarget) => {
    try {
      if (target.outputs) await revealOutputs(target.outputs.kind, target.outputs.name);
      else await revealPath(target.endpoint as string, target.path as string);
    } catch (err) {
      // Fail loudly. A Ralph loop whose directory predates the drive move 404s
      // here, and a silent no-op would read as "the button is broken".
      const msg = (err as Error)?.message || 'unknown error';
      showToast('error', /not found/i.test(msg) ? 'That folder does not exist on disk.' : `Could not open: ${msg}`);
    }
  }, [showToast]);
}
