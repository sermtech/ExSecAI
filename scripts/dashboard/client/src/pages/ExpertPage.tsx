import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CalendarClock, ListTodo, MessageSquare } from 'lucide-react';
import { useAgent, useAgentInsights, useAgentSkills, useDecideAgentSkill } from '../hooks/useAgents';
import { useTasks } from '../hooks/useTasks';
import { useSchedulerStatus } from '../hooks/useEvents';
import { useWakeState, useWakeChange } from '../hooks/useAgentWake';
import { assignmentsFor, cronsFor, roleLineOf, unattributedNote } from '../lib/expert-page';
import { openNewChat } from '../lib/chat-open';
import { usePageTitle } from '../hooks/usePageTitle';
import { getDisplayName, getTaskLink } from '../lib/format';
import StatusBadge from '../components/StatusBadge';
import { AgentWakeButton } from '../components/AgentWakeButton';
import PageSkeleton from '../components/PageSkeleton';
import MarkdownView from '../components/markdown/MarkdownView';
import { Button } from '../components/ui/Button';
import { Icon } from '../components/ui/Icon';
import type { AgentFinding, TaskSummary } from '../lib/types';

/** Assignments shown before "Show all": 40 in one list pushed every later
 *  section ~2,000px down (LIBA-25). */
const ASSIGNMENTS_PREVIEW = 8;

/** A failed request must SAY so; a silent empty panel reads as "nothing here". */
const msgOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * A standalone link (not one inside a sentence): 24px with a mouse, a 44px row on
 * a finger (DESIGN-SYSTEM.md Rule H1/H2). The line box is the hit area.
 */
const LINK = 'inline-flex items-center min-h-6 coarse:min-h-11 text-accent hover:underline';

/** An outlined, muted chip for a machine value (a skill name). */
const CHIP = 'inline-flex items-center h-6 coarse:h-8 px-2.5 rounded-full border border-line-strong font-mono text-cap text-fg-2 max-w-full truncate';

/** One list panel: hairline-separated rows on a surface. */
const PANEL = 'rounded-xl border border-line bg-surface';

/** Empty or error text inside a panel. */
const NOTE = 'px-3 py-3 text-body text-fg-2';

/** A section: sentence-case heading with an optional mono count, then its body. */
function Section({ testId, title, count, children }: { testId: string; title: string; count?: number; children: ReactNode }) {
  return (
    <section data-testid={testId} className="space-y-2">
      <h2 className="flex items-baseline gap-2 text-note font-semibold text-fg">
        {title}
        {count !== undefined && <span className="font-mono tabular-nums text-cap font-normal text-fg-muted">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

/**
 * One expert, drilled down from the /agents roster. Everything here is the
 * SAME data the roster and the task list already hold, filtered by one key --
 * the agent name -- so both panels update live over the existing `tasks` SSE
 * topic and no new endpoint or connection exists.
 */
export default function ExpertPage() {
  const { name: routeName = '' } = useParams();
  const { data: agent, isLoading } = useAgent(routeName);
  const { data: tasks } = useTasks();
  const { data: scheduler } = useSchedulerStatus();
  // The header names the agent, not the section ("Agents").
  usePageTitle(agent?.name ?? null);
  const [showAllAssignments, setShowAllAssignments] = useState(false);

  // A global agent's route id is `<source>:<name>`, but a task's `Agent:` field
  // names the bare agent. Filter on what the server resolved, not on the URL.
  const expertName = agent?.name ?? routeName;
  const assignments = assignmentsFor(tasks, expertName);
  const crons = cronsFor(tasks, expertName);
  // Pause / Play appears only for an agent that has wake-ups.
  const { data: wakeStates } = useWakeState();
  const wakeChange = useWakeChange();
  const wake = wakeStates?.find(w => w.slug === expertName);

  // Learned is an on-demand READ -- a plain query, no stream.
  const insightsQuery = useAgentInsights(expertName);
  const insights = insightsQuery.data?.insights ?? [];
  const note = unattributedNote(insightsQuery.data?.unattributedCount ?? 0);

  if (isLoading) return <PageSkeleton variant="detail" />;
  if (!agent) {
    return (
      <div className="mx-auto w-full max-w-5xl rounded-xl border border-line bg-surface p-8 text-center text-body text-fg-2">
        No agent named "{routeName}".
        <div className="mt-2"><Link to="/agents" className={LINK}>Back to the roster</Link></div>
      </div>
    );
  }

  const profile = agent.profile;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <div className="space-y-3">
        <Link to="/agents" className="inline-flex items-center gap-1 min-h-6 coarse:min-h-11 text-cap text-fg-2 hover:text-fg transition-colors">
          <Icon icon={ArrowLeft} size="xs" /> Agents
        </Link>
        <div className="space-y-1">
          <h1 className="text-heading font-semibold font-mono text-fg break-words">{agent.name}</h1>
          <p className="text-body text-fg-2">{roleLineOf(profile?.body, undefined)}</p>
        </div>

        {/* Talk opens a new chat bound to this expert; the chat picks its own harness. */}
        <div data-testid="talk-panel" className="flex flex-wrap items-center gap-2">
          <span className="flex-1" />
          {wake && (
            <AgentWakeButton
              slug={wake.slug}
              state={wake.state}
              pending={wakeChange.isPending}
              onToggle={(action) => wakeChange.mutate({ slug: wake.slug, action })}
            />
          )}
          <Button
            variant="primary"
            icon={MessageSquare}
            data-testid="talk-button"
            aria-label={`Talk to ${agent.name}`}
            onClick={() => {
              // A NEW chat bound to this expert, in ONE event (LIBA-13):
              // `agent` alone retargeted whatever conversation was open.
              openNewChat(expertName);
            }}
          >
            Talk to expert
          </Button>
        </div>
      </div>

      <FindingsPanel findings={agent.findings} external={agent.external} />

      {agent.profileError && (
        <div role="alert" className="rounded-lg border border-err/30 px-3 py-2.5 text-body">
          <div className="flex items-center gap-2 font-semibold text-err">
            <Icon icon={AlertTriangle} size="sm" /> Expert profile could not be resolved
          </div>
          <p className="mt-1 text-fg-2">{agent.profileError.message}</p>
        </div>
      )}

      <Section testId="assignments-panel" title="Assignments" count={assignments.length}>
        {assignments.length > 0 ? (
          <>
            <ul className={`${PANEL} divide-y divide-line overflow-hidden`}>
              {(showAllAssignments ? assignments : assignments.slice(0, ASSIGNMENTS_PREVIEW)).map(t => <TaskRow key={t.name} task={t} />)}
            </ul>
            {!showAllAssignments && assignments.length > ASSIGNMENTS_PREVIEW && (
              <Button variant="ghost" size="sm" onClick={() => setShowAllAssignments(true)}>
                Show all {assignments.length}
              </Button>
            )}
          </>
        ) : (
          <div className={`${PANEL} ${NOTE} space-y-1`}>
            <p>No tasks assign this expert</p>
            <Link to="/tasks/new" className={LINK}>New task</Link>
          </div>
        )}
      </Section>

      <Section testId="crons-panel" title="Schedules" count={crons.length}>
        {scheduler?.enabled === false && (
          <div data-testid="scheduler-off-banner" className="flex items-start gap-2 rounded-lg border border-warn/30 px-3 py-2 text-body text-fg-2">
            <Icon icon={AlertTriangle} size="sm" className="mt-0.5 shrink-0 text-warn" />
            <span>
              <span className="font-medium text-warn">Cron scheduler is OFF</span> -- nothing below fires on a clock.
              Recurring tasks still re-arm to Pending on the supervisor sweep.
            </span>
          </div>
        )}
        {crons.length > 0 ? (
          <ul className={`${PANEL} divide-y divide-line overflow-hidden`}>
            {crons.map(t => <TaskRow key={t.name} task={t} showSchedule />)}
          </ul>
        ) : (
          <p className={`${PANEL} ${NOTE}`}>No schedules for this expert</p>
        )}
      </Section>

      {profile && profile.body.trim() && (
        <Section testId="body-panel" title="Instructions">
          <div className={`${PANEL} px-3 py-2 text-body`}>
            <MarkdownView>{profile.body}</MarkdownView>
          </div>
        </Section>
      )}

      {profile && (
        <Section testId="skills-panel" title="Skills" count={profile.skills.length}>
          {profile.skills.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {profile.skills.map(sk => <span key={sk} className={CHIP}>{sk}</span>)}
            </div>
          ) : (
            <p className={`${PANEL} ${NOTE}`}>No skills listed</p>
          )}
        </Section>
      )}

      {!agent.external && <OwnSkillsPanel name={expertName} />}

      <Section testId="learned-panel" title="Learned insights" count={insights.length}>
        <div className={PANEL}>
          {insightsQuery.isError && (
            <p className={`${NOTE} text-err`}>Could not read insights: {msgOf(insightsQuery.error)}</p>
          )}
          {insights.length > 0 ? (
            <ul className="divide-y divide-line">
              {insights.map(i => (
                <li key={i.id} className="px-3 py-2 space-y-0.5">
                  <div className="text-body text-fg">{i.title}</div>
                  <div className="text-cap text-fg-muted">
                    {i.type} &middot; <span className="font-mono tabular-nums">{i.date}</span> &middot; score <span className="font-mono tabular-nums">{i.score}</span> &middot; <span className="font-mono tabular-nums">{i.uses}</span> uses
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            !insightsQuery.isError && <p className={NOTE}>No insights attributed to this expert yet</p>
          )}
          {note && <p data-testid="unattributed-note" className={`${NOTE} border-t border-line text-cap`}>{note}</p>}
        </div>
      </Section>

    </div>
  );
}

/**
 * The agent's OWN skills (AGENTS/<slug>/skills/). The agent proposes one in its chat; only the
 * owner approves it here, or rejects it (which deletes the proposal). An approved skill is listed
 * in the agent's prompt, a proposed one never is.
 */
function OwnSkillsPanel({ name }: { name: string }) {
  const skillsQuery = useAgentSkills(name);
  const decide = useDecideAgentSkill(name);
  const skills = skillsQuery.data?.skills ?? [];
  return (
    <Section testId="own-skills-panel" title="Own skills" count={skills.length}>
      <div className={PANEL}>
        {skillsQuery.isError && <p className={`${NOTE} text-err`}>Could not read own skills: {msgOf(skillsQuery.error)}</p>}
        {skills.length > 0 ? (
          <ul className="divide-y divide-line">
            {skills.map(sk => (
              <li key={sk.name} data-testid={`own-skill-${sk.name}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-body font-medium text-fg break-all">{sk.name}</span>
                    <span className={CHIP}>{sk.status || 'invalid'}</span>
                  </div>
                  {sk.description && <div className="text-body text-fg-2">{sk.description}</div>}
                  <div className="text-cap text-fg-muted">
                    proposed <span className="font-mono tabular-nums">{sk.proposed || '?'}</span>
                    {sk.approved && <> &middot; approved <span className="font-mono tabular-nums">{sk.approved}</span></>}
                  </div>
                  {sk.problems.length > 0 && <div className="text-cap text-warn">{sk.problems.join('; ')}</div>}
                </div>
                {sk.status === 'proposed' && (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      aria-label={`Approve skill ${sk.name}`}
                      disabled={decide.isPending || sk.problems.length > 0}
                      onClick={() => decide.mutate({ skill: sk.name, decision: 'approve' })}
                    >
                      Approve
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={`Reject skill ${sk.name}`}
                      disabled={decide.isPending}
                      onClick={() => decide.mutate({ skill: sk.name, decision: 'reject' })}
                    >
                      Reject
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          !skillsQuery.isError && <p className={NOTE}>No own skills yet. The agent proposes one after repeating a workflow 2-3 times.</p>
        )}
      </div>
    </Section>
  );
}

/** The pack's validator findings, same wording as the Agents page: errors red, warnings amber. */
function FindingsPanel({ findings, external }: { findings: AgentFinding[]; external: boolean }) {
  if (external) {
    return <p data-testid="external-note" className="text-body text-fg-2">External agent: read-only here.</p>;
  }
  if (findings.length === 0) return null;
  return (
    <ul data-testid="findings-panel" aria-label="Findings" className="space-y-1">
      {findings.map((f, i) => (
        <li
          key={i}
          className={`flex items-start gap-2 rounded-lg border px-3 py-1.5 text-body ${f.level === 'error' ? 'text-err border-err/30' : 'text-warn border-warn/30'}`}
        >
          <Icon icon={AlertTriangle} size="sm" className="mt-0.5 shrink-0" />
          <span><span className="font-mono font-semibold">{f.level}: {f.where}</span> - {f.message}</span>
        </li>
      ))}
    </ul>
  );
}

function TaskRow({ task, showSchedule }: { task: TaskSummary; showSchedule?: boolean }) {
  const name = task.title || getDisplayName(task.name);
  return (
    <li className="flex items-center gap-3 px-3 min-h-11 hover:bg-surface-2 transition-colors">
      <Icon icon={showSchedule ? CalendarClock : ListTodo} size="sm" className="shrink-0 text-fg-muted" />
      {/* Block-level so the whole row width is the target. The name identifies
          the row, so it carries a title. */}
      <Link
        to={getTaskLink(task.name)}
        title={name}
        className="flex min-w-0 flex-1 flex-col justify-center py-1.5 coarse:min-h-11"
      >
        <span className="truncate text-body font-medium text-fg">{name}</span>
        {/* Two truncating children, so a long schedule clips inside its own box
            instead of overflowing the row as an inline run. */}
        <span className="flex min-w-0 gap-1 text-cap text-fg-muted">
          <span className="truncate shrink-0 max-w-[50%]">{task.project}</span>
          {showSchedule && task.schedule && (
            <span className="truncate min-w-0">&middot; <span className="font-mono text-fg-2">{task.schedule}</span></span>
          )}
        </span>
      </Link>
      <StatusBadge status={task.status} />
    </li>
  );
}
