import { useState, useCallback, useEffect, useRef } from 'react';
import { ChevronDown, TerminalSquare, FileText, X, PanelLeftClose } from 'lucide-react';
import type { OpenFile } from '../../lib/types';
import type { TerminalRow } from '../../lib/api/terminal';

interface IdeSidebarProps {
  terminals: TerminalRow[];
  activeTerminalId: string | null;
  /** Focuses the tab AND switches the bottom panel's active terminal. */
  onSelectTerminal: (id: string) => void;
  openFiles: OpenFile[];
  activeFilePath: string | null;
  onSelectFile: (path: string) => void;
  onCloseFile: (path: string) => void;
  /** Collapse this pane to its rail; omitted on surfaces with no rail. */
  onCollapse?: () => void;
  /**
   * Show a group because the user clicked its rail icon. The nonce makes a
   * repeat click of the same icon reveal again.
   */
  reveal?: { group: 'terminals' | 'editors'; nonce: number } | null;
}

/**
 * The IDE's left sessions sidebar (mock A): collapsible Terminals and Open
 * editors groups. Rows are views over state owned by IdePage -- the terminal
 * rows are the SAME server rows the bottom panel renders, so clicking here
 * focuses there.
 */
export default function IdeSidebar({
  terminals, activeTerminalId, onSelectTerminal,
  openFiles, activeFilePath, onSelectFile, onCloseFile,
  onCollapse, reveal,
}: IdeSidebarProps) {
  const [collapsed, setCollapsed] = useState<{ terminals: boolean; editors: boolean }>({
    terminals: false, editors: false,
  });
  const toggle = useCallback((key: 'terminals' | 'editors') => {
    setCollapsed(prev => ({ ...prev, [key]: !prev[key] }));
  }, []);

  // A rail icon promises to show ITS group, so a group the user had folded away
  // is unfolded and scrolled to. Unfolding is a state adjustment for a changed
  // prop, so it happens DURING the render that first sees the new nonce (the
  // render-phase pattern) rather than in an effect; only the scroll, which
  // is a DOM call and not state, waits for the commit.
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const revealNonce = reveal?.nonce;
  const revealGroup = reveal?.group;
  const [seenNonce, setSeenNonce] = useState(revealNonce);
  if (revealGroup && revealNonce !== seenNonce) {
    setSeenNonce(revealNonce);
    if (collapsed[revealGroup]) setCollapsed({ ...collapsed, [revealGroup]: false });
  }
  useEffect(() => {
    if (!revealGroup) return;
    groupRefs.current[revealGroup]?.scrollIntoView({ block: 'nearest' });
  }, [revealGroup, revealNonce]);

  return (
    <div className="h-full flex flex-col min-h-0" style={{ background: 'var(--ide-sidebar-bg)', borderRight: '1px solid var(--ide-border)' }}>
      <div className="pl-4 pr-1 pt-2 pb-1.5 flex items-center text-cap font-semibold text-[var(--ide-text)] shrink-0">
        <span>Sessions</span>
        {onCollapse && (
          <button
            onClick={onCollapse}
            className="active:opacity-70 relative before:absolute before:content-[''] before:-inset-px ml-auto w-6 h-6 coarse:w-11 coarse:h-11 inline-flex items-center justify-center rounded hover:text-[var(--ide-text)] hover:bg-[var(--ide-row-hover)] transition-colors"
            title="Collapse (Ctrl+B)"
            aria-label="Collapse sessions pane"
          >
            <PanelLeftClose className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto pb-3">
        <Group
          label="Terminals"
          count={terminals.length}
          collapsed={collapsed.terminals}
          onToggle={() => toggle('terminals')}
          elementRef={(el) => { groupRefs.current.terminals = el; }}
        >
          {terminals.map(t => (
            <div
              key={t.id}
              role="button"
              tabIndex={0}
              onClick={() => onSelectTerminal(t.id)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectTerminal(t.id); } }}
              className={`flex items-center gap-1.5 pl-[26px] pr-2 py-[3px] min-h-6 coarse:min-h-11 cursor-pointer text-body ${t.id === activeTerminalId ? 'bg-[var(--ide-list-active)] text-[var(--ide-text-bright)]' : 'text-[var(--ide-text)] hover:bg-[var(--ide-list-hover)]'}`}
            >
              {/* State is shape as well as colour: a filled dot runs, a hollow
                  ring is stopped; the word rides along for screen readers. */}
              <span
                className="w-[7px] h-[7px] rounded-full shrink-0"
                title={t.alive ? 'Shell running' : 'Stopped'}
                style={t.alive
                  ? { background: 'var(--ide-dot-running)' }
                  : { boxShadow: 'inset 0 0 0 1px var(--ide-dot-idle)' }}
              />
              <span className="sr-only">{t.alive ? 'Shell running: ' : 'Stopped: '}</span>
              <TerminalSquare className="w-3.5 h-3.5 shrink-0 text-[var(--ide-text-dim)]" />
              <span className="truncate">{t.name}</span>
            </div>
          ))}
          {terminals.length === 0 && (
            <div className="pl-[26px] py-1 text-cap text-[var(--ide-text-faint)]">none</div>
          )}
        </Group>

        <Group
          label="Open editors"
          count={openFiles.length}
          collapsed={collapsed.editors}
          onToggle={() => toggle('editors')}
          elementRef={(el) => { groupRefs.current.editors = el; }}
        >
          {openFiles.map(f => (
            <div
              key={f.path}
              role="button"
              tabIndex={0}
              onClick={() => onSelectFile(f.path)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectFile(f.path); } }}
              className={`group flex items-center gap-1.5 pl-[26px] pr-2 py-[3px] min-h-6 coarse:min-h-11 cursor-pointer text-body ${f.path === activeFilePath ? 'bg-[var(--ide-list-active)] text-[var(--ide-text-bright)]' : 'text-[var(--ide-text)] hover:bg-[var(--ide-list-hover)]'}`}
              title={f.path}
            >
              <FileText className="w-3.5 h-3.5 shrink-0 text-[var(--ide-text-dim)]" />
              <span className="truncate flex-1">{f.name}</span>
              {f.isDirty && (
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: 'var(--ide-dot-attention)' }} />
              )}
              <button
                onClick={(e) => { e.stopPropagation(); onCloseFile(f.path); }}
                className="active:opacity-70 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 coarse:opacity-100 hover:bg-[var(--ide-row-hover)] rounded min-w-6 min-h-6 coarse:min-w-11 coarse:min-h-11 inline-flex items-center justify-center shrink-0"
                title="Close editor"
                aria-label={`Close ${f.name}`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
          {openFiles.length === 0 && (
            <div className="pl-[26px] py-1 text-cap text-[var(--ide-text-faint)]">none</div>
          )}
        </Group>
      </div>
    </div>
  );
}

function Group({ label, count, collapsed, onToggle, elementRef, children }: {
  label: string;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  elementRef?: (el: HTMLDivElement | null) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-0.5" ref={elementRef}>
      <button
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="active:scale-[0.97] transition-transform duration-100 w-full flex items-center gap-1 px-2 py-[3px] min-h-6 coarse:min-h-11 text-cap font-semibold text-[var(--ide-text)] hover:bg-[var(--ide-list-hover)]"
      >
        <ChevronDown
          className="w-3.5 h-3.5 text-[var(--ide-text-dim)] transition-transform"
          style={collapsed ? { transform: 'rotate(-90deg)' } : undefined}
        />
        <span>{label}</span>
        <span className="ml-auto font-normal font-mono tabular-nums text-[var(--ide-text-faint)]">{count}</span>
      </button>
      {!collapsed && <div>{children}</div>}
    </div>
  );
}
