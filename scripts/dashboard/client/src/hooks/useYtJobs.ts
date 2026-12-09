import { useState, useCallback } from 'react';
import { startYouTubeAction, startDownload, getYouTubeJob, type YtVideo, type YtAction, type YtJob } from '../lib/api/youtube';

export type JobEntry = YtJob | { status: 'running'; result: null; error: null; createdAt: number };
export type JobMap = Record<string, JobEntry>;

export interface RunOpts { resolution?: string; format?: 'video' | 'mp3' }

export const jobKey = (videoId: string, action: YtAction) => `${videoId}:${action}`;

function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/\{.*"error"\s*:\s*"([^"]+)"/);
  return m ? m[1] : msg;
}

// Shared runner for per-video YouTube actions (including `download`) + a
// concurrency-capped batch runner for multi-select. Each action spawns a Python
// yti process server-side, so the batch pool is deliberately small. onSettled
// fires when any job reaches a terminal state (used to refresh the downloads list).
export function useYtJobs(opts: { onSettled?: (job: YtJob) => void } = {}) {
  const { onSettled } = opts;
  const [jobs, setJobs] = useState<JobMap>({});

  const runAction = useCallback(async (video: YtVideo, action: YtAction, runOpts?: RunOpts) => {
    const key = jobKey(video.videoId, action);
    setJobs((j) => ({ ...j, [key]: { status: 'running', result: null, error: null, createdAt: Date.now() } }));
    try {
      const { jobId } = action === 'download'
        ? await startDownload(video.url, runOpts?.resolution || '480', video.title, runOpts?.format)
        : await startYouTubeAction(action, video.url, video.title);
      for (;;) {
        const job = await getYouTubeJob(jobId);
        if (job.status !== 'running') {
          setJobs((j) => ({ ...j, [key]: job }));
          onSettled?.(job);
          return;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
    } catch (err) {
      setJobs((j) => ({ ...j, [key]: { status: 'failed', result: null, error: friendlyError(err) } as YtJob }));
    }
  }, [onSettled]);

  const runMany = useCallback(async (videos: YtVideo[], action: YtAction, runOpts?: RunOpts, concurrency = 3) => {
    const queue = [...videos];
    const worker = async () => {
      for (;;) {
        const next = queue.shift();
        if (!next) return;
        await runAction(next, action, runOpts);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, videos.length) }, worker));
  }, [runAction]);

  return { jobs, runAction, runMany };
}
