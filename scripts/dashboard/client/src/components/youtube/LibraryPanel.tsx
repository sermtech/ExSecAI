import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { Bookmark, Plus, Trash2, Pencil, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Input } from '../ui/Field';
import { ListRow } from '../ui/ListRow';
import {
  getLibrary, addLibraryPlaylist, addLibraryVideo,
  renameLibraryPlaylist, deleteLibraryPlaylist, refreshLibraryPlaylist,
  renameLibraryVideo, deleteLibraryVideo,
  type Library, type SavedPlaylist, type SavedVideo,
} from '../../lib/api/youtube';
import { playlistDisplayName } from '../../lib/youtube-library-ui';
import { useConfirm } from '../../contexts/confirm-context-value';

function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/\{.*"error"\s*:\s*"([^"]+)"/);
  return m ? m[1] : msg;
}

interface Props {
  activePlaylistId?: string | null;
  onOpenPlaylist: (playlist: SavedPlaylist) => void;
  onOpenVideo: (video: SavedVideo) => void;
}

export default function LibraryPanel({ activePlaylistId, onOpenPlaylist, onOpenVideo }: Props) {
  const confirm = useConfirm();
  const [lib, setLib] = useState<Library>({ playlists: [], videos: [] });
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<null | 'playlist' | 'video'>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setLib(await getLibrary());
    } catch (err) {
      setError(friendlyError(err));
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  const add = useCallback(async (kind: 'playlist' | 'video') => {
    const value = url.trim();
    if (!value) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'playlist') await addLibraryPlaylist(value);
      else await addLibraryVideo(value);
      setUrl('');
      await reload();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(null);
    }
  }, [url, reload]);

  const renamePlaylist = useCallback(async (p: SavedPlaylist) => {
    const label = window.prompt('Playlist name', playlistDisplayName(p));
    if (label == null) return;
    await renameLibraryPlaylist(p.id, label);
    await reload();
  }, [reload]);

  const removePlaylist = useCallback(async (p: SavedPlaylist) => {
    if (!await confirm({
      title: `Remove "${playlistDisplayName(p)}" from the library?`,
      message: 'The playlist stays on YouTube.',
      confirmLabel: 'Remove',
    })) return;
    await deleteLibraryPlaylist(p.id);
    await reload();
  }, [reload, confirm]);

  const refresh = useCallback(async (p: SavedPlaylist) => {
    setRefreshing(p.id);
    try {
      await refreshLibraryPlaylist(p.id);
      await reload();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setRefreshing(null);
    }
  }, [reload]);

  const renameVideo = useCallback(async (v: SavedVideo) => {
    const label = window.prompt('Video name', v.label || v.title);
    if (label == null) return;
    await renameLibraryVideo(v.id, label);
    await reload();
  }, [reload]);

  const removeVideo = useCallback(async (v: SavedVideo) => {
    if (!await confirm({ title: 'Remove this bookmark?', confirmLabel: 'Remove' })) return;
    await deleteLibraryVideo(v.id);
    await reload();
  }, [reload, confirm]);

  const empty = lib.playlists.length === 0 && lib.videos.length === 0;

  return (
    <section aria-labelledby="yt-library-heading">
      <SectionLabel id="yt-library-heading">Library</SectionLabel>
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        <div className="p-3 flex flex-col gap-2 border-b border-line">
          <div className="flex flex-wrap gap-2">
            <div className="flex-1 min-w-[12rem]">
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="Paste a playlist or video URL"
                aria-label="Playlist or video URL"
              />
            </div>
            <div className="flex gap-2 max-sm:w-full">
              <Button size="md" icon={Plus} loading={busy === 'playlist'} disabled={busy != null} onClick={() => add('playlist')} className="max-sm:flex-1">
                Save playlist
              </Button>
              <Button size="md" icon={Bookmark} loading={busy === 'video'} disabled={busy != null} onClick={() => add('video')} className="max-sm:flex-1">
                Save video
              </Button>
            </div>
          </div>
          {error && <div className="text-cap text-err">{error}</div>}
        </div>

        {empty && <div className="px-3 py-3 text-body text-fg-2">None saved yet.</div>}

        {lib.playlists.length > 0 && (
          <div>
            <GroupLabel>Playlists</GroupLabel>
            <div className="flex flex-col">
              {lib.playlists.map((p) => (
                <ListRow
                  key={p.id}
                  title={playlistDisplayName(p)}
                  subtitle={`${p.count} videos`}
                  onClick={() => onOpenPlaylist(p)}
                  className={`${activePlaylistId === p.id ? 'bg-surface-2' : 'hover:bg-surface-2'}`}
                  primary={refreshing === p.id ? <Icon icon={Loader2} className="animate-spin text-fg-2" label="Refreshing" /> : undefined}
                  actions={[
                    { label: 'Refresh', icon: RefreshCw, onSelect: () => { void refresh(p); }, disabled: refreshing === p.id },
                    { label: 'Rename', icon: Pencil, onSelect: () => { void renamePlaylist(p); } },
                    { label: 'Remove', icon: Trash2, onSelect: () => { void removePlaylist(p); }, danger: true },
                  ]}
                />
              ))}
            </div>
          </div>
        )}

        {lib.videos.length > 0 && (
          <div className={lib.playlists.length > 0 ? 'border-t border-line' : ''}>
            <GroupLabel>Videos</GroupLabel>
            <div className="flex flex-col">
              {lib.videos.map((v) => (
                <ListRow
                  key={v.id}
                  title={v.label || v.title}
                  onClick={() => onOpenVideo(v)}
                  className="hover:bg-surface-2"
                  actions={[
                    { label: 'Rename', icon: Pencil, onSelect: () => { void renameVideo(v); } },
                    { label: 'Remove', icon: Trash2, onSelect: () => { void removeVideo(v); }, danger: true },
                  ]}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/** A muted sub-heading inside the library card (sentence case, never tracked caps). */
function GroupLabel({ children }: { children: ReactNode }) {
  return <div className="px-3 pt-2.5 pb-1 text-cap text-fg-muted">{children}</div>;
}

/** The sentence-case heading above each YouTube section, with an optional trailing control. */
export function SectionLabel({ id, children, end }: { id?: string; children: ReactNode; end?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h2 id={id} className="text-body font-semibold text-fg">{children}</h2>
      {end}
    </div>
  );
}
