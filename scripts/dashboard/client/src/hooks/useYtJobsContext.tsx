import { createContext, useContext, type ReactNode } from 'react';
import { useYtJobs } from './useYtJobs';
import type { YtJob } from '../lib/api/youtube';

type YtJobsValue = ReturnType<typeof useYtJobs>;

const Ctx = createContext<YtJobsValue | null>(null);

// One shared job runner for the whole YouTube page, so the paste grid, the
// playlist view, and the Jobs tray all read/drive the SAME jobs map. onSettled
// (from the page) refreshes the downloads list when a download finishes.
export function YtJobsProvider({ onSettled, children }: { onSettled?: (job: YtJob) => void; children: ReactNode }) {
  const value = useYtJobs({ onSettled });
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- provider + hook colocated by design
export function useYtJobsShared(): YtJobsValue {
  const c = useContext(Ctx);
  if (!c) throw new Error('useYtJobsShared must be used within a YtJobsProvider');
  return c;
}
