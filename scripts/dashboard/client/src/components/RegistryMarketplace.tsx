import { useState, useEffect } from 'react';
import { Search, ArrowUpCircle, Trash2, Eye } from 'lucide-react';
import RegistrySkillCard from './RegistrySkillCard';
import SkillPreviewModal from './SkillPreviewModal';
import {
  useRegistrySearch,
  useRegistryBrowse,
  useInstalledRegistrySkills,
  useSkillUpdates,
  useConfirmedInstall,
  useUninstallSkill,
  useUpdateRegistrySkill,
} from '../hooks/useRegistry';
import { useToast } from '../hooks/useToast';
import { useConfirm } from '../contexts/confirm-context-value';
import type { InstalledRegistrySkill } from '../lib/types';
import { registryRef } from '../lib/api/registry';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { Input, Select } from './ui/Field';
import { OverflowMenu, type ListRowAction } from './ui/OverflowMenu';

// One segment of the Browse | Installed control (prototype `.seg`): 28px with a
// mouse, 44px on a finger, a square hit layer so WebKit's rounded hit-test never
// hands a corner to the housing. The selected segment is a raised neutral
// surface, never an accent fill.
const SEG =
  "relative before:absolute before:content-[''] before:-inset-px inline-flex items-center gap-1.5 h-7 coarse:min-h-11 px-3 " +
  'rounded-md text-cap font-medium whitespace-nowrap transition-colors active:opacity-70 ' +
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
const segState = (on: boolean) => on ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg';

/** A list panel: hairline-separated rows on a surface. */
const PANEL = 'rounded-xl border border-line bg-surface divide-y divide-line overflow-hidden';
const EMPTY = 'rounded-xl border border-line bg-surface p-8 text-center text-body text-fg-2';

type RegistryTab = 'browse' | 'installed';

export default function RegistryMarketplace() {
  const [tab, setTab] = useState<RegistryTab>('browse');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [registry, setRegistry] = useState<'clawhub' | 'clawhub-core'>('clawhub');
  const [sort, setSort] = useState('trending');
  // `ref` addresses the skill (LIBA-02); `slug` finds its installed entry.
  const [previewData, setPreviewData] = useState<{ ref: string; slug: string; registry: 'clawhub' | 'clawhub-core' } | null>(null);
  const { showToast } = useToast();
  const confirm = useConfirm();

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchQuery), 300);
    return () => clearTimeout(t);
  }, [searchQuery]);

  // Queries
  const isSearching = debouncedQuery.length >= 2;
  const searchResult = useRegistrySearch(debouncedQuery, registry);
  const browseResult = useRegistryBrowse(sort, registry);
  const { data: installedSkills = [] } = useInstalledRegistrySkills();
  const { data: updates = [] } = useSkillUpdates();

  // Mutations
  const { install, pendingRef } = useConfirmedInstall();
  const uninstallMutation = useUninstallSkill();
  const updateMutation = useUpdateRegistrySkill();

  // Helpers
  const installedMap = new Map<string, InstalledRegistrySkill>();
  for (const s of installedSkills) {
    installedMap.set(s.slug, s);
  }
  const updatesMap = new Map<string, string>();
  for (const u of updates) {
    updatesMap.set(u.slug, u.latest);
  }

  const handleUninstall = async (slug: string) => {
    if (!await confirm({
      title: `Uninstall "${slug}"?`,
      message: 'This will remove it from .pi/skills/.',
      confirmLabel: 'Uninstall',
    })) return;
    try {
      await uninstallMutation.mutateAsync(slug);
      showToast('success', `Uninstalled "${slug}"`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Uninstall failed');
    }
  };

  const handleUpdate = async (slug: string) => {
    try {
      await updateMutation.mutateAsync({ slug });
      showToast('success', `Updated "${slug}"`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Update failed');
    }
  };

  // Data for the list
  const browseSkills = isSearching
    ? (searchResult.data?.skills || [])
    : (browseResult.data?.pages?.flatMap(p => p.skills) || []);

  const isLoading = isSearching ? searchResult.isLoading : browseResult.isLoading;
  // A failed read must say so: an empty list reads as "the registry is empty".
  const loadError = isSearching ? searchResult.error : browseResult.error;

  return (
    <div className="space-y-4">
      {/* Browse | Installed, and the registry + sort pickers. Wraps on a phone. */}
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Marketplace" className="inline-flex p-0.5 gap-0.5 rounded-lg bg-surface-2 border border-line">
          <button type="button" role="tab" aria-selected={tab === 'browse'} onClick={() => setTab('browse')} className={`${SEG} ${segState(tab === 'browse')}`}>
            Browse registry
          </button>
          <button type="button" role="tab" aria-selected={tab === 'installed'} onClick={() => setTab('installed')} className={`${SEG} ${segState(tab === 'installed')}`}>
            Installed
            <span className="font-mono tabular-nums text-fg-muted">{installedSkills.length}</span>
            {updates.length > 0 && (
              <span className="text-warn">
                {updates.length} update{updates.length !== 1 ? 's' : ''}
              </span>
            )}
          </button>
        </div>
        {tab === 'browse' && (
          <div className="flex items-center gap-2 w-full sm:w-auto sm:ml-auto">
            <div className="flex-1 min-w-0 sm:flex-none sm:w-36">
              <Select
                aria-label="Registry"
                value={registry}
                onChange={(e) => {
                  setRegistry(e.target.value as 'clawhub' | 'clawhub-core');
                  setSearchQuery('');
                }}
              >
                <option value="clawhub">ClawHub</option>
                <option value="clawhub-core">ClawHub-core</option>
              </Select>
            </div>
            {!isSearching && (
              <div className="flex-1 min-w-0 sm:flex-none sm:w-44">
                <Select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)}>
                  <option value="trending">Trending</option>
                  <option value="updated">Recently updated</option>
                  <option value="downloads">Most downloads</option>
                  <option value="stars">Most stars</option>
                </Select>
              </div>
            )}
          </div>
        )}
      </div>

      {tab === 'browse' && (
        <>
          <div className="relative">
            {/* Overlay wrapper, not the Input: a primitive's own position is not
                safe to override (ui/AGENTS.md). */}
            <span className="absolute left-3 inset-y-0 z-sticky flex items-center pointer-events-none text-fg-muted">
              <Icon icon={Search} size="sm" />
            </span>
            <Input
              type="text"
              aria-label="Search skills"
              placeholder={registry === 'clawhub' ? 'Search the registry (2+ letters)' : 'Search ClawHub-core skills (2+ letters)'}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>

          {isLoading ? (
            <div className={EMPTY}>Searching...</div>
          ) : loadError ? (
            <div role="alert" className={`${EMPTY} text-err`}>
              Could not read the registry: {loadError instanceof Error ? loadError.message : String(loadError)}
            </div>
          ) : browseSkills.length > 0 ? (
            <>
              <div className={PANEL}>
                {browseSkills.map((skill) => (
                  <RegistrySkillCard
                    key={`${skill.registry}-${registryRef(skill)}`}
                    skill={skill}
                    installedVersion={installedMap.get(skill.slug)?.version}
                    hasUpdate={updatesMap.has(skill.slug)}
                    onPreview={(ref) => setPreviewData({ ref, slug: skill.slug, registry: installedMap.get(skill.slug)?.registry || skill.registry })}
                    onInstall={(ref) => install(ref, registry, skill.name)}
                    onUpdate={handleUpdate}
                    installing={pendingRef === registryRef(skill)}
                  />
                ))}
              </div>

              {!isSearching && browseResult.hasNextPage && (
                <div className="text-center">
                  <Button
                    variant="ghost"
                    onClick={() => browseResult.fetchNextPage()}
                    loading={browseResult.isFetchingNextPage}
                  >
                    {browseResult.isFetchingNextPage ? 'Loading...' : 'Load more'}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <div className={EMPTY}>
              {isSearching
                ? `No skills found for "${debouncedQuery}"`
                : 'No skills available. Try a different sort or registry.'}
            </div>
          )}
        </>
      )}

      {tab === 'installed' && (
        <>
          {installedSkills.length > 0 ? (
            <div className={PANEL}>
              {installedSkills.map((skill) => {
                const update = updates.find(u => u.slug === skill.slug);
                const label = skill.name || skill.slug;
                const view = () => setPreviewData({ ref: registryRef(skill), slug: skill.slug, registry: skill.registry || registry });
                // Row-with-overflow (design P3): ONE visible primary -- Update when
                // one is waiting, otherwise View -- and the rest behind "...".
                const actions: ListRowAction[] = [];
                if (update) actions.push({ label: 'View', icon: Eye, onSelect: view });
                actions.push({ label: 'Uninstall', icon: Trash2, danger: true, disabled: uninstallMutation.isPending, onSelect: () => handleUninstall(skill.slug) });
                return (
                  <div key={skill.slug} className="flex items-center gap-2 min-h-11 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2 min-w-0">
                        <span className="text-body font-medium text-fg truncate" title={label}>{label}</span>
                        <span className="font-mono tabular-nums text-cap text-fg-muted shrink-0">v{skill.version}</span>
                        <span className="text-cap text-fg-muted shrink-0">
                          {skill.registry === 'clawhub-core' ? 'Core' : 'ClawHub'}
                        </span>
                      </div>
                      <div className="text-cap text-fg-muted">
                        by {skill.author || 'unknown'} -- installed <span className="font-mono tabular-nums">{new Date(skill.installedAt).toLocaleDateString()}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {update ? (
                        <Button
                          size="sm"
                          icon={ArrowUpCircle}
                          onClick={() => handleUpdate(skill.slug)}
                          disabled={updateMutation.isPending}
                        >
                          Update to v{update.latest}
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" icon={Eye} onClick={view}>View</Button>
                      )}
                      <OverflowMenu label={label} size="sm" actions={actions} />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className={EMPTY}>
              No skills installed from registry yet. Browse the marketplace to find and install skills.
            </div>
          )}
        </>
      )}

      {previewData && (
        <SkillPreviewModal
          key={previewData.ref}
          isOpen={true}
          skillRef={previewData.ref}
          registry={previewData.registry}
          onClose={() => setPreviewData(null)}
          installedVersion={installedMap.get(previewData.slug)?.version}
        />
      )}
    </div>
  );
}
