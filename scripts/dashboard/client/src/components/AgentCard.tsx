import { memo } from 'react';
import { Briefcase, Download, FileText, ShieldCheck, Wrench, AlertTriangle, MoreVertical, type LucideIcon } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import type { AgentSummary, WakeAgentState } from '../lib/types';
import type { AgentKind } from '../lib/agent-cards';
import { AgentWakeButton } from './AgentWakeButton';
import { Icon } from './ui/Icon';
import { IconButton } from './ui/IconButton';
import { OverflowMenu, type ListRowAction } from './ui/OverflowMenu';

interface AgentCardProps {
  agent: AgentSummary;
  /** From the pack's frontmatter; null = unknown (no badge). */
  kind: AgentKind | null;
  /** The pack's colour, tinting the initials; null = neutral. */
  color: string | null;
  /** One of the agent's chats is unread or holds an ASK (scope-model#needsMe). */
  needsMe: boolean;
  /** A "Run now" of this agent is queued or running (GET /api/agents/run-now-state). */
  runningNow?: boolean;
  /** Ready-to-show words ("3h ago", "never ran on its own"). */
  lastRun: string;
  nextWake: string;
  /** Keyboard-nav highlight (useKeyboardNav on the grid). */
  highlighted?: boolean;
  /** This agent's wake-up state; absent when it has no wake-ups (nothing to pause). */
  wake?: WakeAgentState;
  wakePending?: boolean;
  onWakeToggle?: (slug: string, action: 'pause' | 'play') => void;
  /** An app agent's "...": the page opens the navigator's agent menu at `anchor`. */
  onMenu?: (agent: AgentSummary, anchor: HTMLElement) => void;
  /** A read-only agent's "..." (View .md, Download). */
  onViewMd?: (agent: AgentSummary) => void;
  onDownload?: (id: string) => void;
}

const KIND_ICONS: Record<AgentKind, LucideIcon> = { owner: Briefcase, specialist: Wrench, system: ShieldCheck };

/** Two letters from the name's first two words ("admin-assistant" -> "AA"). */
function initialsOf(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
}

/**
 * One agent as a CARD (Agents page, phase 3): initials in the pack's colour, the name, the kind,
 * a two-line description, last run and next wake, Pause / Play (only with wake tasks), a
 * Needs me badge and "...". The whole card goes to the expert page; every control keeps its own
 * click. It stays ONE component so a compact row variant is a prop away if the owner misses density.
 * A memo with a comparator that names every field the card draws (areEqual below).
 */
function AgentCard({ agent, kind, color, needsMe, runningNow = false, lastRun, nextWake, highlighted = false, wake, wakePending, onWakeToggle, onMenu, onViewMd, onDownload }: AgentCardProps) {
  const navigate = useNavigate();
  const isGlobal = agent.editable === false;
  const errors = agent.findings.filter(f => f.level === 'error');
  const warnings = agent.findings.filter(f => f.level === 'warning');
  // The catalog id: `<name>` for an app agent, `<source>:<name>` for a global
  // one. Both the download route and the expert page are keyed on it.
  const agentId = agent.id ?? agent.name;
  const expertPath = `/agents/${encodeURIComponent(agentId)}`;
  const readOnlyActions: ListRowAction[] = [];
  if (onViewMd) readOnlyActions.push({ label: 'View .md', icon: FileText, onSelect: () => onViewMd(agent) });
  if (onDownload) readOnlyActions.push({ label: 'Download', icon: Download, onSelect: () => onDownload(agentId) });
  return (
    // ONE destination for the whole card; editing is an explicit menu item.
    <div
      data-highlighted={highlighted}
      className={`flex h-full flex-col gap-3 rounded-xl border border-line bg-surface p-4 cursor-pointer transition-colors hover:bg-surface-2 ${highlighted ? 'bg-surface-2' : ''}`}
      onClick={() => navigate(expertPath)}
    >
      <div className="relative flex items-start gap-3">
        {/* The anchor is a layer over the header, so the header is the target at full size and
            the badge keeps its own box; same destination as the card, a real link for middle-click. */}
        <Link
          to={expertPath}
          onClick={(e) => e.stopPropagation()}
          aria-label={agent.name}
          title={agent.name}
          className="absolute inset-0 rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        />
        <span
          aria-hidden="true"
          className="grid place-items-center w-10 h-10 shrink-0 rounded-lg bg-surface-2 text-body font-semibold text-fg-2"
          style={color ? { background: `color-mix(in srgb, ${color} 18%, transparent)`, color } : undefined}
        >
          {initialsOf(agent.name)}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <span className="min-w-0 truncate font-mono text-body font-semibold text-fg leading-5">{agent.name}</span>
            {needsMe && (
              <span className="shrink-0 rounded-full bg-fg px-2 text-cap font-semibold text-bg">Needs me</span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
            {runningNow && (
              <span role="status" className="shrink-0 inline-flex items-center gap-1 rounded-full border border-line px-2 text-cap font-medium text-accent">
                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                Running now
              </span>
            )}
            {kind && (
              <span data-testid="kind-badge" className="inline-flex items-center gap-1 rounded-full border border-line px-2 text-cap text-fg-2">
                <Icon icon={KIND_ICONS[kind]} size="xs" />
                {kind}
              </span>
            )}
            {isGlobal && agent.source && (
              <span className="shrink-0 font-mono text-cap text-fg-muted" title={`Source: ${agent.source}`}>
                {agent.source}
              </span>
            )}
            {agent.external && (
              <span className="shrink-0 text-cap text-fg-muted">external, read-only</span>
            )}
            {errors.length > 0 ? (
              <span className="min-w-0 inline-flex items-center gap-1 text-cap text-err" title={errors.map(f => `${f.where}: ${f.message}`).join('\n')}>
                <Icon icon={AlertTriangle} size="xs" className="shrink-0" />
                <span data-testid="finding-error" className="truncate">{errors[0].message}</span>
              </span>
            ) : warnings.length > 0 ? (
              <span className="shrink-0 inline-flex items-center gap-1 text-cap text-warn" title={warnings.map(f => `${f.where}: ${f.message}`).join('\n')}>
                <Icon icon={AlertTriangle} size="xs" />
                <span data-testid="finding-warning">{warnings.length === 1 ? '1 warning' : `${warnings.length} warnings`}</span>
              </span>
            ) : null}
          </div>
        </div>
      </div>
      <p className="text-note text-fg-2 line-clamp-2">{agent.role.split('\n')[0]}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-cap">
        <dt className="text-fg-muted">Last run</dt>
        <dd className="text-fg-2">{lastRun}</dd>
        <dt className="text-fg-muted">Next wake</dt>
        <dd className="text-fg-2">{nextWake}</dd>
      </dl>
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-3">
        {wake && onWakeToggle ? (
          <span onClick={(e) => e.stopPropagation()}>
            <AgentWakeButton slug={wake.slug} state={wake.state} pending={wakePending} onToggle={(action) => onWakeToggle(wake.slug, action)} />
          </span>
        ) : (
          <span className="text-cap text-fg-muted">No wake-ups</span>
        )}
        {/* Wrapper stops the trigger click from bubbling to the card (which navigates). The menu
            panel is portaled, so its items never bubble here. */}
        <span className="shrink-0" onClick={(e) => e.stopPropagation()}>
          {isGlobal
            ? <OverflowMenu label={agent.name} size="sm" actions={readOnlyActions} />
            : onMenu && <IconButton icon={MoreVertical} size="sm" label={`More actions for ${agent.name}`} onClick={(e) => onMenu(agent, e.currentTarget)} />}
        </span>
      </div>
    </div>
  );
}

/** Every prop the card reads, field by field: a field added to the card must be added here. */
function areEqual(a: AgentCardProps, b: AgentCardProps): boolean {
  return a.agent.name === b.agent.name && a.agent.id === b.agent.id && a.agent.role === b.agent.role
    && a.agent.source === b.agent.source && a.agent.editable === b.agent.editable && a.agent.external === b.agent.external
    && a.agent.findings === b.agent.findings
    && a.kind === b.kind && a.color === b.color && a.needsMe === b.needsMe && a.runningNow === b.runningNow
    && a.lastRun === b.lastRun && a.nextWake === b.nextWake && a.highlighted === b.highlighted
    && a.wake?.slug === b.wake?.slug && a.wake?.state === b.wake?.state && a.wakePending === b.wakePending
    && a.onWakeToggle === b.onWakeToggle && a.onMenu === b.onMenu && a.onViewMd === b.onViewMd && a.onDownload === b.onDownload;
}

export default memo(AgentCard, areEqual);
