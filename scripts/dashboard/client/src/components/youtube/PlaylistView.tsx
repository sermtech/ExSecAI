import { useState, useEffect, useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Search, Loader2, ChevronLeft, ChevronRight, AlertTriangle } from 'lucide-react';
import { getLibraryPlaylistItems, getOwnedPlaylistIds, removePlaylistItem, type SavedPlaylist, type YtVideo, type YtAction, type YtDownload, type PlaylistItemsPage } from '../../lib/api/youtube';
import { PAGE_SIZES, pageBounds, pageCount, clampPage, playlistDisplayName } from '../../lib/youtube-library-ui';
import { ACTION_META, removalNotice } from '../../lib/youtube-ui';
import { type RunOpts } from '../../hooks/useYtJobs';
import { useYtJobsShared } from '../../hooks/useYtJobsContext';
import { useConfirm } from '../../contexts/confirm-context-value';
import VideoCard from './VideoCard';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Icon } from '../ui/Icon';
import { Input, Select } from '../ui/Field';

const BATCH_ACTIONS: YtAction[] = ['transcript', 'summarize', 'kb', 'download'];

/**
 * The removal notice's reason, in words (LIBB-26). The server passes the Google
 * client's exception text through, e.g. "<HttpError 403 when requesting
 * https://youtube.googleapis.com/...>"; the raw text stays in the tooltip.
 */
function readableReason(reason: string): string {
  const m = reason.match(/HttpError (\d{3})/);
  if (!m) return reason;
  return `YouTube refused the request (HTTP ${m[1]}). This usually means the signed-in Google account was not granted YouTube access.`;
}

interface Props {
  playlist: SavedPlaylist;
  onBack: () => void;
  downloadsByVideoId?: Record<string, YtDownload>;
}

export default function PlaylistView({ playlist, onBack, downloadsByVideoId }: Props) {
  const { jobs, runAction, runMany } = useYtJobsShared();
  const confirm = useConfirm();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState<PlaylistItemsPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  // Selection persists across pages: videoId -> full video object.
  const [selected, setSelected] = useState<Map<string, YtVideo>>(new Map());
  const [batching, setBatching] = useState(false);

  // Owned playlists (removal is only possible on these). Empty when the OAuth
  // account/scope isn't set up -> no Remove control shown, plus a one-line
  // notice so the absent control explains itself.
  const { data: owned } = useQuery({ queryKey: ['youtube-owned'], queryFn: getOwnedPlaylistIds, staleTime: 60000 });
  const canRemove = !!owned?.ids?.includes(playlist.playlistId);
  const notice = removalNotice(owned, playlist.playlistId);

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => { setQ(qInput.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [qInput]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    const { offset, limit } = pageBounds(page, pageSize);
    getLibraryPlaylistItems(playlist.id, { offset, limit, q })
      .then((res) => { if (!cancelled) setData(res); })
      // A failed load is said, not shown as "No videos match".
      .catch((err: unknown) => { if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [playlist.id, page, pageSize, q, reloadNonce]);

  const removeVideo = useCallback(async (video: YtVideo) => {
    if (!await confirm({
      title: `Remove "${video.title || video.videoId}" from this YouTube playlist?`,
      message: 'This changes your real playlist on YouTube.',
      confirmLabel: 'Remove',
    })) return;
    await removePlaylistItem(playlist.id, video.videoId);
    setSelected((prev) => { const n = new Map(prev); n.delete(video.videoId); return n; });
    setReloadNonce((n) => n + 1);
  }, [playlist.id, confirm]);

  const total = data?.total ?? 0;
  const pages = pageCount(total, pageSize);
  const items = useMemo(() => data?.items ?? [], [data]);

  const toggleSelect = useCallback((video: YtVideo) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(video.videoId)) next.delete(video.videoId);
      else next.set(video.videoId, video);
      return next;
    });
  }, []);

  const selectPage = useCallback(() => {
    setSelected((prev) => {
      const next = new Map(prev);
      for (const v of items) next.set(v.videoId, v);
      return next;
    });
  }, [items]);

  const runBatch = useCallback(async (action: YtAction, opts?: RunOpts) => {
    setBatching(true);
    try {
      await runMany([...selected.values()], action, opts);
    } finally {
      setBatching(false);
    }
  }, [selected, runMany]);

  const selectedList = useMemo(() => [...selected.values()], [selected]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <IconButton icon={ArrowLeft} label="Back to library" onClick={onBack} className="shrink-0" />
        <div className="min-w-0">
          <h2 className="text-title font-semibold text-fg truncate" title={playlistDisplayName(playlist)}>{playlistDisplayName(playlist)}</h2>
          <div className="text-cap text-fg-2"><span className="font-mono tabular-nums">{total}</span> {total === 1 ? 'video' : 'videos'}{q ? ` matching "${q}"` : ''}</div>
        </div>
      </div>

      {notice && (
        <div
          className="flex items-center gap-1.5 text-cap text-warn min-w-0"
          title={notice.reason}
        >
          <Icon icon={AlertTriangle} size="xs" />
          <span className="min-w-0">{notice.message}. {readableReason(notice.reason)}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          {/* The icon overlays the input from a wrapper, never by positioning the
              primitive itself (ui/AGENTS.md className caveat). */}
          <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-fg-2">
            <Icon icon={Search} size="sm" />
          </span>
          <Input
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="Search this playlist..."
            aria-label="Search this playlist"
            className="pl-8"
          />
        </div>
        {/* Width goes on a wrapper: the primitive owns its own w-full. */}
        <div className="w-32 shrink-0">
          <Select
            value={pageSize}
            onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
            aria-label="Videos per page"
          >
            {PAGE_SIZES.map((s) => <option key={s} value={s}>{s} / page</option>)}
          </Select>
        </div>
        <Button onClick={selectPage}>Select page</Button>
      </div>

      {selected.size > 0 && (
        <div className="sticky top-14 z-sticky flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-surface border border-line-strong shadow-sm">
          <span className="text-body text-fg font-medium"><span className="font-mono tabular-nums">{selected.size}</span> selected</span>
          {BATCH_ACTIONS.map((a) => (
            <Button
              key={a}
              size="sm"
              onClick={() => runBatch(a, a === 'download' ? { resolution: '480' } : undefined)}
              disabled={batching}
            >
              {a === 'download' ? 'Download 480p' : ACTION_META[a].label}
            </Button>
          ))}
          <Button size="sm" onClick={() => setSelected(new Map())}>Clear</Button>
          {batching && <Icon icon={Loader2} size="sm" className="animate-spin text-fg-2" label="Running" />}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-body text-fg-2 py-8 justify-center">
          <Icon icon={Loader2} size="sm" className="animate-spin" /> Loading...
        </div>
      ) : loadError ? (
        <div role="alert" className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-err/30 bg-err/10">
          <span className="text-body text-err min-w-0 break-words">Could not load this playlist: {loadError}</span>
          <Button size="sm" onClick={() => setReloadNonce((n) => n + 1)}>Retry</Button>
        </div>
      ) : (
        /* Compact rows: a long playlist is scanned, not browsed (LIBB-12). */
        <div className="rounded-lg border border-line bg-surface divide-y divide-line">
          {items.map((v) => (
            <VideoCard
              key={v.videoId}
              layout="row"
              video={v}
              jobs={jobs}
              onAction={runAction}
              downloaded={downloadsByVideoId?.[v.videoId]}
              onRemove={canRemove ? removeVideo : undefined}
              selectable
              selected={selected.has(v.videoId)}
              onToggleSelect={toggleSelect}
            />
          ))}
        </div>
      )}

      {!loading && pages > 1 && (
        <div className="flex items-center justify-center gap-3 py-2">
          <IconButton icon={ChevronLeft} label="Previous page" variant="secondary" onClick={() => setPage((p) => clampPage(p - 1, total, pageSize))} disabled={page <= 1} />
          <span className="text-body text-fg-2">Page <span className="font-mono tabular-nums">{page}</span> of <span className="font-mono tabular-nums">{pages}</span></span>
          <IconButton icon={ChevronRight} label="Next page" variant="secondary" onClick={() => setPage((p) => clampPage(p + 1, total, pageSize))} disabled={page >= pages} />
        </div>
      )}

      {selectedList.length === 0 && !loading && !loadError && items.length === 0 && (
        <div className="text-body text-fg-2 text-center py-8">No videos match.</div>
      )}
    </div>
  );
}
