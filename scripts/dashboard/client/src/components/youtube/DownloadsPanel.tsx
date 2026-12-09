import { Trash2, ExternalLink } from 'lucide-react';
import type { YtDownload } from '../../lib/api/youtube';
import { Icon } from '../ui/Icon';
import { OverflowMenu } from '../ui/OverflowMenu';
import { SectionLabel } from './LibraryPanel';

function fmtSize(b: number): string {
  if (b < 1024) return `${b} B`;
  const u = ['KB', 'MB', 'GB'];
  let i = -1;
  let n = b;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

function prettyName(d: YtDownload): string {
  if (d.title) return d.title;
  return d.name.replace(/-[0-9a-f]{8}\.(mp4|mkv|webm|mp3|m4a)$/i, '').replace(/_/g, ' ').trim() || d.name;
}

// Trailing meta line: resolution for video, or the audio container for mp3/m4a.
function metaLabel(d: YtDownload): string {
  const audio = /\.(mp3|m4a)$/i.exec(d.name);
  if (audio) return audio[1].toUpperCase();
  return d.resolution ? `${d.resolution}p` : '';
}

interface Props {
  downloads: YtDownload[];
  onDelete: (name: string) => void;
}

export default function DownloadsPanel({ downloads, onDelete }: Props) {
  return (
    <section aria-labelledby="yt-downloads-heading">
      <SectionLabel
        id="yt-downloads-heading"
        end={
          <a
            href="/dl"
            target="_blank"
            rel="noreferrer"
            aria-label="All downloads"
            title="All downloads"
            className="text-cap text-fg-2 hover:text-fg inline-flex items-center justify-center gap-1 min-h-6 px-1 coarse:min-h-11 coarse:min-w-11"
          >
            all <Icon icon={ExternalLink} size="xs" />
          </a>
        }
      >
        Downloads
      </SectionLabel>
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        {downloads.length === 0 && <div className="px-3 py-3 text-body text-fg-2">No downloads yet.</div>}
        {downloads.map((d) => (
          // ListRow's shape, spelled out because the title is a LINK that
          // downloads the file and ListRow's main control is a button. Delete
          // lives in the overflow instead of appearing on hover.
          <div key={d.name} className="flex items-center gap-3 min-h-12 coarse:min-h-14 px-3 border-t border-line first:border-t-0 hover:bg-surface-2">
            <a href={`/dl/${encodeURIComponent(d.name)}`} className="flex-1 min-w-0 self-stretch flex flex-col justify-center" title="Download the file">
              <span className="block text-body text-fg truncate">{prettyName(d)}</span>
              <span className="block text-cap text-fg-muted font-mono tabular-nums">{fmtSize(d.size)}{metaLabel(d) ? ` - ${metaLabel(d)}` : ''}</span>
            </a>
            <OverflowMenu
              label={prettyName(d)}
              actions={[{ label: 'Delete file', icon: Trash2, onSelect: () => onDelete(d.name), danger: true }]}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
