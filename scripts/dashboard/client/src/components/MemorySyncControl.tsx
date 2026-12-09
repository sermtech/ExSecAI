import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, ToggleLeft, ToggleRight } from 'lucide-react';
import { fetchMemorySyncStatus, triggerMemorySync, toggleMemoryAutoSync } from '../lib/api';
import { Button } from './ui/Button';
import { SettingsBlock } from './settings/SettingsBlock';

const STATUS_QUERY_KEY = ['memory-sync-status'] as const;

function formatLastSync(ts: number): string {
  if (!ts) return 'never';
  const ageSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (ageSec < 60) return `${ageSec}s ago`;
  if (ageSec < 3600) return `${Math.floor(ageSec / 60)}m ago`;
  return `${Math.floor(ageSec / 3600)}h ago`;
}

/**
 * Shared status query + toggle/sync mutations. Both Badge and Section read
 * from the same query key so they stay in sync without prop-drilling.
 */
function useMemorySyncControls() {
  const qc = useQueryClient();
  const { data: status } = useQuery({
    queryKey: STATUS_QUERY_KEY,
    queryFn: fetchMemorySyncStatus,
    refetchInterval: 30_000,
    staleTime: 5_000,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
  const toggleMut = useMutation({
    mutationFn: (enabled: boolean) => toggleMemoryAutoSync(enabled),
    onSuccess: invalidate,
  });
  const syncMut = useMutation({
    mutationFn: triggerMemorySync,
    onSuccess: invalidate,
  });

  return { status, toggleMut, syncMut };
}

/**
 * Compact badge for the MemoryPage header. Shows current state +
 * inline toggle + Sync Now button.
 */
export function MemorySyncBadge() {
  const { status, toggleMut, syncMut } = useMemorySyncControls();

  if (!status) return null;
  const enabled = status.autoSyncEnabled;
  const syncing = status.syncing || syncMut.isPending;

  return (
    <div className="flex flex-wrap items-center gap-x-2 text-cap">
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        onClick={() => toggleMut.mutate(!enabled)}
        disabled={toggleMut.isPending}
        title={enabled ? 'Auto-sync ON: watcher fires on MEMORY/ changes' : 'Auto-sync OFF: changes ignored until you click Sync now'}
        className="relative before:absolute before:content-[''] before:-inset-px inline-flex items-center gap-1 min-h-6 coarse:min-h-11 px-1 rounded-md text-fg-2 hover:text-fg transition-colors active:opacity-70 disabled:opacity-50"
      >
        {enabled ? (
          <ToggleRight className="w-5 h-5 text-ok" />
        ) : (
          <ToggleLeft className="w-5 h-5 text-fg-muted" />
        )}
        <span>Auto-sync {enabled ? 'on' : 'off'}</span>
      </button>
      <span className="text-fg-muted" aria-hidden="true">|</span>
      <span className="text-fg-muted" title={`${status.filesIndexed} files indexed`}>
        last: {formatLastSync(status.lastSyncCompletedAt)}
      </span>
      <Button size="sm" variant="ghost" icon={RefreshCw} loading={syncing} onClick={() => syncMut.mutate()} title="Run one sync now">
        Sync now
      </Button>
    </div>
  );
}

/**
 * The Settings block (Context and memory). Same controls plus descriptive copy
 * and the watcher-status readouts.
 */
export function MemorySyncSection() {
  const { status, toggleMut, syncMut } = useMemorySyncControls();

  const enabled = status?.autoSyncEnabled ?? true;
  const syncing = !!status?.syncing || syncMut.isPending;

  return (
    <SettingsBlock
      title="Memory and indexing"
      setting="memorySync"
      description={
        <>
          Auto-sync MEMORY/: when on, the watcher runs a sync 60s after any
          MEMORY/*.md change. When off, the watcher does not start; vector and
          graph search still work through an on-demand sync (Sync now, or the
          first chat that asks for memory context). Saves at once and survives a
          server restart.
        </>
      }
      actions={
        <button
          type="button"
          onClick={() => toggleMut.mutate(!enabled)}
          disabled={toggleMut.isPending}
          className="flex items-center gap-2 text-body font-medium text-fg-2 active:opacity-70 coarse:min-w-11 coarse:min-h-11 coarse:inline-flex coarse:items-center coarse:justify-center"
          aria-label={enabled ? 'Disable auto-sync' : 'Enable auto-sync'}
        >
          {enabled ? (
            <ToggleRight aria-hidden="true" className="w-6 h-6 text-ok" />
          ) : (
            <ToggleLeft aria-hidden="true" className="w-6 h-6 text-fg-muted" />
          )}
          <span aria-hidden="true">{enabled ? 'On' : 'Off'}</span>
        </button>
      }
    >
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-fg-2">
        <div>
          <dt className="text-fg-muted">Watcher</dt>
          <dd>{status?.watcherActive ? 'active' : 'stopped'}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Last sync</dt>
          <dd className="font-mono tabular-nums">{formatLastSync(status?.lastSyncCompletedAt ?? 0)}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Files indexed</dt>
          <dd className="font-mono tabular-nums">{status?.filesIndexed ?? 0}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Currently syncing</dt>
          <dd>{syncing ? 'yes' : 'no'}</dd>
        </div>
      </dl>

      <button
        type="button"
        onClick={() => syncMut.mutate()}
        disabled={syncing}
        className="relative before:absolute before:content-[''] before:-inset-px h-9 coarse:min-h-11 px-3 rounded-md border border-line bg-surface hover:bg-surface-2 text-fg-2 hover:text-fg transition-colors active:scale-[0.97] disabled:opacity-50 inline-flex items-center justify-center gap-2 text-body"
      >
        <RefreshCw aria-hidden="true" className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
        {syncing ? 'Syncing...' : 'Sync now'}
      </button>
    </SettingsBlock>
  );
}
