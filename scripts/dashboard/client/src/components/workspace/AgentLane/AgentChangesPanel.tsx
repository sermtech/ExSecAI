import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Undo2, Pencil, RotateCcw, Loader2 } from 'lucide-react';
import { fetchWorkspaceChanges, revertWorkspaceFile } from '../../../lib/api';
import { useToast } from '../../../hooks/useToast';
import { useUpdateWorkspace } from '../../../hooks/useWorkspaces';
import { useConfirm } from '../../../contexts/confirm-context-value';
import DiffLine from '../DiffLine';
import DiffFileStat from '../DiffFileStat';
import { parsePatch } from '../diff-line-numbers';
import { Button } from '../../ui/Button';
import { Select } from '../../ui/Field';
import { TOUCH_HIT, HOVER_REVEAL } from '../../ui/touch';
import { noPatchNote, untrackedOmitted } from '../../../lib/diff-file';
import type { ThreadDiffFile, WorkspaceChanges } from '../../../lib/types/thread';
import type { WorkspaceKind } from '../../../lib/types/workspace';

/**
 * The live "Changes" tab of the Agent side panel. What it shows depends on the
 * workspace KIND (decided server-side, switchable from the header):
 * - 'code': the working-copy diff vs HEAD scoped to the workspace folder, with
 *   per-file (and all-files) revert. Untracked files are listed as "new" -- the
 *   server never reads their contents -- and a capped list says how many more.
 * - 'documents': no git at all; the files the agent's write/edit tools touched
 *   in its last response. No revert (there is no git state to revert to).
 * Both offer an Edit affordance that opens the in-app file editor.
 *
 * Data flow: REST on mount (so pre-existing changes and the kind show before
 * any response). The `liveChanges` prop carries the WS `changes` event sent once
 * when a response ends -- when it updates, it supersedes the fetched copy. A
 * revert or a kind switch refreshes via REST.
 */

const KIND_LABEL: Record<WorkspaceKind, string> = {
  code: 'Git diff (code)',
  documents: 'Files touched (documents)',
};

const DOCUMENTS_NOTE =
  'Files the agent wrote or edited with its write/edit tools in its last response. Files changed by shell commands are not tracked.';

/** A path the in-app editor can open: workspace-relative, not an absolute path outside it. */
const isWorkspaceRelative = (p: string) => !/^([a-zA-Z]:)?\//.test(p);

interface AgentChangesPanelProps {
  workspaceId: string;
  /** Latest Changes payload from the agent socket (null until a response ends). */
  liveChanges: WorkspaceChanges | null;
  /** Open a file in the in-app editor modal. */
  onEditFile: (path: string) => void;
  /** Bumped by the parent to force a re-fetch (e.g. after an in-app file save). */
  refreshNonce?: number;
}

function basenameOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i === -1 ? p : p.slice(i + 1);
}
function dirnameOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

export default function AgentChangesPanel({ workspaceId, liveChanges, onEditFile, refreshNonce = 0 }: AgentChangesPanelProps) {
  const { showToast } = useToast();
  const confirm = useConfirm();
  const updateWorkspace = useUpdateWorkspace();
  const [diff, setDiff] = useState<WorkspaceChanges | null>(liveChanges);
  const [chosenPath, setChosenPath] = useState<string | null>(null);
  const [revertingPath, setRevertingPath] = useState<string | null>(null);
  const [revertingAll, setRevertingAll] = useState(false);
  const [loading, setLoading] = useState(false);
  // Guards a setState after async work when the workspace changed/unmounted.
  const wsRef = useRef(workspaceId);
  wsRef.current = workspaceId;
  // Monotonic version of live updates; a REST fetch only applies if no newer
  // live `changes` event arrived while it was in-flight (prevents a slow fetch
  // from overwriting a fresher live diff).
  const liveVersionRef = useRef(0);

  const refresh = useCallback(async () => {
    setLoading(true);
    const startedAt = liveVersionRef.current;
    try {
      const fresh = await fetchWorkspaceChanges(workspaceId);
      // A documents workspace's REST answer carries no files (the touched list
      // exists only on the live event), so it never replaces a documents list
      // already shown -- it only matters when the kind itself changed.
      if (wsRef.current === workspaceId && liveVersionRef.current === startedAt) {
        setDiff((prev) => (fresh.kind === 'documents' && prev?.kind === 'documents' ? prev : fresh));
      }
    } catch (err) {
      showToast('error', `Failed to load changes: ${(err as Error).message}`);
    } finally {
      if (wsRef.current === workspaceId) setLoading(false);
    }
  }, [workspaceId, showToast]);

  // Initial load on mount / workspace change.
  useEffect(() => { refresh(); }, [refresh]);

  // Parent-driven refresh (e.g. after an in-app file save). Skips the initial 0.
  useEffect(() => {
    if (refreshNonce === 0) return;
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  // Live updates from the agent socket supersede the fetched copy.
  useEffect(() => {
    if (liveChanges) {
      liveVersionRef.current += 1;
      setDiff(liveChanges);
    }
  }, [liveChanges]);

  const files: ThreadDiffFile[] = useMemo(() => diff?.files ?? [], [diff]);
  const selectedFile = (chosenPath && files.find(f => f.path === chosenPath)) || files[0] || null;
  const kind = diff?.kind ?? null;
  const isDocuments = kind === 'documents';
  const omitted = diff ? untrackedOmitted(diff) : 0;

  const handleKindChange = useCallback(async (next: WorkspaceKind) => {
    try {
      await updateWorkspace.mutateAsync({ id: workspaceId, data: { kind: next } });
      await refresh();
    } catch (err) {
      showToast('error', `Could not change tracking mode: ${(err as Error).message}`);
    }
  }, [updateWorkspace, workspaceId, refresh, showToast]);

  const handleRevert = useCallback(async (filePath: string) => {
    const ok = await confirm({
      title: `Revert ${filePath}?`,
      message: "This discards the agent's changes to that file.",
      confirmLabel: 'Revert',
    });
    if (!ok) return;
    setRevertingPath(filePath);
    try {
      const res = await revertWorkspaceFile(workspaceId, filePath);
      showToast('success', `Reverted ${filePath} (${res.reverted})`);
      await refresh();
    } catch (err) {
      showToast('error', `Revert failed: ${(err as Error).message}`);
    } finally {
      setRevertingPath(null);
    }
  }, [workspaceId, showToast, refresh, confirm]);

  const handleRevertAll = useCallback(async () => {
    if (files.length === 0) return;
    const ok = await confirm({
      title: `Revert all ${files.length} changed file(s)?`,
      message: 'This discards every live edit in the workspace.',
      confirmLabel: 'Revert all',
    });
    if (!ok) return;
    setRevertingAll(true);
    let failed = 0;
    // Sequential so a mid-way failure leaves a clear, consistent state.
    for (const f of files) {
      try {
        await revertWorkspaceFile(workspaceId, f.path);
      } catch {
        failed++;
      }
    }
    setRevertingAll(false);
    if (failed > 0) showToast('error', `${failed} file(s) could not be reverted`);
    else showToast('success', 'Reverted all changes');
    await refresh();
  }, [files, workspaceId, showToast, refresh, confirm]);

  const patchLines = selectedFile && selectedFile.patch ? parsePatch(selectedFile.patch) : [];
  // A small square icon control: 24px with a mouse, a 44px box on a finger.
  const ROW_ICON = `${TOUCH_HIT} shrink-0 grid place-items-center w-6 h-6 rounded-md text-fg-muted hover:text-fg hover:bg-surface-2 disabled:opacity-40 transition-colors active:opacity-70`;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Header: tracking mode + file count + (code only) refresh and Revert all */}
      <div className="shrink-0 flex items-center gap-2 px-3 py-1.5 border-b border-line">
        <div className="min-w-0 max-w-[55%]">
          <Select
            aria-label="Changes tracking mode"
            value={kind ?? ''}
            disabled={!kind || updateWorkspace.isPending}
            onChange={(e) => { void handleKindChange(e.target.value as WorkspaceKind); }}
            className="min-w-0 max-w-full"
          >
            {!kind && <option value="">Loading...</option>}
            {(Object.keys(KIND_LABEL) as WorkspaceKind[]).map((k) => (
              <option key={k} value={k}>{KIND_LABEL[k]}</option>
            ))}
          </Select>
        </div>
        <span className="shrink-0 text-cap text-fg-muted">
          <span className="font-mono tabular-nums">{files.length}</span> file{files.length === 1 ? '' : 's'}
        </span>
        <div className="flex-1" />
        {!isDocuments && (
          <button
            type="button"
            onClick={refresh}
            title="Refresh changes"
            aria-label="Refresh changes"
            className={ROW_ICON}
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
          </button>
        )}
        {!isDocuments && files.length > 0 && (
          <Button variant="secondary" size="sm" icon={Undo2} loading={revertingAll} onClick={handleRevertAll} disabled={revertingAll} className="shrink-0">
            Revert all
          </Button>
        )}
      </div>
      {isDocuments && (
        <div className="shrink-0 px-3 py-1.5 text-mini text-fg-muted border-b border-line">
          {DOCUMENTS_NOTE}
        </div>
      )}

      {files.length === 0 ? (
        <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
          <div className="text-cap text-fg-2">
            {loading ? 'Loading changes...' : 'No changes yet.'}
          </div>
          {!isDocuments && (
            <div className="text-mini text-fg-muted">
              Files the agent edits in this workspace appear here, with a revertable diff.
            </div>
          )}
        </div>
      ) : (
        <>
          {/* File list */}
          <div className="shrink-0 max-h-[40%] overflow-y-auto py-1.5 px-1.5 border-b border-line">
            {files.map(f => {
              const selected = selectedFile?.path === f.path;
              const isReverting = revertingPath === f.path;
              return (
                <div
                  key={f.path}
                  className={`group flex items-center gap-1.5 px-1.5 py-1 rounded-md transition-colors ${
                    selected ? 'bg-surface-2' : 'hover:bg-surface-2'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setChosenPath(f.path)}
                    className="flex-1 min-w-0 flex flex-col text-left active:opacity-70"
                    title={f.path}
                  >
                    <span className="text-cap font-mono text-fg truncate">{basenameOf(f.path)}</span>
                    {dirnameOf(f.path) && (
                      <span className="text-mini font-mono text-fg-muted truncate">{dirnameOf(f.path)}</span>
                    )}
                  </button>
                  <DiffFileStat file={f} />
                  {isWorkspaceRelative(f.path) && (
                    <button
                      type="button"
                      title="Edit file"
                      aria-label={`Edit ${basenameOf(f.path)}`}
                      onClick={() => onEditFile(f.path)}
                      className={`${ROW_ICON} ${HOVER_REVEAL}`}
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                  )}
                  {!isDocuments && (
                    <button
                      type="button"
                      title="Revert file"
                      aria-label={`Revert ${basenameOf(f.path)}`}
                      onClick={() => handleRevert(f.path)}
                      disabled={isReverting}
                      className={ROW_ICON}
                    >
                      {isReverting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Undo2 className="w-3 h-3" />}
                    </button>
                  )}
                </div>
              );
            })}
            {omitted > 0 && (
              <div className="px-1.5 py-1 text-mini text-fg-muted">
                and {omitted} more new file{omitted === 1 ? '' : 's'}
              </div>
            )}
          </div>

          {/* Selected file diff */}
          <div className="flex-1 min-h-0 flex flex-col">
            {selectedFile && (
              <div className="shrink-0 px-3 py-2 border-b border-line">
                <span className="block text-cap font-mono font-semibold text-fg truncate" title={selectedFile.path}>{selectedFile.path}</span>
              </div>
            )}
            <div className="flex-1 overflow-auto font-mono text-cap leading-5 py-1 pb-2">
              {selectedFile && !selectedFile.patch ? (
                <div className="px-4 py-3 text-cap text-fg-muted font-sans">
                  {noPatchNote(selectedFile)}
                </div>
              ) : (
                patchLines.map((line, i) => <DiffLine key={i} line={line} />)
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
