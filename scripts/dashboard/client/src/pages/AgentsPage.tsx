import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Download, Search, Trash2, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, deleteAgent, hardDeleteAgent, downloadAgent, downloadAllAgents, fetchAgentTrash, restoreAgent } from '../lib/api';
import { openNewChat } from '../lib/chat-open';
import { NO_AGENT_CHIPS, KIND_CHIPS, filterAgentCards, kindCounts, wakeTimes, type AgentChips } from '../lib/agent-cards';
import { timeAgo, timeUntil } from '../lib/format';
import type { AgentSummary, WakeAgentState } from '../lib/types';
import { useAgents } from '../hooks/useAgents';
import { useAgentFlags } from '../hooks/useAgentFlags';
import { useSchedulerStatus } from '../hooks/useEvents';
import { useWakeState, useWakeChange, useRunNowState } from '../hooks/useAgentWake';
import { useKeyboardNav } from '../hooks/useKeyboardNav';
import { useIsMobile } from '../hooks/useIsMobile';
import { useToast } from '../hooks/useToast';
import AgentCard from '../components/AgentCard';
import AgentEditorModal from '../components/AgentEditorModal';
import AgentPersonaDrawer from '../components/AgentPersonaDrawer';
import { DeleteAgentConfirmDialog } from '../components/DeleteAgentConfirmDialog';
import { AgentRowMenu } from '../components/chat/nav/ScopeMenus';
import { HarnessMenu, MenuItem } from '../components/chat/nav/NavMenus';
import { CHIP_BASE, chipClass } from '../components/chat/nav/chip-style';
import PageSkeleton from '../components/PageSkeleton';
import RecentlyDeleted from '../components/RecentlyDeleted';
import { Button } from '../components/ui/Button';
import { IconButton } from '../components/ui/IconButton';
import { Input } from '../components/ui/Field';

/** The words of a card's Last run and Next wake lines. */
function lastRunText(lastRun: string | undefined): string {
  return lastRun ? timeAgo(lastRun) : 'never ran on its own';
}
function nextWakeText(wake: WakeAgentState | undefined, nextRun: string | undefined): string {
  if (!wake) return 'none: runs only when you chat';
  if (wake.state === 'paused') return 'paused';
  return nextRun ? timeUntil(nextRun) : 'no time set';
}

function mutationErrorMessage(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof ApiError && typeof error.body?.error === 'string') return error.body.error;
  if (error instanceof Error) return error.message;
  return 'Something went wrong';
}

export default function AgentsPage() {
  const [showCreate, setShowCreate] = useState(false);
  const [editingAgent, setEditingAgent] = useState<string | null>(null);
  const [chips, setChips] = useState<AgentChips>(NO_AGENT_CHIPS);
  const [query, setQuery] = useState('');
  // The card's "..." (the navigator's agent menu), the New chat harness picker it opens, the Edit
  // persona drawer, and the delete dialog (its Delete permanently... item).
  const [menu, setMenu] = useState<{ agent: AgentSummary; anchor: HTMLElement } | null>(null);
  const [harnessMenu, setHarnessMenu] = useState<{ slug: string; anchor: HTMLElement } | null>(null);
  // The drawer's agent, and whether it opens at its Wake-ups section.
  const [persona, setPersona] = useState<{ slug: string; wake: boolean } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const { showToast } = useToast();
  // The agent just created: once the list carries it, its row is scrolled into
  // view. It used to land off-screen with no word that anything happened.
  // A ref, not state: it only waits for the refetched list, which re-renders.
  const createdRef = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const { data: agents, isLoading } = useAgents();
  // An agent with wake-ups gets a Pause / Play button; one without shows nothing.
  const { data: wakeStates } = useWakeState();
  // A "Run now" in flight shows on its card; the read polls only while one is.
  const { data: runNow } = useRunNowState();
  const wakeChange = useWakeChange();
  const changeWake = wakeChange.mutate;
  const wakeOf = (agent: { name: string; editable: boolean }) => (agent.editable ? wakeStates?.find(w => w.slug === agent.name) : undefined);
  const { data: scheduler } = useSchedulerStatus();
  const flags = useAgentFlags(agents);
  const flagsOf = (agent: AgentSummary) => flags.get(agent.name);
  const shown = agents ? filterAgentCards(agents, flagsOf, wakeOf, chips, query) : [];
  const kinds = agents ? kindCounts(agents, flagsOf) : null;
  const countOf = (pick: (f: NonNullable<ReturnType<typeof flagsOf>>) => boolean) => (agents ?? []).filter((a) => { const f = flagsOf(a); return !!f && pick(f); }).length;
  const pausedCount = (agents ?? []).filter((a) => wakeOf(a)?.state === 'paused').length;
  const narrowed = chips.kind !== null || chips.needs || chips.state !== null || query.trim() !== '';
  const onWakeToggle = useCallback((slug: string, action: 'pause' | 'play') => changeWake({ slug, action }), [changeWake]);
  const onMenu = useCallback((agent: AgentSummary, anchor: HTMLElement) => setMenu({ agent, anchor }), []);
  const onViewMd = useCallback((agent: AgentSummary) => setEditingAgent(agent.id ?? agent.name), []);
  const onDownload = useCallback((id: string) => downloadAgent(id), []);

  useEffect(() => {
    const created = createdRef.current;
    if (!created || !agents?.some(a => (a.id ?? a.name) === created)) return;
    const rows = Array.from(listRef.current?.children ?? []) as HTMLElement[];
    rows.find(row => row.dataset.agentId === created)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    createdRef.current = null;
  }, [agents]);

  // Enter goes where a click goes -- the expert page. The two used to disagree:
  // the card navigated, this opened the .md editor.
  const { highlightedIndex } = useKeyboardNav({
    itemCount: shown.length,
    onSelect: (idx) => {
      const agent = shown[idx];
      if (agent) navigate(`/agents/${encodeURIComponent(agent.id ?? agent.name)}`);
    },
    disabled: isMobile || !!editingAgent || showCreate,
  });

  const deleteMutation = useMutation({
    mutationFn: deleteAgent,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['agents'] });
      qc.invalidateQueries({ queryKey: ['agentTrash'] });
    },
  });

  const hardDeleteMutation = useMutation({
    mutationFn: hardDeleteAgent,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['agents'] });
      qc.invalidateQueries({ queryKey: ['agentTrash'] });
    },
  });

  const { data: trash } = useQuery({ queryKey: ['agentTrash'], queryFn: fetchAgentTrash });
  const restoreMutation = useMutation({
    mutationFn: restoreAgent,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['agents'] });
      qc.invalidateQueries({ queryKey: ['agentTrash'] });
    },
  });

  const isDeletingAgent = deleteMutation.isPending || hardDeleteMutation.isPending;
  const deleteErrorMessage = mutationErrorMessage(deleteMutation.error) ?? mutationErrorMessage(hardDeleteMutation.error);
  const resetDeleteErrors = () => {
    deleteMutation.reset();
    hardDeleteMutation.reset();
  };

  if (isLoading) return <PageSkeleton variant="list" count={6} />;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-heading font-semibold text-fg">Agents</h1>
        <div className="flex items-center gap-1">
          {agents && agents.length > 0 && (
            <IconButton icon={Download} label="Download all agents as one zip" onClick={() => downloadAllAgents()} />
          )}
          <Button variant="primary" icon={Plus} onClick={() => setShowCreate(true)} className="whitespace-nowrap">
            New agent
          </Button>
        </div>
      </div>

      {agents && agents.length > 0 && (
        // Kind and state chips (the navigator's chip look) and a search: all ANDed.
        <div className="space-y-2">
          <div role="group" aria-label="Kind" className="flex flex-wrap items-center gap-1.5">
            <span aria-hidden="true" className="w-14 shrink-0 text-micro font-semibold uppercase tracking-wide text-fg-muted">Kind</span>
            <button type="button" aria-pressed={chips.kind === null} onClick={() => setChips((c) => ({ ...c, kind: null }))} className={chipClass(chips.kind === null)}>
              All <span className="font-mono tabular-nums opacity-70">{agents.length}</span>
            </button>
            {KIND_CHIPS.map(({ key, label }) => (
              <button key={key} type="button" aria-pressed={chips.kind === key} onClick={() => setChips((c) => ({ ...c, kind: c.kind === key ? null : key }))} className={chipClass(chips.kind === key)}>
                {label} <span className="font-mono tabular-nums opacity-70">{kinds?.[key] ?? 0}</span>
              </button>
            ))}
          </div>
          <div role="group" aria-label="State" className="flex flex-wrap items-center gap-1.5">
            <span aria-hidden="true" className="w-14 shrink-0 text-micro font-semibold uppercase tracking-wide text-fg-muted">State</span>
            <button
              type="button"
              aria-pressed={chips.needs}
              onClick={() => setChips((c) => ({ ...c, needs: !c.needs }))}
              title="Unread, or an agent is waiting on an ASK"
              className={`${CHIP_BASE} ${chips.needs ? 'bg-fg text-bg border-fg' : 'border-line text-fg-2 hover:bg-surface-2'}`}
            >
              <span aria-hidden="true" className="w-2 h-2 rounded-full bg-current" />
              Needs me <span className="font-mono tabular-nums opacity-70">{countOf((f) => f.needsMe)}</span>
            </button>
            <button type="button" aria-pressed={chips.state === 'running'} onClick={() => setChips((c) => ({ ...c, state: c.state === 'running' ? null : 'running' }))} className={chipClass(chips.state === 'running')}>
              Running <span className="font-mono tabular-nums opacity-70">{countOf((f) => f.running)}</span>
            </button>
            <button type="button" aria-pressed={chips.state === 'paused'} onClick={() => setChips((c) => ({ ...c, state: c.state === 'paused' ? null : 'paused' }))} className={chipClass(chips.state === 'paused')}>
              Paused <span className="font-mono tabular-nums opacity-70">{pausedCount}</span>
            </button>
            {narrowed && (
              <button type="button" onClick={() => { setChips(NO_AGENT_CHIPS); setQuery(''); }} className={`${CHIP_BASE} border-dashed border-line text-fg-muted hover:bg-surface-2`}>
                <X className="w-3 h-3" aria-hidden="true" />
                Clear
              </button>
            )}
          </div>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-muted" />
            <Input type="search" aria-label="Search agents" placeholder="Search agents" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
          </div>
        </div>
      )}

      {agents && agents.length > 0 ? (
        shown.length > 0 ? (
          // A list, so a screen reader can move agent by agent (LIBA-24); a grid so a desktop
          // shows two or three cards a row and a phone one.
          <ul ref={listRef} aria-label="Agents" className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-3">
            {shown.map((agent, idx) => {
              const wake = wakeOf(agent);
              const times = wakeTimes(wake, scheduler);
              const f = flagsOf(agent);
              return (
                <li key={agent.id ?? agent.name} data-nav-index={idx} data-agent-id={agent.id ?? agent.name}>
                  <AgentCard
                    agent={agent}
                    kind={f?.kind ?? null}
                    color={f?.color ?? null}
                    needsMe={f?.needsMe ?? false}
                    runningNow={runNow?.some((r) => r.slug === agent.name && r.active) ?? false}
                    lastRun={lastRunText(times.lastRun)}
                    nextWake={nextWakeText(wake, times.nextRun)}
                    highlighted={highlightedIndex === idx}
                    wake={wake}
                    wakePending={wakeChange.isPending}
                    onWakeToggle={onWakeToggle}
                    onMenu={onMenu}
                    onViewMd={onViewMd}
                    onDownload={onDownload}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="rounded-xl border border-line bg-surface p-8 text-center text-body text-fg-2">
            No agent matches these filters.
          </div>
        )
      ) : (
        <div className="rounded-xl border border-line bg-surface p-8 text-center text-body text-fg-2">
          No agents configured yet. Create one to get started.
        </div>
      )}

      {trash && trash.length > 0 && (
        <RecentlyDeleted
          items={trash}
          kind="agent"
          onRestore={name => restoreMutation.mutate(name)}
          restoring={restoreMutation.isPending}
        />
      )}

      {showCreate && (
        <AgentEditorModal
          isOpen={true}
          create
          onClose={() => setShowCreate(false)}
          onCreated={(id) => {
            qc.invalidateQueries({ queryKey: ['agents'] });
            setShowCreate(false);
            createdRef.current = id;
            showToast('success', `Created agent ${id}`);
          }}
        />
      )}

      {menu && (
        <AgentRowMenu
          project={{ id: menu.agent.name, name: menu.agent.name, kind: 'agent', chats: [] }}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          onNewChat={(slug, anchor) => setHarnessMenu({ slug, anchor })}
          onEditPersona={(slug) => setPersona({ slug, wake: false })}
          onEditWake={(slug) => setPersona({ slug, wake: true })}
          onNavigate={(path) => navigate(path)}
          extra={(close) => (
            <>
              <MenuItem onSelect={() => { close(); downloadAgent(menu.agent.id ?? menu.agent.name); }}><Download className="w-3.5 h-3.5 shrink-0" />Download .md</MenuItem>
              <MenuItem danger onSelect={() => { close(); setDeleting(menu.agent.name); }}><Trash2 className="w-3.5 h-3.5 shrink-0" />Delete permanently...</MenuItem>
            </>
          )}
        />
      )}
      {harnessMenu && (
        <HarnessMenu
          anchor={harnessMenu.anchor}
          projectName={harnessMenu.slug}
          onClose={() => setHarnessMenu(null)}
          onPick={(harness) => {
            if (harness === 'terminal') throw new Error('An agent has no terminal');
            openNewChat(undefined, { project: harnessMenu.slug, harness });
          }}
          chatsOnly
        />
      )}
      {deleting && (
        <DeleteAgentConfirmDialog
          agentName={deleting}
          onSoftDelete={() => deleteMutation.mutate(deleting)}
          onPermanentDelete={() => hardDeleteMutation.mutate(deleting)}
          onClose={() => { setDeleting(null); resetDeleteErrors(); }}
          isLoading={isDeletingAgent}
          error={deleteErrorMessage}
        />
      )}
      {persona && (
        <AgentPersonaDrawer
          key={`${persona.slug}:${persona.wake}`}
          agentName={persona.slug}
          focusWake={persona.wake}
          onClose={() => setPersona(null)}
          onViewRaw={() => { setEditingAgent(persona.slug); setPersona(null); }}
        />
      )}

      {editingAgent && (
        <AgentEditorModal
          isOpen={true}
          agentName={editingAgent}
          onClose={() => setEditingAgent(null)}
        />
      )}
    </div>
  );
}
