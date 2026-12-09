import type { ThreadDiffFile } from '../../lib/types/thread';

/**
 * The per-file stat shared by every diff list (AgentChangesPanel,
 * ThreadDiffView, PersistedDiffView). One place decides how a file with NO line
 * count renders: an untracked file's contents are never read by the server
 * (`added`/`removed` are null), so it shows as "new", never "+0". Older
 * persisted snapshots carry numeric counts and no `status`; they render as they
 * always did. The matching diff-pane text is `lib/diff-file.ts#noPatchNote`.
 */
export default function DiffFileStat({ file }: { file: ThreadDiffFile }) {
  return (
    <span className="shrink-0 flex items-center gap-1.5 text-mini font-mono tabular-nums">
      {file.status === 'untracked' ? (
        <span className="text-ok">new</span>
      ) : file.status === 'touched' ? (
        <span className="text-fg-muted">written</span>
      ) : file.binary ? (
        <span className="text-fg-muted">BIN</span>
      ) : (
        <>
          <span className="text-ok">+{file.added}</span>
          <span className="text-err">-{file.removed}</span>
        </>
      )}
    </span>
  );
}
