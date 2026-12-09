import type { YtAction, YtJob, YtJobResult } from './api/youtube';

export const ACTION_ORDER: YtAction[] = ['transcript', 'summarize', 'watch', 'kb'];

export const ACTION_META: Record<YtAction, { label: string; hint: string }> = {
  transcript: { label: 'Transcript', hint: 'Fetch the plain-text transcript' },
  summarize: { label: 'Summarize', hint: 'AI summary via the chat backend/model' },
  watch: { label: 'Watch', hint: 'Watch-along page: synced transcript + AI summary' },
  kb: { label: 'Save to KB', hint: 'Store in MEMORY/knowledge' },
  download: { label: 'Download', hint: 'Save the video file to Downloads' },
};

export type JobTone = 'idle' | 'running' | 'done' | 'error';

export interface JobDescription {
  label: string;
  tone: JobTone;
  detail?: string;
  servedUrl?: string;
}

// Map a job (or its absence) to a small display model. Pure so it can be
// unit-tested and reused by any card in the page.
export function describeJob(job: Pick<YtJob, 'status' | 'result' | 'error'> | undefined): JobDescription {
  if (!job) return { label: 'Ready', tone: 'idle' };
  if (job.status === 'running') return { label: 'Running...', tone: 'running' };
  if (job.status === 'failed') return { label: 'Failed', tone: 'error', detail: job.error ?? undefined };
  const servedUrl = job.result?.servedUrl ?? undefined;
  return {
    label: servedUrl ? 'Ready to watch' : 'Done',
    tone: 'done',
    detail: job.result?.resultPath ?? undefined,
    servedUrl,
  };
}

export interface DownloadJobView {
  tone: JobTone;
  label: string;
  downloadUrl?: string;
  detail?: string;
}

// Display model for a `download` job (its result carries downloadUrl rather
// than servedUrl), kept pure for testing and reuse by the card. Every
// resolution downloads to disk, so a finished job is simply 'Downloaded'.
export function downloadJobView(job: Pick<YtJob, 'status' | 'result' | 'error'> | undefined): DownloadJobView {
  if (!job) return { tone: 'idle', label: 'Download' };
  if (job.status === 'running') return { tone: 'running', label: 'Downloading...' };
  if (job.status === 'failed') return { tone: 'error', label: 'Failed', detail: job.error ?? undefined };
  return {
    tone: 'done',
    label: 'Downloaded',
    downloadUrl: job.result?.downloadUrl ?? undefined,
  };
}

export interface RemovalNotice {
  message: string;
  reason: string;
}

// Removing a video really edits the user's YouTube playlist, so it is offered
// only for playlists the account owns. When we cannot even LIST the owned ids
// (typically an OAuth token with no YouTube scopes) the missing Remove control
// needs an explanation rather than silence. Pure, so the playlist view can just
// render the result.
export function removalNotice(
  owned: { ids?: string[]; error?: string | null } | undefined,
  playlistId: string,
): RemovalNotice | null {
  if (!owned) return null;
  if (owned.ids?.includes(playlistId)) return null;
  if (!owned.error) return null;
  return { message: 'Removal unavailable - cannot read your owned playlists', reason: owned.error };
}

export interface JobSummaryEntry {
  key: string;
  videoId: string;
  action: YtAction;
  status: string;
  createdAt?: number;
  result: YtJobResult | null;
  error: string | null;
  title?: string | null;
}

interface JobLike {
  status: string;
  createdAt?: number;
  result?: YtJobResult | null;
  error?: string | null;
  action?: YtAction;
  title?: string | null;
}

// Flatten a `${videoId}:${action}` job map into a counted, newest-first list for
// the Jobs tray. The optimistic running stub lacks action/title, so those are
// recovered from the key (and title falls back to the videoId).
export function summarizeJobs(jobs: Record<string, JobLike | undefined>): {
  running: number; done: number; failed: number; entries: JobSummaryEntry[];
} {
  const entries: JobSummaryEntry[] = Object.entries(jobs)
    .filter((e): e is [string, JobLike] => !!e[1])
    .map(([key, j]) => {
      const i = key.lastIndexOf(':');
      return {
        key,
        videoId: key.slice(0, i),
        action: (j.action ?? key.slice(i + 1)) as YtAction,
        status: j.status,
        createdAt: j.createdAt,
        result: j.result ?? null,
        error: j.error ?? null,
        title: j.title ?? null,
      };
    })
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return {
    running: entries.filter((e) => e.status === 'running').length,
    done: entries.filter((e) => e.status === 'done').length,
    failed: entries.filter((e) => e.status === 'failed').length,
    entries,
  };
}
