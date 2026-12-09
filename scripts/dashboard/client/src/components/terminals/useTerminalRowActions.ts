import { useMemo } from 'react';
import { ApiError } from '../../lib/api/base';
import { useToast } from '../../hooks/useToast';
import { useConfirm } from '../../contexts/confirm-context-value';
import {
  createProjectTerminal, deleteTerminalSession, patchTerminal,
  type TerminalActivity, type TerminalRow,
} from '../../lib/api/terminal';
import { formatDuration } from './project-terminals';

/** The message a refused create shows. A 409 `terminal_cap` names the cap. */
export function createErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 409 && err.body?.error === 'terminal_cap') {
    return `Terminal limit reached: ${String(err.body.max)} terminals in this project. Close one first.`;
  }
  return `Could not open a terminal: ${(err as Error).message}`;
}

/** What a row knows about the terminal it closes. */
export interface TerminalRowTarget {
  id: string;
  name: string;
  activity: TerminalActivity;
}

/**
 * The confirm a close needs, or null when it closes at once. Only a RUNNING
 * command asks: closing ends the shell, and with it whatever it is doing.
 * Idle, failed, stopped and unknown have nothing to lose.
 */
export function closeTerminalPrompt(t: TerminalRowTarget, now: number): { title: string; message: string } | null {
  if (t.activity.status !== 'running') return null;
  const started = t.activity.commandStartedAt;
  const since = started === null ? '' : ` for ${formatDuration(now - started)}`;
  return {
    title: `Close terminal "${t.name}"?`,
    message: `"${t.name}" has a command running${since}. Closing ends the shell and stops it.`,
  };
}

export interface TerminalRowActions {
  rename: (id: string, name: string) => void;
  setColor: (id: string, color: string | null) => void;
  /** Ends the shell and deletes the terminal everywhere. Resolves false when
   *  the person cancelled the running-command confirm or the DELETE failed
   *  (already toasted). */
  close: (t: TerminalRowTarget) => Promise<boolean>;
  /** A new terminal in the project `wsKey`. Resolves null when refused
   *  (the cap, a missing project directory), already toasted. */
  create: (wsKey: string) => Promise<TerminalRow | null>;
}

/**
 * The ONE definition of what a terminal ROW can do, shared by the chat panel's
 * projects pane and the project page's history pane. Every action is REST; the
 * live list (`terminal-feed`) confirms it, so neither pane edits a list itself.
 */
export function useTerminalRowActions(): TerminalRowActions {
  const { showToast } = useToast();
  const confirm = useConfirm();
  return useMemo(() => {
    const fail = (what: string) => (err: unknown) => {
      showToast('error', `${what}: ${(err as Error).message}`);
    };
    return {
      rename: (id, name) => {
        patchTerminal(id, { name }).catch(fail('Could not rename the terminal'));
      },
      setColor: (id, color) => {
        patchTerminal(id, { color }).catch(fail('Could not set the colour'));
      },
      close: async (t) => {
        const prompt = closeTerminalPrompt(t, Date.now());
        if (prompt && !(await confirm({ ...prompt, confirmLabel: 'Close terminal' }))) return false;
        try {
          await deleteTerminalSession(t.id);
          return true;
        } catch (err) {
          fail('Could not close the terminal')(err);
          return false;
        }
      },
      create: (wsKey) => createProjectTerminal(wsKey).then(
        (row) => row,
        (err: unknown) => { showToast('error', createErrorMessage(err)); return null; },
      ),
    };
  }, [showToast, confirm]);
}
