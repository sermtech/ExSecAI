import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PanelRightClose } from 'lucide-react';
import FileTreePanel from '../files/FileTreePanel';
import AgentChangesPanel from '../workspace/AgentLane/AgentChangesPanel';
import AgentFileEditorModal from '../workspace/AgentLane/AgentFileEditorModal';
import SubagentPanel from '../task-detail/SubagentPanel';
import type { RightTab } from '../../hooks/useChatPanes';
import type { ThreadDiff } from '../../lib/types/thread';
import type { TraceEvent } from '../../lib/types';
import type { NavChat } from './nav/types';
import { elapsedLabel, harnessChipLabel } from './nav/nav-model';

export interface ChatSidePaneProps {
  tab: RightTab;
  onTabChange: (tab: RightTab) => void;
  /** Absent in a phone sheet: the sheet has its own Close and names the project. */
  onCollapse?: () => void;
  /** The active tab's project. General is the data root; a workspace has a directory tree and a diff. */
  project: { id: string; name: string; kind: 'general' | 'workspace' };
  /** The active WORKSPACE chat's live diff (from its socket); null for General or before the first turn. */
  changes: ThreadDiff | null;
  /** The project's chats that are not idle (running / queued / error / unread). */
  agents: NavChat[];
  onOpenAgent: (chat: NavChat) => void;
  /** The General main chat's `subtask_*` events (only it has a subagent path). */
  subagentTrace: TraceEvent[];
  /** True when the active tab is the General main chat. */
  mainActive: boolean;
  now: number;
}

const TABS: { key: RightTab; label: string }[] = [
  { key: 'files', label: 'Files' },
  { key: 'changes', label: 'Changes' },
  { key: 'agents', label: 'Agents' },
  { key: 'subagents', label: 'Subagents' },
];

function Note({ children }: { children: string }) {
  return <p className="px-3 py-3 text-cap text-[var(--text-muted)]">{children}</p>;
}

/**
 * The chat panel's expanded right pane (mock D "Explorer"): Files / Changes /
 * Agents / Subagents for the ACTIVE tab's project. Every body is an existing
 * component -- FileTreePanel (what AgentFileRail hosts), AgentChangesPanel,
 * SubagentPanel -- so this file decides only which one shows and for what.
 */
export default function ChatSidePane({
  tab, onTabChange, onCollapse, project, changes, agents, onOpenAgent, subagentTrace, mainActive, now,
}: ChatSidePaneProps) {
  const navigate = useNavigate();
  const [editorFile, setEditorFile] = useState<string | null>(null);
  const isWorkspace = project.kind === 'workspace';

  return (
    <aside className="flex flex-col h-full min-h-0 bg-[var(--bg-secondary)] border-l border-[var(--border-default)]">
      <div className="shrink-0 flex items-center gap-1 px-2 pt-2 pb-1">
        {/* WRAPS rather than scrolls sideways (CHAT-25): a narrow pane clipped
            "Subagents" to "Subagen" with no sign more was there. */}
        <div role="tablist" aria-label="Explorer" className="flex flex-wrap items-center gap-0.5 min-w-0">
          {TABS.map(({ key, label }) => {
            const count = key === 'changes' ? changes?.files.length ?? 0 : key === 'agents' ? agents.length : 0;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => onTabChange(key)}
                className={`touch-compact relative before:absolute before:content-[''] before:-inset-px text-cap rounded-md px-2 py-1 inline-flex items-center gap-1 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                  tab === key
                    ? 'bg-[var(--surface-strong)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--nav-hover-bg)]'
                }`}
              >
                {label}
                {count > 0 && <span className="font-mono text-micro text-[var(--text-muted)]">{count}</span>}
              </button>
            );
          })}
        </div>
        {onCollapse && <button
          type="button"
          onClick={onCollapse}
          aria-label="Collapse explorer (Ctrl Shift E)"
          title="Collapse explorer (Ctrl Shift E)"
          className="touch-compact relative before:absolute before:content-[''] before:-inset-px ml-auto shrink-0 grid place-items-center rounded-md p-1 text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
        >
          <PanelRightClose className="w-3.5 h-3.5" />
        </button>}
      </div>
      {onCollapse && <div className="px-3 pb-1 text-mini text-[var(--text-muted)] truncate">{project.name}</div>}

      <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
        {tab === 'files' && (
          isWorkspace ? (
            <FileTreePanel key={project.id} workspaceId={project.id} onFileOpen={(f) => setEditorFile(f.path)} />
          ) : (
            // No workspaceId = the global project tree, the one the Files page
            // browses; opening a file goes to that page, which already edits it.
            <FileTreePanel key="general" onFileOpen={(f) => navigate(`/files?path=${encodeURIComponent(f.path)}`)} />
          )
        )}

        {tab === 'changes' && (
          isWorkspace
            ? <AgentChangesPanel workspaceId={project.id} liveChanges={changes} onEditFile={setEditorFile} />
            : <Note>Changes are a workspace chat&apos;s working-tree diff; the General project has none.</Note>
        )}

        {tab === 'agents' && (
          agents.length === 0 ? (
            <Note>No chat in this project is running, queued, errored or unread.</Note>
          ) : (
            <ul className="flex flex-col gap-0.5 px-2 py-1">
              {agents.map((a) => (
                <li key={a.key}>
                  <button
                    type="button"
                    onClick={() => onOpenAgent(a)}
                    className="w-full text-left rounded-md px-2 py-1.5 hover:bg-[var(--nav-hover-bg)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
                  >
                    <span className="flex items-center gap-1.5 text-body min-w-0">
                      <span className="font-mono text-mini text-[var(--text-secondary)] border border-[var(--border-hover)] rounded-md px-1 shrink-0">
                        {harnessChipLabel(a.harness)}
                      </span>
                      <span className="truncate text-[var(--text-primary)]">{a.title}</span>
                      <span className="ml-auto font-mono text-micro text-[var(--text-muted)] shrink-0">
                        {a.state === 'running' ? elapsedLabel(a.startedAt, now) : a.state}
                      </span>
                    </span>
                    {(a.lastAction || a.errorText) && (
                      <span className={`block truncate text-mini ${a.state === 'error' ? 'text-[var(--status-error)]' : 'text-[var(--text-muted)]'}`}>
                        {a.state === 'error' ? a.errorText : a.lastAction}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'subagents' && (
          !mainActive
            ? <Note>Subagents are spawned by the General main chat; this chat has none to show.</Note>
            : subagentTrace.length === 0
              ? <Note>This chat has not spawned a subagent.</Note>
              : <div className="px-2 py-1"><SubagentPanel traceEvents={subagentTrace} /></div>
        )}
      </div>

      {editorFile && isWorkspace && (
        <AgentFileEditorModal workspaceId={project.id} filePath={editorFile} onClose={() => setEditorFile(null)} />
      )}
    </aside>
  );
}
