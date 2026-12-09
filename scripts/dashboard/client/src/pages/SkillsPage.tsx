import { useState, useEffect, type KeyboardEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download } from 'lucide-react';
import { downloadSkill, downloadAllSkills } from '../lib/api';
import { useSkills, useDeleteSkill, useSkillTrash, useRestoreSkill } from '../hooks/useSkills';
import { useKeyboardNav } from '../hooks/useKeyboardNav';
import { useIsMobile } from '../hooks/useIsMobile';
import SkillCard from '../components/SkillCard';
import SkillEditorModal from '../components/SkillEditorModal';
import RegistryMarketplace from '../components/RegistryMarketplace';
import RecentlyDeleted from '../components/RecentlyDeleted';
import { IconButton } from '../components/ui/IconButton';

// Underline tab (prototype `.tabs`): 36px with a mouse, 44px on a finger; the
// selected one is drawn in the text colour, not the accent.
const TAB = 'relative h-9 coarse:min-h-11 -mb-px border-b-2 text-body font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent';

type PageTab = 'local' | 'marketplace';

const isPageTab = (v: string | null): v is PageTab => v === 'local' || v === 'marketplace';

const TABS: { key: PageTab; label: string }[] = [
  { key: 'local', label: 'My skills' },
  { key: 'marketplace', label: 'Marketplace' },
];

export default function SkillsPage() {
  // `?tab=` wins over the remembered tab: the command palette's "Skills
  // marketplace" links to /skills?tab=marketplace.
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const [savedTab, setSavedTab] = useState<PageTab>(() => {
    try {
      const saved = localStorage.getItem('skills.tab');
      if (isPageTab(saved)) return saved;
    } catch { /* ignore */ }
    return 'local';
  });
  const tab: PageTab = isPageTab(urlTab) ? urlTab : savedTab;
  // A tab picked here also rewrites a `?tab=` already in the URL, so the URL
  // never names a tab that is not showing and a reload reopens this one.
  const setTab = (next: PageTab) => {
    setSavedTab(next);
    if (urlTab !== null) {
      setSearchParams(prev => { const p = new URLSearchParams(prev); p.set('tab', next); return p; }, { replace: true });
    }
  };
  useEffect(() => {
    try { localStorage.setItem('skills.tab', tab); } catch { /* ignore */ }
  }, [tab]);
  const [editingSkill, setEditingSkill] = useState<string | null>(null);
  const { data: skills, isLoading } = useSkills();
  const deleteMutation = useDeleteSkill();
  const { data: trash } = useSkillTrash();
  const restoreMutation = useRestoreSkill();
  const isMobile = useIsMobile();

  const { highlightedIndex } = useKeyboardNav({
    itemCount: (tab === 'local' ? skills?.length : 0) ?? 0,
    onSelect: (idx) => {
      const skill = skills?.[idx];
      if (skill) setEditingSkill(skill.name);
    },
    disabled: isMobile || !!editingSkill || tab !== 'local',
  });

  // Arrow keys move between the two tabs (WAI-ARIA tabs pattern); only the
  // selected tab is in the Tab order.
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next: PageTab = tab === 'local' ? 'marketplace' : 'local';
    setTab(next);
    document.getElementById(`skills-tab-${next}`)?.focus();
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-heading font-semibold text-fg">Skills</h1>
        {tab === 'local' && skills && skills.length > 0 && (
          <IconButton icon={Download} label="Download all skills as one zip" onClick={() => downloadAllSkills()} />
        )}
      </div>

      {/* My skills | Marketplace. The Marketplace tab used to be drawn disabled
          ("Coming soon") over a fully built RegistryMarketplace, which rendered
          only when localStorage already said 'marketplace'. */}
      <div role="tablist" aria-label="Skills" className="flex items-center gap-5 border-b border-line">
        {TABS.map(t => (
          <button
            key={t.key}
            id={`skills-tab-${t.key}`}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            aria-controls="skills-tabpanel"
            tabIndex={tab === t.key ? 0 : -1}
            onClick={() => setTab(t.key)}
            onKeyDown={onTabKey}
            className={`${TAB} ${tab === t.key ? 'border-fg text-fg' : 'border-transparent text-fg-muted hover:text-fg-2'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div id="skills-tabpanel" role="tabpanel" aria-labelledby={`skills-tab-${tab}`} className="space-y-4">
        {tab === 'local' && (
          <>
            {isLoading ? (
              <div className="rounded-xl border border-line bg-surface p-8 text-center text-body text-fg-2">
                Loading skills...
              </div>
            ) : skills && skills.length > 0 ? (
              <div className="rounded-xl border border-line bg-surface divide-y divide-line overflow-hidden">
                {skills.map((skillSummary, idx) => (
                  <div key={skillSummary.name} data-nav-index={idx}>
                    <SkillCard
                      skill={skillSummary}
                      highlighted={highlightedIndex === idx}
                      onEdit={setEditingSkill}
                      onDelete={(name) => deleteMutation.mutate(name)}
                      onDownload={(name) => downloadSkill(name)}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-line bg-surface p-8 text-center text-body text-fg-2">
                No skills found. Skills are loaded from .pi/skills/ and .claude/skills/ directories.
              </div>
            )}

            {trash && trash.length > 0 && (
              <RecentlyDeleted
                items={trash}
                kind="skill"
                onRestore={name => restoreMutation.mutate(name)}
                restoring={restoreMutation.isPending}
              />
            )}

            {editingSkill && (
              <SkillEditorModal
                isOpen={true}
                skillName={editingSkill}
                onClose={() => setEditingSkill(null)}
              />
            )}
          </>
        )}

        {tab === 'marketplace' && <RegistryMarketplace />}
      </div>
    </div>
  );
}
