import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetchSettings, updateSettings } from '../lib/api';

/**
 * Global Fast-mode setting (app-wide). Reads/writes fast_mode_enabled on the
 * shared ['settings'] query so the top-bar toggle and the Settings page stay in
 * sync. Toggling persists immediately (no separate save button).
 */
export function useFastMode() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['settings'], queryFn: fetchSettings });
  const enabled = !!data?.fast_mode_enabled;

  const mutation = useMutation({
    mutationFn: (next: boolean) => updateSettings({ fast_mode_enabled: next }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); },
  });

  return {
    enabled,
    isPending: mutation.isPending,
    toggle: () => mutation.mutate(!enabled),
    set: (next: boolean) => mutation.mutate(next),
  };
}
