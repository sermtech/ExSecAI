import { useState, useCallback } from 'react';
import { Link2, SquarePlay } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Field';
import { Icon } from '../components/ui/Icon';
import {
  resolveYouTube,
  type YtVideo,
  type SavedPlaylist,
  type SavedVideo,
} from '../lib/api/youtube';
import { useDownloads } from '../hooks/useDownloads';
import { YtJobsProvider, useYtJobsShared } from '../hooks/useYtJobsContext';
import VideoCard from '../components/youtube/VideoCard';
import LibraryPanel from '../components/youtube/LibraryPanel';
import PlaylistView from '../components/youtube/PlaylistView';
import DownloadsPanel from '../components/youtube/DownloadsPanel';
import JobsTray from '../components/youtube/JobsTray';

function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/\{.*"error"\s*:\s*"([^"]+)"/);
  return m ? m[1] : msg;
}

function savedVideoToCard(v: SavedVideo): YtVideo {
  return { videoId: v.videoId, title: v.label || v.title, url: v.url, thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg` };
}

type Downloads = ReturnType<typeof useDownloads>;

function YouTubeContent({ downloads }: { downloads: Downloads }) {
  const { byVideoId, remove: removeDownload } = downloads;
  const { jobs, runAction } = useYtJobsShared();
  const [input, setInput] = useState('');
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [videos, setVideos] = useState<YtVideo[]>([]);
  const [openPlaylist, setOpenPlaylist] = useState<SavedPlaylist | null>(null);

  const submit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    const value = input.trim();
    if (!value) return;
    setResolving(true);
    setError(null);
    setOpenPlaylist(null);
    try {
      const res = await resolveYouTube(value);
      setVideos(res.videos);
      if (res.videos.length === 0) setError('No videos found for that link.');
    } catch (err) {
      setVideos([]);
      setError(friendlyError(err));
    } finally {
      setResolving(false);
    }
  }, [input]);

  // Opening (or leaving) a playlist starts at its top: on a phone the view
  // opened at the library's scroll offset, back arrow and search off-screen (LIBB-27).
  const showPlaylist = useCallback((p: SavedPlaylist | null) => {
    setOpenPlaylist(p);
    window.scrollTo({ top: 0 });
  }, []);

  const openVideo = useCallback((v: SavedVideo) => {
    setOpenPlaylist(null);
    setVideos((prev) => (prev.some((x) => x.videoId === v.videoId) ? prev : [savedVideoToCard(v), ...prev]));
  }, []);

  return (
    <div className="max-w-5xl mx-auto flex flex-col gap-6">
      <h1 className="text-heading font-semibold text-fg">YouTube</h1>

      {openPlaylist ? (
        <PlaylistView
          playlist={openPlaylist}
          onBack={() => showPlaylist(null)}
          downloadsByVideoId={byVideoId}
        />
      ) : (
        <div className="flex flex-col gap-4 min-w-0">
          <form onSubmit={submit} className="flex gap-2">
            {/* The glyph overlays the input from a wrapper, never by positioning
                the primitive itself (ui/AGENTS.md className caveat). */}
            <div className="relative flex-1 min-w-0">
              <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-fg-muted">
                <Icon icon={Link2} size="sm" />
              </span>
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Paste a video or playlist URL"
                aria-label="Video or playlist URL"
                className="pl-8"
              />
            </div>
            <Button type="submit" variant="secondary" loading={resolving} className="shrink-0">
              Load
            </Button>
          </form>

          {error && (
            <div role="alert" className="px-3 py-2 rounded-lg bg-err/10 border border-err/30 text-body text-err">{error}</div>
          )}

          {videos.length === 0 && !error ? (
            <div className="dot-grid rounded-xl border border-line flex flex-col items-center text-center gap-2 px-6 py-10">
              <span className="w-11 h-11 rounded-lg border border-line bg-surface grid place-items-center text-fg-2 mb-2">
                <Icon icon={SquarePlay} size="sm" />
              </span>
              <p className="text-body font-semibold text-fg">Paste a link above, or open a saved playlist</p>
              <p className="text-body text-fg-2 max-w-xl">
                Each video can be watched along, transcribed, summarized, saved to your knowledge base or downloaded.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
              {videos.map((v) => (
                <VideoCard key={v.videoId} video={v} jobs={jobs} onAction={runAction} downloaded={byVideoId[v.videoId]} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* min-w-0 is load-bearing: the Downloads panel's long titles otherwise
          floor this block at their min-content (521px measured), and the shell's
          overflow-x-clip made the end of every title unreachable on a phone. */}
      <div className="min-w-0 flex flex-col gap-6">
        <LibraryPanel
          activePlaylistId={openPlaylist?.id ?? null}
          onOpenPlaylist={showPlaylist}
          onOpenVideo={openVideo}
        />
        <DownloadsPanel downloads={downloads.downloads} onDelete={removeDownload} />
      </div>
    </div>
  );
}

export default function YouTubePage() {
  const downloads = useDownloads();
  return (
    <YtJobsProvider onSettled={(job) => { if (job.action === 'download') downloads.reload(); }}>
      <YouTubeContent downloads={downloads} />
      <JobsTray />
    </YtJobsProvider>
  );
}
