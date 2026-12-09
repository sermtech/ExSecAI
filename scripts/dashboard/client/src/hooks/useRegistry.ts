import { useCallback } from 'react';
import { useQuery, useMutation, useQueryClient, useInfiniteQuery, type QueryClient } from '@tanstack/react-query';
import { useConfirm } from '../contexts/confirm-context-value';
import { useToast } from './useToast';
import {
  ApiError,
  searchRegistry,
  browseRegistry,
  fetchRegistrySkill,
  fetchSkillVersions,
  previewSkillContent,
  installRegistrySkill,
  uninstallRegistrySkill,
  updateRegistrySkill,
  fetchInstalledRegistrySkills,
  checkSkillUpdates,
} from '../lib/api';
import type { RegistrySkillMatch } from '../lib/types';

const COMMON_KEYS = ['skills', 'registry-installed'] as const;

function invalidateRegistryCache(qc: QueryClient, extraKeys: string[] = []) {
  for (const key of COMMON_KEYS) {
    qc.invalidateQueries({ queryKey: [key] });
  }
  for (const key of extraKeys) {
    qc.invalidateQueries({ queryKey: [key] });
  }
}

export function useRegistrySearch(query: string, registry: 'clawhub' | 'clawhub-core' = 'clawhub') {
  return useQuery({
    queryKey: ['registry-search', query, registry],
    queryFn: () => searchRegistry(query, 20, registry),
    enabled: query.length >= 2,
    staleTime: 5 * 60 * 1000,
  });
}

export function useRegistryBrowse(sort: string, registry: string) {
  return useInfiniteQuery({
    queryKey: ['registry-browse', sort, registry],
    queryFn: ({ pageParam }) =>
      browseRegistry({ limit: 24, cursor: pageParam ?? undefined, sort, registry }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 5 * 60 * 1000,
  });
}

/** `ref` is `registryRef(skill)`: `@owner/slug`, or the slug when there is no owner. */
export function useRegistrySkillDetail(ref: string | null, registry = 'clawhub') {
  return useQuery({
    queryKey: ['registry-skill', ref, registry],
    queryFn: () => (ref ? fetchRegistrySkill(ref, registry) : null),
    enabled: !!ref,
    staleTime: 60 * 60 * 1000,
  });
}

export function useSkillVersions(ref: string | null) {
  return useQuery({
    queryKey: ['registry-versions', ref],
    queryFn: () => (ref ? fetchSkillVersions(ref) : null),
    enabled: !!ref,
    staleTime: 60 * 60 * 1000,
  });
}

export function useSkillPreview(ref: string | null, registry = 'clawhub') {
  return useQuery({
    queryKey: ['registry-preview', ref, registry],
    queryFn: () => (ref ? previewSkillContent(ref, registry) : null),
    enabled: !!ref,
    staleTime: 60 * 60 * 1000,
  });
}

export function useInstalledRegistrySkills() {
  return useQuery({
    queryKey: ['registry-installed'],
    queryFn: fetchInstalledRegistrySkills,
  });
}

export function useSkillUpdates() {
  return useQuery({
    queryKey: ['registry-updates'],
    queryFn: checkSkillUpdates,
    staleTime: 10 * 60 * 1000,
  });
}

export function useInstallSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ref, version, registry }: { ref: string; version?: string; registry?: string }) =>
      installRegistrySkill(ref, version, registry),
    onSuccess: () => invalidateRegistryCache(qc, ['registry-search', 'registry-browse']),
  });
}

export function useUninstallSkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slug: string) => uninstallRegistrySkill(slug),
    onSuccess: () => invalidateRegistryCache(qc, ['registry-search', 'registry-browse']),
  });
}

export function useUpdateRegistrySkill() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, version }: { slug: string; version?: string }) =>
      updateRegistrySkill(slug, version),
    onSuccess: () => invalidateRegistryCache(qc, ['registry-updates']),
  });
}

/**
 * The candidates of a 409 AMBIGUOUS_SKILL_SLUG answer (LIBA-02): ClawHub
 * refuses a bare slug that several owners publish and names each one's
 * `@owner/slug` ref, so the owner can pick. Empty for any other failure.
 */
export function registryMatches(err: unknown): RegistrySkillMatch[] {
  if (!(err instanceof ApiError) || err.status !== 409 || !Array.isArray(err.body?.matches)) return [];
  return (err.body.matches as RegistrySkillMatch[]).filter(m => typeof m?.ref === 'string' && m.ref.length > 0);
}

/**
 * A registry failure as a sentence (LIBA-15). The raw `ApiError` message is
 * `500: {"error":"..."}` -- a status and a JSON body, which tells the owner
 * nothing he can act on. An ambiguous slug (409) names the skills that share
 * it; any other failure keeps the server's own reason, without the JSON
 * around it. `action` is what failed, e.g. `install "Sonos"`.
 */
export function registryErrorText(err: unknown, action = 'load this skill from the registry'): string {
  if (err instanceof ApiError) {
    const reason = typeof err.body?.error === 'string' ? err.body.error.trim().replace(/\.$/, '') : null;
    const code = typeof err.body?.code === 'string' ? err.body.code : '';
    if (err.status === 409 || /AMBIGUOUS/i.test(code) || (reason && /ambiguous/i.test(reason))) {
      const refs = registryMatches(err).map(m => m.ref);
      return refs.length > 0
        ? `Several skills share this name: ${refs.join(', ')}. Pick the one you mean.`
        : 'Several skills share this name, so the registry cannot tell which one is meant. Search for it by its owner instead.';
    }
    return reason
      ? `Could not ${action}: ${reason}.`
      : `Could not ${action} (HTTP ${err.status}).`;
  }
  return `Could not ${action}: ${err instanceof Error ? err.message : String(err)}.`;
}

/**
 * THE one install path (the row's Install and the preview's Install). It asks
 * first: an install copies the skill into the machine-wide skills folder,
 * where every Pi and Claude session loads it, and the preview used to open
 * with focus on Install, so one Enter did it unasked (LIBA-04).
 */
export function useConfirmedInstall() {
  const installMutation = useInstallSkill();
  const confirm = useConfirm();
  const { showToast } = useToast();
  const { mutateAsync } = installMutation;
  /** `ref` is `registryRef(skill)`, so the owner's skill is the one installed (LIBA-02). */
  const install = useCallback(async (ref: string, registry: string, name = ref) => {
    if (!await confirm({
      title: `Install "${name}"?`,
      message: 'It is copied into the machine-wide skills folder (.pi/skills) and loads in every Pi and Claude session.',
      confirmLabel: 'Install',
      destructive: false,
    })) return;
    try {
      await mutateAsync({ ref, registry });
      showToast('success', `Installed "${name}"`);
    } catch (err: unknown) {
      showToast('error', registryErrorText(err, `install "${name}"`));
    }
  }, [confirm, mutateAsync, showToast]);
  return {
    install,
    isPending: installMutation.isPending,
    pendingRef: installMutation.isPending ? installMutation.variables?.ref : undefined,
  };
}
