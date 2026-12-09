import { useState, useRef, useEffect, useCallback } from 'react';
import { Search, X, Star, ChevronDown, Pencil } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { OverflowMenu } from '../ui/OverflowMenu';
import BottomSheet from '../ui/BottomSheet';
import { Button } from '../ui/Button';
import { useIsCompact } from '../../hooks/useIsMobile';

interface Agent {
  name: string;
  role: string;
}

interface AgentPickerProps {
  agents: Agent[];
  selectedAgent: string;
  onSelect: (agentName: string) => void;
  defaultAgent: string;
  onToggleDefault: () => void;
  onEdit?: () => void;
}

const RECENT_AGENTS_KEY = 'live-assist-recent-agents';
const MAX_RECENT = 3;

function loadRecentAgents(): string[] {
  try {
    const stored = localStorage.getItem(RECENT_AGENTS_KEY);
    if (stored) return JSON.parse(stored);
  } catch { /* ignore */ }
  return [];
}

function saveRecentAgent(name: string) {
  try {
    const recent = loadRecentAgents().filter((n) => n !== name);
    recent.unshift(name);
    localStorage.setItem(RECENT_AGENTS_KEY, JSON.stringify(recent.slice(0, MAX_RECENT)));
  } catch { /* ignore */ }
}

export default function AgentPicker({
  agents,
  selectedAgent,
  onSelect,
  defaultAgent,
  onToggleDefault,
  onEdit,
}: AgentPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  // Below lg the list is a bottom sheet and the search is NOT focused: on a
  // phone the keyboard rose over the list it was meant to filter (LIBB-13).
  const compact = useIsCompact();
  const [search, setSearch] = useState('');
  const [highlightIndex, setHighlightIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const recentAgents = loadRecentAgents();

  // Filter agents by search term
  const filtered = agents.filter((a) =>
    a.name.toLowerCase().includes(search.toLowerCase())
  );

  // Sort: recent first, then alphabetical
  const sorted = [...filtered].sort((a, b) => {
    const aRecent = recentAgents.indexOf(a.name);
    const bRecent = recentAgents.indexOf(b.name);
    if (aRecent !== -1 && bRecent !== -1) return aRecent - bRecent;
    if (aRecent !== -1) return -1;
    if (bRecent !== -1) return 1;
    return a.name.localeCompare(b.name);
  });

  // Selected agent details
  const selectedAgentData = agents.find((a) => a.name === selectedAgent);

  // Close on outside click (the popover only: the sheet is portalled, so a
  // tap inside it is "outside" this container, and it has its own scrim).
  useEffect(() => {
    if (!isOpen || compact) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [isOpen, compact]);

  // Reset highlight on filter change
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setHighlightIndex(0);
  }, [search]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Scroll highlighted item into view
  useEffect(() => {
    if (!listRef.current) return;
    const items = listRef.current.querySelectorAll('[data-agent-item]');
    const item = items[highlightIndex];
    if (item) item.scrollIntoView({ block: 'nearest' });
  }, [highlightIndex]);

  const handleSelect = useCallback((name: string) => {
    onSelect(name);
    saveRecentAgent(name);
    setIsOpen(false);
    setSearch('');
  }, [onSelect]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((prev) => Math.min(prev + 1, sorted.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (sorted[highlightIndex]) handleSelect(sorted[highlightIndex].name);
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      setSearch('');
    }
  };

  const toggleOpen = () => {
    setIsOpen(!isOpen);
    if (!isOpen && !compact) setTimeout(() => inputRef.current?.focus(), 0);
  };

  const searchRow = (
    <>
      {/* Search input: 16px on a finger so iOS does not zoom on focus */}
      <div className="flex items-center gap-2 pl-2 pr-1 py-1 border-b border-line">
        <Icon icon={Search} size="sm" className="text-fg-muted" />
        <input
          ref={inputRef}
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search agents..."
          aria-label="Search agents"
          className="flex-1 min-w-0 h-7 coarse:min-h-11 text-body coarse:text-lead bg-transparent text-fg placeholder:text-fg-muted focus:outline-none"
        />
        {search && (
          <IconButton icon={X} label="Clear search" size="sm" onClick={() => setSearch('')} />
        )}
      </div>
    </>
  );

  const agentList = (
    <>
      {/* Agent list */}
      <div ref={listRef} className="max-h-48 coarse:max-h-64 overflow-y-auto">
        {sorted.length === 0 && (
          <div className="px-3 py-3 text-xs text-fg-muted text-center">
            No agents match "{search}"
          </div>
        )}
        {sorted.map((agent, idx) => {
          const isHighlighted = idx === highlightIndex;
          const isSelected = agent.name === selectedAgent;
          const isRecent = recentAgents.includes(agent.name);
          return (
            <button
              key={agent.name}
              type="button"
              data-agent-item
              onClick={() => handleSelect(agent.name)}
              onMouseEnter={() => setHighlightIndex(idx)}
              className={`w-full flex items-center gap-1.5 min-h-8 coarse:min-h-11 text-left px-3 text-body transition-colors active:opacity-70 ${
                isHighlighted ? 'bg-surface' : ''
              } ${isSelected ? 'text-accent font-medium' : 'text-fg'}`}
            >
              <span className="truncate">{agent.name}</span>
              {isRecent && !search && (
                <span className="text-mini text-fg-muted flex-shrink-0">
                  recent
                </span>
              )}
              {agent.name === defaultAgent && (
                <Icon icon={Star} size="xs" label="Default agent" className="text-warn fill-current" />
              )}
            </button>
          );
        })}
      </div>
    </>
  );

  return (
    <div ref={containerRef} className="relative min-w-0">
      {/* The trigger and the agent actions are SIBLINGS: a "..." button inside
          the trigger was one tap target owning another, and on a phone the
          inner 22px one could not be hit. 32px with a mouse, 44 on a finger;
          the square before: layer is the WebKit rounded hit-test fix. */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={toggleOpen}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          className="relative before:absolute before:content-[''] before:-inset-px flex-1 min-w-0 flex items-center gap-1.5 h-8 coarse:min-h-11 px-2.5 rounded-md border border-line bg-bg text-body text-fg text-left hover:border-line-strong transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <span className={`truncate flex-1 min-w-0 ${selectedAgent ? '' : 'text-fg-muted'}`}>
            {selectedAgent || 'Select an agent...'}
          </span>
          <Icon icon={ChevronDown} size="sm" className="text-fg-muted" />
        </button>
        {selectedAgent && (
          <OverflowMenu
            label={selectedAgent}
            actions={[
              {
                label: selectedAgent === defaultAgent ? 'Remove default' : 'Set as default',
                icon: Star,
                onSelect: onToggleDefault,
              },
              ...(onEdit ? [{ label: 'Edit agent', icon: Pencil, onSelect: onEdit }] : []),
            ]}
          />
        )}
      </div>

      {/* Description text */}
      {selectedAgentData && !isOpen && (
        <p className="text-xs text-fg-2 mt-1 truncate" title={selectedAgentData.role}>
          {selectedAgentData.role}
        </p>
      )}

      {/* Dropdown: a popover with a mouse-width screen, a sheet below lg */}
      {isOpen && !compact && (
        <div className="absolute top-full left-0 right-0 z-dropdown mt-1 rounded-md border border-line bg-bg shadow-lg overflow-hidden">
          {searchRow}
          {agentList}
        </div>
      )}
      {isOpen && compact && (
        <BottomSheet
          label="Choose an agent"
          onClose={() => { setIsOpen(false); setSearch(''); }}
          header={(
            <div>
              {/* Done comes BEFORE the search field: the sheet's focus trap
                  focuses the first focusable element, and on a phone a focused
                  field raises the keyboard over the list (LIBB-13). */}
              <div className="flex items-center justify-between px-4 py-2">
                <p className="text-title font-semibold text-fg">Choose an agent</p>
                <Button variant="secondary" size="sm" onClick={() => { setIsOpen(false); setSearch(''); }}>Done</Button>
              </div>
              <div className="px-2">{searchRow}</div>
            </div>
          )}
        >
          {agentList}
        </BottomSheet>
      )}
    </div>
  );
}
