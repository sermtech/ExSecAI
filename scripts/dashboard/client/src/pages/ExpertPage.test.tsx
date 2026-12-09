// @vitest-environment jsdom
/**
 * The Expert Page: header, findings, Assignments, Crons, Instructions, Skills,
 * Learned. Every panel is a filter over data that already exists, so what is
 * worth pinning is what the page SAYS -- the two distinct empty states, the
 * scheduler-off banner (the live root ships `{"enabled": false}`, so a cron list
 * with no banner would advertise schedules nothing fires), the pack findings,
 * and the error card that must appear instead of a blank page.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ExpertPage from './ExpertPage';
import { OPEN_CHAT_PANEL_EVENT } from '../lib/chat-open';
import type { Agent, AgentFinding, AgentInsights, AgentSkill, TaskSummary, WakeAgentState } from '../lib/types';

const LEGACY: Agent = {
  name: 'admin-assistant',
  content: '',
  source: 'app',
  editable: true,
  external: false,
  findings: [],
  profile: {
    name: 'admin-assistant',
    body: '# Agent: Admin Assistant\n\n## Persona\nYou are an administrative assistant.\nSecond line must not show.\n',
    frontmatter: {},
    skills: [],
  },
  profileError: null,
};

const finding = (level: AgentFinding['level'], where: string, message: string): AgentFinding =>
  ({ level, file: 'agent.md', where, message });

const task = (over: Partial<TaskSummary>): TaskSummary => ({
  name: 'GENERAL/plain.md',
  project: 'GENERAL',
  status: 'Pending',
  priority: 'Medium',
  ...over,
});

const TASKS: TaskSummary[] = [
  task({ name: 'GENERAL/mine-plain.md', agent: 'admin-assistant' }),
  task({ name: 'GENERAL/mine-cron.md', agent: 'admin-assistant', schedule: 'daily 07:00' }),
  task({ name: 'SELF/theirs-cron.md', agent: 'SELF', schedule: 'every 60 Minutes' }),
  task({ name: 'GENERAL/unassigned.md' }),
];

type Q<T> = { data: T | undefined; isLoading: boolean; isError: boolean; error?: Error };

const query = <T,>(data: T | undefined, over: Partial<Q<T>> = {}): Q<T> =>
  ({ data, isLoading: false, isError: false, ...over });

const INSIGHTS: AgentInsights = { agent: 'admin-assistant', insights: [], unattributedCount: 334, totalCount: 334 };

let agentResult: { data: Agent | undefined; isLoading: boolean; isError: boolean };
let taskResult: TaskSummary[];
let schedulerEnabled: boolean | undefined;
let insightsResult: Q<AgentInsights>;
let skillsResult: Q<{ agent: string; skills: AgentSkill[] }>;
let wakeResult: WakeAgentState[] | undefined;
const wakeMutate = vi.hoisted(() => vi.fn());
const decide = vi.hoisted(() => ({ mutate: vi.fn(), pending: false }));

const pageTitle = vi.hoisted(() => vi.fn());
vi.mock('../hooks/usePageTitle', () => ({ usePageTitle: pageTitle }));
vi.mock('../hooks/useAgents', () => ({
  useAgent: () => agentResult,
  useAgentInsights: () => insightsResult,
  useAgentSkills: () => skillsResult,
  useDecideAgentSkill: () => ({ mutate: decide.mutate, isPending: decide.pending }),
}));
vi.mock('../hooks/useAgentWake', () => ({
  useWakeState: () => ({ data: wakeResult }),
  useWakeChange: () => ({ mutate: wakeMutate, isPending: false }),
  wakeActionFor: (s: string) => (s === 'running' ? 'pause' : 'play'),
}));
vi.mock('../hooks/useTasks', () => ({ useTasks: () => ({ data: taskResult }) }));
vi.mock('../hooks/useEvents', () => ({
  useSchedulerStatus: () => ({ data: schedulerEnabled === undefined ? undefined : { enabled: schedulerEnabled, jobs: [] } }),
}));

const withAgent = (over: Partial<Agent>) => ({ data: { ...LEGACY, ...over }, isLoading: false, isError: false });

beforeEach(() => {
  agentResult = { data: LEGACY, isLoading: false, isError: false };
  taskResult = TASKS;
  schedulerEnabled = true;
  insightsResult = query(INSIGHTS);
  skillsResult = query({ agent: 'admin-assistant', skills: [] });
  decide.mutate.mockClear();
  wakeResult = [];
  wakeMutate.mockClear();
  decide.pending = false;
});
afterEach(cleanup);

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/agents/admin-assistant']}>
      <Routes><Route path="/agents/:name" element={<ExpertPage />} /></Routes>
    </MemoryRouter>,
  );

describe('ExpertPage header', () => {
  it('renders the name and the first real body line, with no harness or model badge', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'admin-assistant' })).toBeTruthy();
    // The one-liner is the first body line under the headings; the body also
    // renders in the Instructions panel, so more than one match is expected.
    expect(screen.getAllByText(/You are an administrative assistant\./).length).toBeGreaterThan(0);
    expect(screen.queryByTitle('Harness / model')).toBeNull();
  });

  it('renders the error card with the server message instead of a blank page', () => {
    agentResult = withAgent({ profile: null, profileError: { field: null, message: 'no frontmatter: agent.md must start with a --- block' } });
    renderPage();
    expect(screen.getByRole('heading', { name: 'admin-assistant' })).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Expert profile could not be resolved');
    expect(alert.textContent).toContain('no frontmatter');
    expect(screen.queryByTestId('body-panel')).toBeNull();
  });
});

describe('ExpertPage findings', () => {
  it('draws nothing for a clean agent', () => {
    renderPage();
    expect(screen.queryByTestId('findings-panel')).toBeNull();
    expect(screen.queryByTestId('external-note')).toBeNull();
  });

  it('lists errors in red and warnings in amber with where and message', () => {
    agentResult = withAgent({ findings: [finding('error', 'color', 'color needs a value'), finding('warning', 'skills', 'not installed: x')] });
    renderPage();
    const items = screen.getByTestId('findings-panel').querySelectorAll('li');
    expect(items).toHaveLength(2);
    expect(items[0].className).toMatch(/text-err/);
    expect(items[0].textContent).toContain('error: color - color needs a value');
    expect(items[1].className).toMatch(/text-warn/);
    expect(items[1].textContent).toContain('skills');
  });

  it('labels an external agent read-only', () => {
    agentResult = withAgent({ external: true, editable: false, source: 'claude' });
    renderPage();
    expect(screen.getByTestId('external-note').textContent).toMatch(/External.*read-only/);
  });
});

describe('ExpertPage body and skills', () => {
  it('shows the pack body and its skills', () => {
    agentResult = withAgent({ profile: { ...LEGACY.profile!, skills: ['smart-crawler', 'telegram'] } });
    renderPage();
    expect(screen.getByTestId('body-panel').textContent).toContain('Persona');
    const skills = screen.getByTestId('skills-panel');
    expect(skills.textContent).toContain('smart-crawler');
    expect(skills.textContent).toContain('telegram');
  });

  it('says when no skills are listed', () => {
    renderPage();
    expect(screen.getByTestId('skills-panel').textContent).toContain('No skills listed');
  });
});

describe('ExpertPage assignments', () => {
  it('lists exactly the tasks assigning this expert', () => {
    renderPage();
    const panel = screen.getByTestId('assignments-panel');
    expect(panel.textContent).toContain('mine-plain');
    expect(panel.textContent).toContain('mine-cron');
    expect(panel.textContent).not.toContain('theirs-cron');
    expect(panel.textContent).not.toContain('unassigned');
  });

  it('shows its own empty state with a link to create a task', () => {
    taskResult = [task({ name: 'GENERAL/unassigned.md' })];
    renderPage();
    expect(screen.getByText('No tasks assign this expert')).toBeTruthy();
    expect(screen.getByRole('link', { name: /new task/i }).getAttribute('href')).toBe('/tasks/new');
  });
});

describe('ExpertPage crons', () => {
  it('lists only the schedule-bearing tasks of this expert', () => {
    renderPage();
    const panel = screen.getByTestId('crons-panel');
    expect(panel.textContent).toContain('mine-cron');
    expect(panel.textContent).toContain('daily 07:00');
    expect(panel.textContent).not.toContain('mine-plain');
    expect(panel.textContent).not.toContain('theirs-cron');
  });

  it('has an empty state distinct from the assignments one', () => {
    taskResult = [task({ name: 'GENERAL/mine-plain.md', agent: 'admin-assistant' })];
    renderPage();
    expect(screen.getByText('No schedules for this expert')).toBeTruthy();
    expect(screen.queryByText('No tasks assign this expert')).toBeNull();
  });

  it('warns that the cron scheduler is off and that the sweep still re-arms', () => {
    schedulerEnabled = false;
    renderPage();
    const banner = screen.getByTestId('scheduler-off-banner');
    expect(banner.textContent).toContain('Cron scheduler is OFF');
    expect(banner.textContent).toContain('supervisor');
  });

  it('draws no banner while the scheduler is on, or before its status is known', () => {
    renderPage();
    expect(screen.queryByTestId('scheduler-off-banner')).toBeNull();
    cleanup();
    schedulerEnabled = undefined;
    renderPage();
    expect(screen.queryByTestId('scheduler-off-banner')).toBeNull();
  });
});

describe('ExpertPage learned', () => {
  it('lists the insights the server attributed to this expert', () => {
    insightsResult = query({
      agent: 'admin-assistant',
      insights: [{ id: 'i1', date: '2026-08-10', context: 'task run', agent: 'admin-assistant', score: 3, uses: 2, type: 'Pattern', title: 'Batch the reads' }],
      unattributedCount: 0,
      totalCount: 1,
    });
    renderPage();
    const panel = screen.getByTestId('learned-panel');
    expect(panel.textContent).toContain('Batch the reads');
    expect(panel.textContent).toContain('Pattern');
  });

  it('always states how many insights predate attribution', () => {
    // The live day-one shape: nothing attributed, 334 unattributed. An empty
    // list with no explanation would claim this expert has learned nothing.
    renderPage();
    expect(screen.getByTestId('learned-panel').textContent).toContain('334 insights predate attribution');
  });

  it('says nothing about unattributed insights when there are none', () => {
    insightsResult = query({ agent: 'admin-assistant', insights: [], unattributedCount: 0, totalCount: 0 });
    renderPage();
    expect(screen.getByTestId('learned-panel').textContent).not.toContain('predate attribution');
  });

  it('reports a failed insights read instead of showing an empty panel', () => {
    insightsResult = query<AgentInsights>(undefined, { isError: true, error: new Error('500: nope') });
    renderPage();
    const panel = screen.getByTestId('learned-panel');
    expect(panel.textContent).toContain('Could not read');
    expect(panel.textContent).toContain('500: nope');
  });
});

describe('ExpertPage talk', () => {
  it('opens a NEW chat and then binds this expert to it -- never the open conversation', () => {
    // LIBA-13: it used to send only `set_agent`, which retargeted whatever
    // chat was open (another conversation). Now ONE event: the new-chat intent
    // carries the agent, and the panel creates the chat and then binds it
    // (ChatPanel.test.tsx proves that order).
    const seen: CustomEvent[] = [];
    const onOpen = (e: Event) => seen.push(e as CustomEvent);
    window.addEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);
    renderPage();
    fireEvent.click(screen.getByTestId('talk-button'));
    window.removeEventListener(OPEN_CHAT_PANEL_EVENT, onOpen);

    expect(seen.map((e) => e.detail)).toEqual([{ intent: 'new', agent: 'admin-assistant' }]);
  });

  it('says nothing about a harness: the chat picks its own', () => {
    renderPage();
    expect(screen.getByTestId('talk-panel').textContent).not.toMatch(/harness|Pi chat|Claude Code/i);
  });
});

describe('ExpertPage layout (LIBA-25)', () => {
  it('titles the page with the agent name', () => {
    renderPage();
    expect(pageTitle).toHaveBeenCalledWith('admin-assistant');
  });

  it('shows the first 8 assignments and a Show all control for the rest', () => {
    taskResult = Array.from({ length: 11 }, (_, i) => task({ name: `GENERAL/t${i}.md`, agent: 'admin-assistant' }));
    renderPage();
    const panel = screen.getByTestId('assignments-panel');
    expect(panel.querySelectorAll('li')).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 11' }));
    expect(panel.querySelectorAll('li')).toHaveLength(11);
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  it('draws no Show all control at 8 or fewer', () => {
    renderPage();
    expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull();
  });

  it('draws no domain, Context or Mission Control panel', () => {
    renderPage();
    expect(screen.queryByTestId('context-panel')).toBeNull();
    expect(screen.queryByTestId('mission-control-panel')).toBeNull();
    expect(screen.queryByText(/Mission Control|domain/i)).toBeNull();
  });
});

describe('ExpertPage own skills', () => {
  const skill = (over: Partial<AgentSkill>): AgentSkill =>
    ({ name: 'weekly-digest', description: 'Build the weekly digest.', status: 'proposed', proposed: '2026-11-10', approved: '', problems: [], ...over });
  const withSkills = (skills: AgentSkill[]) => { skillsResult = query({ agent: 'admin-assistant', skills }); };

  it('says there are none when the agent has proposed nothing', () => {
    renderPage();
    expect(screen.getByTestId('own-skills-panel').textContent).toContain('No own skills yet');
  });

  it('lists each skill with its status and dates; only a proposed one has Approve and Reject', () => {
    withSkills([skill({}), skill({ name: 'old-one', status: 'approved', approved: '2026-11-11', description: 'Already in use.' })]);
    renderPage();
    const proposed = screen.getByTestId('own-skill-weekly-digest');
    expect(proposed.textContent).toContain('proposed');
    expect(proposed.textContent).toContain('Build the weekly digest.');
    expect(proposed.textContent).toContain('2026-11-10');
    expect(screen.getByRole('button', { name: 'Approve skill weekly-digest' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject skill weekly-digest' })).toBeTruthy();
    const approved = screen.getByTestId('own-skill-old-one');
    expect(approved.textContent).toContain('approved');
    expect(approved.textContent).toContain('2026-11-11');
    expect(approved.querySelectorAll('button')).toHaveLength(0);
  });

  it('Approve and Reject send the owner decision for that skill', () => {
    withSkills([skill({}), skill({ name: 'second' })]);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Approve skill weekly-digest' }));
    expect(decide.mutate).toHaveBeenLastCalledWith({ skill: 'weekly-digest', decision: 'approve' });
    fireEvent.click(screen.getByRole('button', { name: 'Reject skill second' }));
    expect(decide.mutate).toHaveBeenLastCalledWith({ skill: 'second', decision: 'reject' });
  });

  it('a skill with problems shows them and cannot be approved, only rejected; the buttons keep a 44px touch target', () => {
    withSkills([skill({ problems: ['description is empty'] })]);
    renderPage();
    expect(screen.getByTestId('own-skill-weekly-digest').textContent).toContain('description is empty');
    expect((screen.getByRole('button', { name: 'Approve skill weekly-digest' }) as HTMLButtonElement).disabled).toBe(true);
    const reject = screen.getByRole('button', { name: 'Reject skill weekly-digest' }) as HTMLButtonElement;
    expect(reject.disabled).toBe(false);
    expect(reject.className).toMatch(/coarse:min-h-11/);
  });

  it('a failed read says so instead of showing an empty list', () => {
    skillsResult = query<{ agent: string; skills: AgentSkill[] }>(undefined, { isError: true, error: new Error('boom') });
    renderPage();
    expect(screen.getByTestId('own-skills-panel').textContent).toContain('Could not read own skills: boom');
  });

  it('an external agent has no own-skills panel', () => {
    agentResult = withAgent({ external: true });
    renderPage();
    expect(screen.queryByTestId('own-skills-panel')).toBeNull();
  });
});

describe('ExpertPage wake-ups', () => {
  it('shows nothing for an agent with no wake-ups', () => {
    renderPage();
    expect(screen.queryByRole('button', { name: /wake-ups for/ })).toBeNull();
  });

  it('a running agent offers Pause, and a paused or partly paused one offers Play', () => {
    const state = (s: WakeAgentState['state']): WakeAgentState[] => [{ slug: 'admin-assistant', state: s, tasks: [] }];
    wakeResult = state('running');
    const first = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Pause wake-ups for admin-assistant' }));
    expect(wakeMutate).toHaveBeenLastCalledWith({ slug: 'admin-assistant', action: 'pause' });
    first.unmount();
    for (const s of ['paused', 'mixed'] as const) {
      wakeResult = state(s);
      const r = renderPage();
      fireEvent.click(screen.getByRole('button', { name: 'Play wake-ups for admin-assistant' }));
      expect(wakeMutate).toHaveBeenLastCalledWith({ slug: 'admin-assistant', action: 'play' });
      r.unmount();
    }
  });
});
