import { useState } from 'react';
import { Loader2, Check, X, ChevronDown, ChevronUp, ExternalLink, Activity } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { useYtJobsShared } from '../../hooks/useYtJobsContext';
import { ACTION_META, summarizeJobs, type JobSummaryEntry } from '../../lib/youtube-ui';
import KbSaveCard from './KbSaveCard';
import type { YtAction } from '../../lib/api/youtube';
import Elapsed from './Elapsed';

// An openable result URL for a finished job, if any (watch page or download).
// servedUrl is an absolute watch-page URL from the watch server; downloadUrl is
// deliberately RELATIVE ('/dl/<name>'), so the same link works over localhost,
// the LAN IP, Tailscale, and HTTPS alike - the browser resolves it against the
// current origin, including for target="_blank". Do not absolutise it.
function resultUrl(e: JobSummaryEntry): string | null {
  return e.result?.servedUrl || e.result?.downloadUrl || null;
}

function Row({ e }: { e: JobSummaryEntry }) {
  const label = ACTION_META[e.action as YtAction]?.label ?? e.action;
  const name = e.title || e.videoId;
  const url = resultUrl(e);
  // A finished summarize/kb carries a filing proposal and has written NOTHING.
  // The save card is the confirm step; without it the note never lands.
  const proposal = e.status === 'done' ? e.result?.kbProposal : null;
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2 text-cap border-t border-line first:border-t-0">
    <div className="flex items-center gap-2">
      {e.status === 'running' && <Icon icon={Loader2} size="xs" className="animate-spin text-fg-2 shrink-0" label="Running" />}
      {e.status === 'done' && <Icon icon={Check} size="xs" className="text-ok shrink-0" label="Done" />}
      {e.status === 'failed' && <Icon icon={X} size="xs" className="text-err shrink-0" label="Failed" />}
      <span className="min-w-0 flex-1 truncate text-fg"><span className="font-medium">{label}</span> · {name}</span>
      {e.status === 'running' && <span className="text-fg-2 font-mono tabular-nums shrink-0"><Elapsed since={e.createdAt} /></span>}
      {e.status === 'done' && url && (
        <a href={url} target="_blank" rel="noreferrer" className="relative before:absolute before:content-[''] before:-inset-1 coarse:before:-inset-3.5 shrink-0 inline-flex items-center justify-center w-4 h-4 text-fg-2 hover:text-fg" title="Open result" aria-label={`Open result for ${name}`}><Icon icon={ExternalLink} size="sm" /></a>
      )}
      {e.status === 'failed' && <span className="text-err truncate max-w-[8rem] shrink-0" title={e.error ?? undefined}>{e.error}</span>}
    </div>
    {proposal && <KbSaveCard proposal={proposal} />}
    </div>
  );
}

export default function JobsTray() {
  const { jobs } = useYtJobsShared();
  const [collapsed, setCollapsed] = useState(false);
  const { running, entries } = summarizeJobs(jobs);
  if (entries.length === 0) return null;

  // Raised above the phone's bottom tab bar below lg; bottom-left on desktop.
  return (
    <div className="fixed bottom-4 max-lg:bottom-[calc(5rem+env(safe-area-inset-bottom))] left-4 z-header w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-line bg-surface shadow-lg">
      <button
        onClick={() => setCollapsed((c) => !c)}
        className="transition-press active:scale-[0.97] w-full flex items-center gap-2 px-3 min-h-9 coarse:min-h-11 text-body font-semibold text-fg"
        aria-expanded={!collapsed}
        aria-label={`Jobs, ${running} running, ${entries.length} listed`}
      >
        <Icon icon={Activity} size="sm" className="text-fg-2" />
        <span className="flex-1 text-left">Jobs</span>
        <span className="text-cap font-normal text-fg-2 font-mono tabular-nums">{running} running</span>
        <span className="text-cap font-normal text-fg-muted font-mono tabular-nums" title="Jobs listed">{entries.length}</span>
        <Icon icon={collapsed ? ChevronUp : ChevronDown} size="sm" className="text-fg-2" />
      </button>
      {!collapsed && (
        <div className="max-h-64 overflow-y-auto border-t border-line">
          {entries.slice(0, 20).map((e) => <Row key={e.key} e={e} />)}
        </div>
      )}
    </div>
  );
}
