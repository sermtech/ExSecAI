import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getDownloads, deleteDownload as apiDeleteDownload, type YtDownload } from '../lib/api/youtube';

const EMPTY: YtDownload[] = [];

// Fetches the shared DOWNLOADS/ listing (via react-query, so no fetch-in-effect)
// and exposes a videoId -> download map so cards can show a "Downloaded" badge.
// Covers downloads made here AND via the youtube-download skill, since both
// write to the same folder + sidecar.
export function useDownloads() {
  const { data, refetch } = useQuery({
    queryKey: ['youtube-downloads'],
    queryFn: getDownloads,
    staleTime: 5000,
  });
  const downloads = data ?? EMPTY;

  const byVideoId = useMemo(() => {
    const m: Record<string, YtDownload> = {};
    for (const d of downloads) if (d.videoId) m[d.videoId] = d;
    return m;
  }, [downloads]);

  const reload = useCallback(() => { refetch(); }, [refetch]);
  const remove = useCallback(async (name: string) => {
    await apiDeleteDownload(name);
    await refetch();
  }, [refetch]);

  return { downloads, byVideoId, reload, remove };
}
