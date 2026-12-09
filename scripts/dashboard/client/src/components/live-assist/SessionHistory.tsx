import { useState, useMemo } from 'react';
import { pluralize } from '../../lib/plural';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2, History, Play, RotateCcw, Edit2, Check, X, Search } from 'lucide-react';
import { fetchLiveAssistSessions, deleteLiveAssistSession, updateLiveAssistSessionLabel } from '../../lib/api';
import { formatDurationSec } from '../../lib/format';
import type { SessionMeta, ResumeContextMode } from '../../lib/types';
import ResumeDialog from './ResumeDialog';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { Input, Select } from '../ui/Field';
import { OverflowMenu } from '../ui/OverflowMenu';
import SegmentedControl from './SegmentedControl';

interface SessionHistoryProps {
  onReplay: (sessionId: string) => void;
  onResume: (sessionId: string, contextMode: ResumeContextMode) => void;
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

type TimeFilter = 'all' | 'week' | 'month';
type SortMode = 'newest' | 'longest' | 'most-cards';

function isWithinWeek(iso: string): boolean {
  const d = new Date(iso);
  const now = new Date();
  return now.getTime() - d.getTime() < 7 * 24 * 60 * 60 * 1000;
}

function isWithinMonth(iso: string): boolean {
  const d = new Date(iso);
  const now = new Date();
  return now.getTime() - d.getTime() < 30 * 24 * 60 * 60 * 1000;
}

export default function SessionHistory({ onReplay, onResume }: SessionHistoryProps) {
  const queryClient = useQueryClient();
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
  const [editLabelValue, setEditLabelValue] = useState('');
  const [resumeDialogId, setResumeDialogId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('newest');

  const { data: sessions, isLoading } = useQuery({
    queryKey: ['live-assist-sessions'],
    queryFn: fetchLiveAssistSessions,
  });

  const deleteMut = useMutation({
    mutationFn: deleteLiveAssistSession,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-sessions'] });
      setConfirmDeleteId(null);
    },
  });

  const labelMut = useMutation({
    mutationFn: ({ id, label }: { id: string; label: string }) => updateLiveAssistSessionLabel(id, label),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['live-assist-sessions'] });
      setEditingLabelId(null);
    },
  });

  const handleLabelSave = (sessionId: string) => {
    const trimmed = editLabelValue.trim();
    if (trimmed) {
      labelMut.mutate({ id: sessionId, label: trimmed });
    } else {
      setEditingLabelId(null);
    }
  };

  const handleResumeConfirm = (mode: ResumeContextMode) => {
    if (resumeDialogId) {
      onResume(resumeDialogId, mode);
      setResumeDialogId(null);
    }
  };

  // Filtered and sorted sessions
  const filteredSessions = useMemo(() => {
    if (!sessions) return [];
    let result = [...sessions];

    // Text search
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      result = result.filter(
        (s: SessionMeta) =>
          s.label.toLowerCase().includes(q) ||
          (s.agentName && s.agentName.toLowerCase().includes(q))
      );
    }

    // Time filter
    if (timeFilter === 'week') {
      result = result.filter((s: SessionMeta) => isWithinWeek(s.createdAt));
    } else if (timeFilter === 'month') {
      result = result.filter((s: SessionMeta) => isWithinMonth(s.createdAt));
    }

    // Sort
    if (sortMode === 'longest') {
      result.sort((a: SessionMeta, b: SessionMeta) => b.duration - a.duration);
    } else if (sortMode === 'most-cards') {
      result.sort((a: SessionMeta, b: SessionMeta) => b.totalCards - a.totalCards);
    }
    // 'newest' is default server order

    return result;
  }, [sessions, searchQuery, timeFilter, sortMode]);

  // Resume dialog session label
  const resumeSession = sessions?.find((s: SessionMeta) => s.id === resumeDialogId);

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="skeleton h-12 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  if (!sessions || sessions.length === 0) {
    return (
      <div className="rounded-xl border border-line bg-surface p-8 text-center text-fg-muted">
        <History className="w-8 h-8 mx-auto mb-2 opacity-40" />
        <div className="text-sm">No saved sessions yet</div>
      </div>
    );
  }

  return (
    <>
      {/* Search and filters */}
      <div className="space-y-2 mb-3">
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 relative">
            <Icon icon={Search} size="xs" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-muted pointer-events-none" />
            <Input
              type="text"
              aria-label="Search sessions"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search sessions..."
              className="pl-7"
            />
          </div>
          <div className="shrink-0">
            <Select
              aria-label="Sort sessions"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
            >
              <option value="newest">Newest</option>
              <option value="longest">Longest</option>
              <option value="most-cards">Most Cards</option>
            </Select>
          </div>
        </div>
        <SegmentedControl
          kind="group"
          label="Time filter"
          segments={[
            { key: 'all', label: 'All' },
            { key: 'week', label: 'This week' },
            { key: 'month', label: 'This month' },
          ]}
          value={timeFilter}
          onChange={setTimeFilter}
        />
      </div>

      {filteredSessions.length === 0 && (
        <div className="rounded-xl border border-line bg-surface p-6 text-center text-fg-muted">
          <div className="text-sm">No sessions match your search</div>
        </div>
      )}

      {filteredSessions.length > 0 && (
      <div className="rounded-xl border border-line bg-surface overflow-hidden divide-y divide-line">
        {filteredSessions.map((session: SessionMeta) => (
          <div
            key={session.id}
            data-session-row
            className="pl-3 pr-1 py-1 hover:bg-surface-2 transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              {editingLabelId === session.id ? (
                <div className="flex-1 min-w-0 py-1">
                  <div className="flex items-center gap-1 min-w-0">
                    <Input
                      type="text"
                      aria-label="Session label"
                      value={editLabelValue}
                      onChange={(e) => setEditLabelValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleLabelSave(session.id);
                        if (e.key === 'Escape') setEditingLabelId(null);
                      }}
                      className="w-40 min-w-0"
                      autoFocus
                    />
                    <IconButton icon={Check} label="Save label" size="sm" onClick={() => handleLabelSave(session.id)} />
                    <IconButton icon={X} label="Cancel label edit" size="sm" onClick={() => setEditingLabelId(null)} />
                  </div>
                <div className="flex items-center gap-3 text-mini text-fg-muted mt-0.5 flex-wrap font-mono tabular-nums">
                  <span>{formatDate(session.createdAt)}</span>
                  <span className="font-mono tabular-nums text-fg-2">{formatDurationSec(session.duration)}</span>
                  <span>{pluralize(session.totalChunks, 'chunk')}</span>
                  <span>{pluralize(session.totalCards, 'card')}</span>
                  {session.totalRuns > 1 && (
                    <span className="text-fg-2">
                      {pluralize(session.totalRuns, 'run')}
                    </span>
                  )}
                </div>
                </div>
              ) : (
                /* The row is the Replay action (a real button, so a keyboard
                   reaches it). The title gets the full width; Resume and Replay
                   are labelled in the menu (LIBB-17: three icons truncated it). */
                <button type="button" className="flex-1 min-w-0 py-1 text-left" onClick={() => onReplay(session.id)}>
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className="text-sm font-medium text-fg truncate" title={session.label}>
                      {session.label}
                    </span>
                    <span className="text-mini text-fg-muted">
                      {session.sessionMode}
                    </span>
                    {/* Agent name: plain muted text, mono (an id) */}
                    {session.agentName && session.agentName !== 'custom' && (
                      <span className="text-mini font-mono text-fg-muted truncate">
                        {session.agentName}
                      </span>
                    )}
                  </div>
                <div className="flex items-center gap-3 text-mini text-fg-muted mt-0.5 flex-wrap font-mono tabular-nums">
                  <span>{formatDate(session.createdAt)}</span>
                  <span className="font-mono tabular-nums text-fg-2">{formatDurationSec(session.duration)}</span>
                  <span>{pluralize(session.totalChunks, 'chunk')}</span>
                  <span>{pluralize(session.totalCards, 'card')}</span>
                  {session.totalRuns > 1 && (
                    <span className="text-fg-2">
                      {pluralize(session.totalRuns, 'run')}
                    </span>
                  )}
                </div>
                </button>
              )}

              {/* Actions: the row's overflow menu (the ListRow pattern). Edit
                  label used to be opacity-0 until hover, which a finger never sends. */}
              <div className="flex items-center gap-1 coarse:gap-0 shrink-0" onClick={(e) => e.stopPropagation()}>
                {confirmDeleteId === session.id ? (
                  <div className="flex items-center gap-2">
                    <Button variant="danger" size="sm" loading={deleteMut.isPending} onClick={() => deleteMut.mutate(session.id)}>
                      Delete
                    </Button>
                    <Button size="sm" onClick={() => setConfirmDeleteId(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <>
                    <OverflowMenu
                      label={session.label}
                      size="sm"
                      actions={[
                        { label: 'Resume', icon: RotateCcw, onSelect: () => setResumeDialogId(session.id) },
                        { label: 'Replay', icon: Play, onSelect: () => onReplay(session.id) },
                        {
                          label: 'Edit label',
                          icon: Edit2,
                          onSelect: () => {
                            setEditLabelValue(session.label);
                            setEditingLabelId(session.id);
                          },
                        },
                        { label: 'Delete session', icon: Trash2, danger: true, onSelect: () => setConfirmDeleteId(session.id) },
                      ]}
                    />
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
      )}

      {/* Resume dialog (shared component) */}
      <ResumeDialog
        isOpen={!!resumeDialogId}
        onClose={() => setResumeDialogId(null)}
        onConfirm={handleResumeConfirm}
        sessionLabel={resumeSession?.label}
      />
    </>
  );
}
