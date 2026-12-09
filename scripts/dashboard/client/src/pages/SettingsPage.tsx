/**
 * /settings (calm redesign, 2026-10-27).
 *
 * Desktop (lg and up): a left column with a search box and the sections grouped
 * as in components/settings/settingsIndex.ts; the pane shows the whole group the
 * selected section belongs to and scrolls to it, and the rail marks the section
 * in view as the pane scrolls. Phone and tablet: a grouped list, and each row
 * pushes its section as its own page.
 *
 * The selected section is the URL: `/settings?section=<id>` (ids in
 * settingsIndex.ts, a contract with the /more page and the status panel; an
 * unknown id is the default view). `&setting=<id>` scrolls to one setting and
 * outlines it -- what a search result does -- and `&voice=<id>` opens a Voice
 * group in the Voice section (VoiceSettingsCard).
 *
 * Every form lives in useSettingsPageForms, at page level, so an unsaved edit
 * survives moving between sections. Each block saves only its own fields:
 * there is no page-level Save (the one in the old header saved only Telegram).
 *
 * UNSAVED EDITS ARE NEVER DROPPED SILENTLY (SET-01/03/04). A section holding
 * one says "Unsaved" in the nav; leaving Settings asks first (a router blocker
 * for in-app links, the tab bar and Back; `beforeunload` for a reload or a
 * closed tab); and a pushed phone section shows a save bar pinned above the tab
 * bar, because its block Saves sit at the top of a long page.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, Save } from 'lucide-react';
import LogViewer from '../components/LogViewer';
import VoiceSettingsCard from '../components/VoiceSettingsCard';
import { VOICE_PARAM, useVoiceGroupNav } from '../components/voice/voiceGroupNav';
import { fetchMemorySyncStatus } from '../lib/api';
import { useIsCompact } from '../hooks/useIsMobile';
import { useConfirm } from '../contexts/confirm-context-value';
import { DEFAULT_HIDDEN_PAGES, normalizeSidebarLayout, resolveSidebar } from '../lib/sidebar-layout';
import { Button } from '../components/ui/Button';
import { useSettingsPageForms, type SectionSave, type SettingsPageForms } from '../components/settings/useSettingsPageForms';
import { AppearanceSection, ContextSection, ModelsSection } from '../components/settings/GeneralSections';
import { SidebarSection } from '../components/settings/SidebarSection';
import { HomeSettingsSection } from '../components/settings/HomeSettingsSection';
import { ChatSettingsSection } from '../components/settings/ChatSettingsSection';
import { BudgetSection, EvaluationSection } from '../components/settings/OperationsSections';
import FactorySection from '../components/settings/FactorySection';
import { PIPELINE_STAGES } from '../components/settings/factoryStages';
import { TelegramSection, WhatsAppSection } from '../components/settings/ChannelSections';
import { KnowledgeGraphSection, SelfEvolutionSection, SubagentsSection } from '../components/settings/AgentsSections';
import { AgentWakeSection } from '../components/settings/AgentWakeSection';
import { FLASH_CLASS, SettingsBlock, SettingsSection } from '../components/settings/SettingsBlock';
import { SectionTitleLevel } from '../components/settings/settingsHeading';
import { SETTINGS_LIST_STATE, SearchBox, SearchResults, SectionNav } from '../components/settings/SettingsNav';
import {
  groupOf, isSettingsSectionId, searchSettings, sectionLabel,
  type SettingsEntry, type SettingsSectionId,
} from '../components/settings/settingsIndex';

const DEFAULT_SECTION: SettingsSectionId = 'appearance';
const NO_FORM_SECTIONS = new Set<SettingsSectionId>(['appearance', 'chat', 'voice', 'logs', 'agent-wake']);

/** The phone list's scroll position, kept across a pushed section and Back. */
let listScrollY = 0;

function renderSection(id: SettingsSectionId, f: SettingsPageForms, onVoiceDirty: (dirty: boolean) => void) {
  switch (id) {
    case 'appearance': return <AppearanceSection />;
    case 'navigation': return <SidebarSection />;
    case 'home': return <HomeSettingsSection />;
    case 'chat': return <ChatSettingsSection />;
    case 'models': return <ModelsSection general={f.general} thinking={f.thinking} />;
    case 'context': return <ContextSection general={f.general} selfEvolution={f.selfEvolution} />;
    case 'budget': return <BudgetSection general={f.general} heartbeat={f.heartbeat.all()} />;
    case 'evaluation': return <EvaluationSection general={f.general} />;
    case 'voice': return <VoiceSettingsCard onDirtyChange={onVoiceDirty} />;
    case 'factory': return <FactorySection general={f.general} />;
    case 'telegram': return <TelegramSection telegram={f.telegram} />;
    case 'whatsapp': return <WhatsAppSection whatsapp={f.whatsapp} whatsappTools={f.whatsappTools.all()} />;
    case 'agent-wake': return <AgentWakeSection />;
    case 'subagents': return <SubagentsSection subagents={f.subagents.all()} />;
    case 'knowledge-graph': return <KnowledgeGraphSection knowledgeGraph={f.knowledgeGraph.all()} />;
    case 'self-evolution': return <SelfEvolutionSection selfEvolution={f.selfEvolution} />;
    case 'logs': return (
      <SettingsSection id="logs" title="System logs">
        <SettingsBlock setting="logs">
          <LogViewer />
        </SettingsBlock>
      </SettingsSection>
    );
  }
}

const onOff = (v: boolean | undefined) => (v ? 'On' : 'Off');

/** One line per nav row, from SAVED state: what each section is doing now.
 *  Appearance has none: useTheme keeps per-instance state, so a copy here would
 *  go stale the moment the picker below changed the theme. Voice has none
 *  either: its summary needs the voice config and the wake lease, and the
 *  Settings page deliberately starts no voice fetch until the Voice section
 *  is opened (VoiceSettingsCard), where each group shows its own summary. */
function useSummaries(f: SettingsPageForms): Partial<Record<SettingsSectionId, string>> {
  // Same query key as MemorySyncControl, so this shares its cache and poll.
  const { data: memory } = useQuery({ queryKey: ['memory-sync-status'], queryFn: fetchMemorySyncStatus, staleTime: 5_000 });
  const s = f.settingsData;
  const sidebar = s && resolveSidebar({ layout: normalizeSidebarLayout(s.sidebar_layout), hidden: s.hidden_pages ?? [...DEFAULT_HIDDEN_PAGES] });
  const level = f.thinking.level;
  const stagesOn = PIPELINE_STAGES.filter(st => s?.[st.key] ?? st.fallback).length;
  return {
    navigation: sidebar ? `${sidebar.menu.length} menu, ${sidebar.grid.length} grid` : undefined,
    models: `Thinking: ${level.charAt(0).toUpperCase()}${level.slice(1)}`,
    context: memory ? `Auto-sync ${memory.autoSyncEnabled ? 'on' : 'off'}` : undefined,
    budget: s ? (s.daily_cost_budget_enabled ? `$${Number(s.daily_cost_budget_usd).toFixed(2)} a day` : 'No budget set') : undefined,
    evaluation: s ? (s.enable_evaluation_medium_priority ? 'High and medium' : 'High always') : undefined,
    factory: s ? `${stagesOn} of ${PIPELINE_STAGES.length} stages on` : undefined,
    telegram: f.telegram.config ? onOff(f.telegram.config.enabled) : undefined,
    whatsapp: f.whatsapp.config ? onOff(f.whatsapp.config.enabled) : undefined,
    subagents: s ? onOff(s.subagents_enabled) : undefined,
    'knowledge-graph': s ? onOff(s.knowledge_graph?.enabled ?? true) : undefined,
    'self-evolution': s ? onOff(s.self_evolution?.enabled ?? true) : undefined,
  };
}

/**
 * Ask before an unsaved edit is thrown away. In-app navigation (a link, the
 * tab bar, Back) is held by the router's blocker; a reload or a closed tab by
 * `beforeunload`, where the browser draws its own prompt. Moving between
 * sections is NOT leaving -- the forms live at page level -- except that an
 * unsaved desk shortcut lives in the open Voice group, so changing the group
 * would drop it too.
 */
function useLeaveGuard(unsaved: string[], voiceDirty: boolean) {
  const confirm = useConfirm();
  const dirty = unsaved.length > 0 || voiceDirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (nextLocation.pathname !== currentLocation.pathname) return dirty;
    const voiceOf = (search: string) => new URLSearchParams(search).get(VOICE_PARAM);
    return voiceDirty && voiceOf(currentLocation.search) !== voiceOf(nextLocation.search);
  });

  const names = [...unsaved, ...(voiceDirty ? ['Voice (desk shortcuts)'] : [])];
  const message = `Unsaved changes in ${names.join(', ')} will be lost.`;
  // Latest values for the confirm's callback, which outlives this render.
  const messageRef = useRef(message);
  const blockerRef = useRef(blocker);
  useEffect(() => {
    messageRef.current = message;
    blockerRef.current = blocker;
  });
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    let live = true;
    void confirm({
      title: 'Discard unsaved changes?',
      message: messageRef.current,
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
    }).then(ok => {
      const b = blockerRef.current;
      if (!live || b.state !== 'blocked') return;
      if (ok) b.proceed();
      else b.reset();
    });
    return () => { live = false; };
  }, [blocker.state, confirm]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
}

/** A pushed phone section's save bar, pinned above the tab bar (SET-04). */
function PhoneSaveBar({ save }: { save: SectionSave }) {
  return (
    <div
      role="region"
      aria-label="Unsaved changes"
      className="sticky z-sticky mt-6 -mx-4 sm:-mx-5 md:-mx-8 px-4 sm:px-5 md:px-8 py-2 flex items-center gap-3 border-t border-line bg-surface"
      style={{ bottom: 'calc(var(--tabbar-height) + env(safe-area-inset-bottom))' }}
    >
      <span className="flex-1 inline-flex items-center gap-2 text-body text-fg">
        <span aria-hidden="true" className="w-2 h-2 rounded-full bg-warn" />
        Unsaved changes
      </span>
      <Button variant="primary" icon={Save} loading={save.isPending} onClick={save.save}>
        Save changes
      </Button>
    </div>
  );
}

/** Which of the shown sections is on screen (desktop rail highlight, SET-11). */
function useSectionInView(ids: SettingsSectionId[], enabled: boolean): SettingsSectionId | null {
  const [inView, setInView] = useState<SettingsSectionId | null>(null);
  const key = ids.join(',');
  useEffect(() => {
    // jsdom has no IntersectionObserver; the rail then marks the URL's section.
    if (!enabled || typeof IntersectionObserver === 'undefined') return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (e.isIntersecting) visible.add(e.target.id);
        else visible.delete(e.target.id);
      }
      // The first section, in page order, crossing the band below the header.
      const first = key.split(',').find(id => visible.has(`settings-sec-${id}`));
      if (first) setInView(first as SettingsSectionId);
    }, { rootMargin: '-64px 0px -55% 0px' });
    for (const id of key.split(',')) {
      const el = document.getElementById(`settings-sec-${id}`);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [key, enabled]);
  return enabled && inView && ids.includes(inView) ? inView : null;
}

export default function SettingsPage() {
  const forms = useSettingsPageForms();
  const summaries = useSummaries(forms);
  const compact = useIsCompact();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [params] = useSearchParams();
  const raw = params.get('section');
  const section: SettingsSectionId | null = isSettingsSectionId(raw) ? raw : null;
  const settingParam = params.get('setting');
  const [query, setQuery] = useState('');
  const [voiceDirty, setVoiceDirty] = useState(false);
  const voiceGroup = useVoiceGroupNav();
  const searchRef = useRef<HTMLInputElement>(null);
  const results = query.trim() ? searchSettings(query) : null;

  const unsavedIds = Object.keys(forms.sectionSaves) as SettingsSectionId[];
  const unsaved = new Set<SettingsSectionId>(voiceDirty ? [...unsavedIds, 'voice'] : unsavedIds);
  useLeaveGuard(unsavedIds.map(sectionLabel), voiceDirty);

  // "/" focuses the search, as in the Voice panel -- unless a dialog is open
  // (the Voice panel has its own search and its own "/").
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (e.key !== '/' || typing || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Arriving at a section (or a setting inside one): bring it into view. On the
  // desktop a group shares the pane, so scroll to the section; a pushed phone
  // section starts at the top, and Back to the phone list returns to where the
  // list was. A setting is outlined briefly so the eye finds it.
  const ready = !forms.isLoading || section === 'voice' || section === 'logs';
  useEffect(() => {
    if (!ready) return;
    if (settingParam) {
      // Compared, not interpolated into a selector: the id comes from the URL.
      const el = [...document.querySelectorAll<HTMLElement>('[data-setting]')]
        .find(n => n.getAttribute('data-setting') === settingParam);
      if (!el) return;
      el.scrollIntoView?.({ block: 'center' });
      const cls = FLASH_CLASS.split(' ');
      el.classList.add(...cls);
      const t = setTimeout(() => el.classList.remove(...cls), 1600);
      return () => { clearTimeout(t); el.classList.remove(...cls); };
    }
    if (compact && !section) {
      window.scrollTo?.({ top: navigationType === 'POP' ? listScrollY : 0 });
      return;
    }
    if (compact || !section) {
      window.scrollTo?.({ top: 0 });
      return;
    }
    document.getElementById(`settings-sec-${section}`)?.scrollIntoView?.({ block: 'start' });
  }, [ready, section, settingParam, compact, navigationType]);

  const active = section ?? DEFAULT_SECTION;
  const group = groupOf(active);
  const inView = useSectionInView(group.sections.map(s => s.id), !compact && !results);

  const pick = (entry: SettingsEntry) => {
    setQuery('');
    const next = new URLSearchParams({ section: entry.section });
    // A voice setting lives in a Voice group: open the group on it.
    next.set(entry.section === 'voice' ? VOICE_PARAM : 'setting', entry.id);
    navigate(`/settings?${next.toString()}`);
  };

  // Only sections drawing a server-backed FORM wait for the load: a form shown
  // with its placeholder defaults could be edited before the real values land.
  // The phone's list, Appearance, Voice and System logs do not wait.
  const shown: SettingsSectionId[] = compact
    ? (section ? [section] : [])
    : group.sections.map(s => s.id);
  if (forms.isLoading && shown.some(id => !NO_FORM_SECTIONS.has(id))) {
    return (
      <div className="space-y-4">
        <h1 className="text-heading font-semibold tracking-tight">Settings</h1>
        <div className="skeleton h-96 w-full rounded-lg" />
      </div>
    );
  }

  const search = <SearchBox ref={searchRef} value={query} onChange={setQuery} showShortcut={!compact} />;
  const searchResults = results && <SearchResults query={query} results={results} onPick={pick} />;

  // ---- Phone and tablet: a grouped list; a section is a pushed page --------
  if (compact) {
    if (section) {
      // Pushed from the list: "< Settings" is Back, so the list is not stacked
      // twice in history and keeps its scroll (SET-05). From a deep link it
      // opens the list.
      const fromList = (location.state as { settingsList?: boolean } | null)?.settingsList === SETTINGS_LIST_STATE.settingsList;
      const sectionSave = forms.sectionSaves[section];
      // An open Voice group is a page pushed over the Voice section: its way
      // back is to the group list.
      const inVoiceGroup = section === 'voice' && !!voiceGroup.target;
      return (
        <div className="max-w-2xl mx-auto">
          <Link
            to={inVoiceGroup ? '/settings?section=voice' : '/settings'}
            onClick={e => {
              if (inVoiceGroup) {
                e.preventDefault();
                voiceGroup.close();
                return;
              }
              if (!fromList) return;
              e.preventDefault();
              navigate(-1);
            }}
            className="inline-flex items-center gap-1 -ml-1 mb-2 min-h-11 pr-2 text-body text-fg-2 hover:text-fg"
          >
            <ChevronLeft aria-hidden="true" className="w-4 h-4" />
            {inVoiceGroup ? 'Voice' : 'Settings'}
          </Link>
          <SectionTitleLevel.Provider value="page">
            {renderSection(section, forms, setVoiceDirty)}
          </SectionTitleLevel.Provider>
          {sectionSave && <PhoneSaveBar save={sectionSave} />}
        </div>
      );
    }
    return (
      <div className="max-w-2xl mx-auto space-y-4">
        <h1 className="text-heading font-semibold text-fg">Settings</h1>
        {search}
        {searchResults ?? (
          <div onClickCapture={() => { listScrollY = window.scrollY; }}>
            <SectionNav variant="list" active={null} summaries={summaries} unsaved={unsaved} />
          </div>
        )}
      </div>
    );
  }

  // ---- Desktop: section nav + the selected section's group ----------------
  return (
    <div className="grid grid-cols-[15rem_minmax(0,1fr)] gap-8 xl:gap-12 max-w-6xl">
      <aside className="sticky top-16 self-start max-h-[calc(100dvh-5rem)] overflow-y-auto space-y-3 pb-4 -ml-1 pl-1">
        <h1 className="px-1 text-title font-semibold text-fg">Settings</h1>
        {search}
        <SectionNav variant="rail" active={results ? null : (inView ?? active)} summaries={summaries} unsaved={unsaved} />
      </aside>
      <div className="min-w-0 max-w-3xl">
        {searchResults ?? (
          <>
            {group.title === 'General' && (
              <p className="mb-6 text-body text-fg-muted">
                Theme, default model, thinking level, Fast mode, chat activity and memory auto-sync save as
                you change them. Blocks with several fields have their own Save, which saves only that block.
              </p>
            )}
            {group.sections.map(s => <Fragment key={s.id}>{renderSection(s.id, forms, setVoiceDirty)}</Fragment>)}
          </>
        )}
      </div>
    </div>
  );
}
