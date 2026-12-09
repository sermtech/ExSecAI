import { useState } from 'react';
import {
  ExternalLink, Loader2, FileText, Sparkles, Play, BookmarkPlus, Check, X,
  Download, ChevronDown, HardDriveDownload, Trash2, MoreHorizontal, Music,
} from 'lucide-react';
import type { YtVideo, YtAction, YtDownload } from '../../lib/api/youtube';
import { RESOLUTIONS } from '../../lib/api/youtube';
import { ACTION_META, describeJob, downloadJobView } from '../../lib/youtube-ui';
import { jobKey, type JobMap, type RunOpts } from '../../hooks/useYtJobs';
import { DropdownMenu } from '../DropdownMenu';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import Elapsed from './Elapsed';
import { MENU_ROW } from '../ui/OverflowMenu';

const RES_KEY = 'yt-download-res';
const OVERFLOW: { action: YtAction; icon: typeof FileText }[] = [
  { action: 'transcript', icon: FileText },
  { action: 'summarize', icon: Sparkles },
  { action: 'kb', icon: BookmarkPlus },
];

// The square before: layer is the WebKit rounded hit-test fix (ui/AGENTS.md):
// without it a 44px bordered rounded button loses its corner pixels.
const BTN =
  "relative before:absolute before:content-[''] before:-inset-px flex items-center justify-center gap-1.5 " +
  'min-h-[40px] coarse:min-h-11 px-2.5 rounded-md text-cap font-medium ' +
  'focus-visible:outline-2 focus-visible:outline-accent transition-press active:scale-[0.97]';
const GHOST = `${BTN} border border-line text-fg hover:bg-surface-2 disabled:opacity-60`;
/** The compact row's buttons: 32px with a mouse, still 44px on a finger. */
const GHOST_SM = GHOST.replace('min-h-[40px]', 'min-h-8');

interface Props {
  video: YtVideo;
  jobs: JobMap;
  onAction: (video: YtVideo, action: YtAction, opts?: RunOpts) => void;
  downloaded?: YtDownload;
  onRemove?: (video: YtVideo) => void;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (video: YtVideo) => void;
  /** 'row': a compact list row (small thumbnail, one action row) for long
   *  playlists, where the card showed three videos above the fold (LIBB-12). */
  layout?: 'card' | 'row';
}

// Small trailing state glyph for a menu item / control.
function StateGlyph({ tone }: { tone: string }) {
  if (tone === 'running') return <Icon icon={Loader2} size="sm" className="animate-spin text-accent" />;
  if (tone === 'done') return <Icon icon={Check} size="sm" className="text-ok" />;
  if (tone === 'error') return <Icon icon={X} size="sm" className="text-err" />;
  return null;
}

export default function VideoCard({ video, jobs, onAction, downloaded, onRemove, selectable, selected, onToggleSelect, layout = 'card' }: Props) {
  const row = layout === 'row';
  const btn = row ? GHOST_SM : GHOST;
  const [resolution, setResolution] = useState(() => localStorage.getItem(RES_KEY) || '480');
  const setRes = (r: string) => { setResolution(r); localStorage.setItem(RES_KEY, r); };

  const at = (a: YtAction) => jobs[jobKey(video.videoId, a)];
  const watch = describeJob(at('watch'));
  const dl = downloadJobView(at('download'));
  const overflowBusy = OVERFLOW.some(({ action }) => at(action)?.status === 'running');
  const title = video.title || video.videoId;

  /* Download split-button: Download (persisted resolution) + resolution menu */
  const downloadSplit = (
    <div className="flex">
      <button
        onClick={() => onAction(video, 'download', { resolution })}
        disabled={dl.tone === 'running'}
        className={`${btn} ${row ? '' : 'flex-1'} rounded-r-none border-r-0`}
        title={`Download ${resolution}p`}
      >
        {dl.tone === 'running'
          ? <><Icon icon={Loader2} size="sm" className="animate-spin" /> Downloading <Elapsed since={at('download')?.createdAt} /></>
          : <><Icon icon={Download} size="sm" /> Download {resolution}p</>}
      </button>
      <DropdownMenu
        panelClassName="w-32"
        title="Resolution"
        trigger={
          <button className={`${btn} rounded-l-none px-2 coarse:min-w-11`} title="Choose resolution" aria-label="Choose resolution">
            <Icon icon={ChevronDown} size="sm" />
          </button>
        }
      >
        {(close) => (
          <div className="text-fg">
            {RESOLUTIONS.map((r) => (
              <button
                key={r}
                onClick={() => { setRes(r); close(); }}
                className={`${MENU_ROW} ${r === resolution ? 'font-semibold' : ''}`}
              >
                {r === resolution ? <Icon icon={Check} size="sm" /> : <span className="w-4 shrink-0" />} {r}p
              </button>
            ))}
            <div className="my-1 border-t border-line" />
            <button
              onClick={() => { onAction(video, 'download', { format: 'mp3' }); close(); }}
              disabled={dl.tone === 'running'}
              className={MENU_ROW}
              title="Extract audio as mp3"
            >
              <Icon icon={Music} size="sm" /> Audio (MP3)
            </button>
          </div>
        )}
      </DropdownMenu>
    </div>
  );

  return (
    <div className={row
      ? `flex items-start gap-3 px-2 py-2 ${selected ? 'bg-surface-2' : ''}`
      : `rounded-lg border bg-surface overflow-hidden flex flex-col ${selected ? 'border-line-strong' : 'border-line'}`}
    >
      <a
        href={`https://www.youtube.com/watch?v=${video.videoId}`}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${title} on YouTube`}
        className={row ? 'relative block group shrink-0 w-24 sm:w-36 rounded-md overflow-hidden' : 'relative block group'}
      >
        <img src={video.thumbnail} alt="" className="w-full aspect-video object-cover bg-black/20" loading="lazy" />
        <span className="absolute inset-0 grid place-items-center opacity-0 group-hover:opacity-100 transition-opacity motion-reduce:transition-none bg-black/20">
          <span className="w-11 h-11 rounded-full grid place-items-center bg-black/60 border border-white/40"><Play className="w-5 h-5 text-white" fill="currentColor" /></span>
        </span>
      </a>

      <div className={row ? 'flex-1 min-w-0 flex flex-col gap-1.5' : 'p-3 flex flex-col gap-3 flex-1'}>
        {/* Title row. The checkbox used to float on the thumbnail link, so two
            targets owned the same pixels; here it owns its own box (24px ink,
            44px on a finger). The button is square on purpose: WebKit hit-tests
            the rounded shape, so a rounded 44px box loses its corners. */}
        <div className="flex items-start gap-2">
          {selectable && (
            <button
              type="button"
              onClick={() => onToggleSelect?.(video)}
              role="checkbox"
              aria-checked={!!selected}
              aria-label={selected ? 'Deselect video' : 'Select video'}
              className="shrink-0 inline-flex items-center justify-center w-6 h-6 coarse:min-w-11 coarse:min-h-11 coarse:-my-2.5 coarse:-ml-2.5 active:opacity-70 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className={`w-6 h-6 rounded-md border flex items-center justify-center ${selected ? 'bg-fg border-fg text-bg' : 'border-line-strong text-transparent'}`}>
                <Icon icon={Check} size="sm" />
              </span>
            </button>
          )}
          <div className="font-medium text-body text-fg line-clamp-2 flex-1 min-w-0" title={title}>{title}</div>
          {onRemove && (
            <IconButton icon={Trash2} label="Remove from playlist" size="sm" onClick={() => onRemove(video)} className="shrink-0" />
          )}
        </div>

        {downloaded && (
          <a
            href={`/dl/${encodeURIComponent(downloaded.name)}`}
            className="self-start inline-flex items-center min-h-6 coarse:min-h-11"
            title="Downloaded - click to save the file"
          >
            <span className="inline-flex items-center gap-1 text-cap text-ok">
              <Icon icon={HardDriveDownload} size="xs" /> Downloaded
            </span>
          </a>
        )}

        <div className={row ? 'flex flex-col gap-1' : 'mt-auto flex flex-col gap-2'}>
          {/* Primary action (Watch) + overflow menu; a row also carries the
              download split here, so the whole row is one line of actions. */}
          <div className={row ? 'flex flex-wrap items-center gap-1.5' : 'flex gap-2'}>
            {watch.tone === 'done' && watch.servedUrl ? (
              <a href={watch.servedUrl} target="_blank" rel="noreferrer" className={`${btn} ${row ? '' : 'flex-1'}`}>
                <Icon icon={ExternalLink} size="sm" /> Open watch page
              </a>
            ) : (
              <button
                onClick={() => onAction(video, 'watch')}
                disabled={watch.tone === 'running'}
                title={ACTION_META.watch.hint}
                className={`${btn} ${row ? '' : 'flex-1'}`}
              >
                {watch.tone === 'running'
                  ? <><Icon icon={Loader2} size="sm" className="animate-spin" /> Watching <Elapsed since={at('watch')?.createdAt} /></>
                  : <><Icon icon={Play} size="sm" /> Watch</>}
              </button>
            )}

            <DropdownMenu
              panelClassName="w-52"
              title={`Actions for ${title}`}
              trigger={
                <button className={`${btn} px-2 coarse:min-w-11`} title="More actions" aria-label={`More actions for ${title}`}>
                  <Icon icon={MoreHorizontal} />
                  {overflowBusy && <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-fg-2" aria-hidden="true" />}
                </button>
              }
            >
              {(close) => (
                <div className="text-fg">
                  {OVERFLOW.map(({ action, icon }) => {
                    const d = describeJob(at(action));
                    return (
                      <button
                        key={action}
                        onClick={() => { onAction(video, action); close(); }}
                        disabled={d.tone === 'running'}
                        className={MENU_ROW}
                        title={ACTION_META[action].hint}
                      >
                        <Icon icon={icon} size="sm" />
                        <span className="flex-1">{ACTION_META[action].label}</span>
                        <StateGlyph tone={at(action) ? d.tone : 'idle'} />
                      </button>
                    );
                  })}
                </div>
              )}
            </DropdownMenu>
            {row && downloadSplit}
          </div>

          {!row && downloadSplit}

          {/* Download result (the only meaningful openable non-watch result).
              downloadUrl is relative, so it resolves against the current origin. */}
          {dl.downloadUrl && (
            <a href={dl.downloadUrl} target="_blank" rel="noreferrer" className="self-start text-cap inline-flex items-center gap-1 underline text-fg-2 hover:text-fg min-h-6 coarse:min-h-11">
              {dl.label} <Icon icon={ExternalLink} size="xs" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
