// @vitest-environment jsdom
/**
 * The Agents page's card (phase 3 of the left-panel plan; it was a roster row).
 *
 * The card has ONE destination: the expert page. A global agent is keyed by its catalog id
 * (`<source>:<name>`), which is what `GET /api/agents/:name` matches on -- navigating to the bare
 * name would 404 for every plugin agent. An app agent's "..." is the navigator's agent menu (the
 * page opens it); a read-only agent keeps the plain View .md / Download menu.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import AgentCard from './AgentCard';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';
import type { AgentSummary, WakeAgentState } from '../lib/types';

// The read-only menu is a DropdownMenu, which springs open through lib/motion --
// and motion reads `prefers-reduced-motion` live, which jsdom cannot answer.
installMatchMedia();

const AGENT: AgentSummary = {
  name: 'admin-assistant',
  id: 'admin-assistant',
  fileName: 'admin-assistant',
  role: 'You are an administrative assistant.',
  source: 'app',
  editable: true,
  external: false,
  findings: [],
};

const GLOBAL_AGENT: AgentSummary = {
  ...AGENT,
  name: 'verifier',
  id: 'agent-sdk-dev:verifier',
  source: 'agent-sdk-dev',
  editable: false,
  external: true,
};

function Location() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

type Props = React.ComponentProps<typeof AgentCard>;
const BASE: Omit<Props, 'agent'> = { kind: null, color: null, needsMe: false, lastRun: 'never ran on its own', nextWake: 'none: runs only when you chat' };
const cardOf = (agent: AgentSummary, props: Partial<Props> = {}) => (
  <MemoryRouter>
    <AgentCard agent={agent} {...BASE} {...props} />
    <Location />
  </MemoryRouter>
);
const renderCard = (agent: AgentSummary, props: Partial<Props> = {}) => render(cardOf(agent, props));

const cardBody = (agent: AgentSummary) => screen.getByText(agent.role.split('\n')[0]);
const WAKE = (state: WakeAgentState['state']): WakeAgentState => ({ slug: 'admin-assistant', state, tasks: [] });

afterEach(cleanup);

describe('AgentCard navigation', () => {
  it('navigates to the expert page when the card body is clicked', () => {
    renderCard(AGENT);
    fireEvent.click(cardBody(AGENT));
    expect(screen.getByTestId('location').textContent).toBe('/agents/admin-assistant');
  });

  it('navigates a global agent by its catalog id', () => {
    renderCard(GLOBAL_AGENT);
    fireEvent.click(cardBody(GLOBAL_AGENT));
    // Encoded exactly as the anchor is: the colon must survive the trip as %3A.
    expect(screen.getByTestId('location').textContent).toBe('/agents/agent-sdk-dev%3Averifier');
  });

  it('keeps the name as an anchor to the same destination', () => {
    renderCard(AGENT);
    expect(screen.getByRole('link', { name: 'admin-assistant' }).getAttribute('href')).toBe('/agents/admin-assistant');
  });

  it('keeps the global anchor encoded for the id route', () => {
    renderCard(GLOBAL_AGENT);
    expect(screen.getByRole('link', { name: 'verifier' }).getAttribute('href')).toBe('/agents/agent-sdk-dev%3Averifier');
  });
});

describe('AgentCard content', () => {
  it('shows the kind badge and the initials', () => {
    renderCard(AGENT, { kind: 'owner' });
    expect(screen.getByTestId('kind-badge').textContent).toBe('owner');
    expect(screen.getByText('AA')).toBeTruthy();
  });

  it('draws no kind badge when the kind is unknown', () => {
    renderCard(AGENT);
    expect(screen.queryByTestId('kind-badge')).toBeNull();
  });

  it('tints the icon with the pack colour', () => {
    renderCard(AGENT, { color: '#336699' });
    expect(screen.getByText('AA').getAttribute('style')).toContain('rgb(51, 102, 153)');
  });

  it('clamps the description to two lines', () => {
    renderCard(AGENT);
    expect(cardBody(AGENT).className).toMatch(/line-clamp-2/);
  });

  it('shows last run and next wake', () => {
    renderCard(AGENT, { lastRun: '3h ago', nextWake: 'In 2h 5m' });
    expect(screen.getByText('3h ago')).toBeTruthy();
    expect(screen.getByText('In 2h 5m')).toBeTruthy();
  });

  it('shows the Running now badge only while a Run now is queued or running', () => {
    renderCard(AGENT);
    expect(screen.queryByText('Running now')).toBeNull();
    cleanup();
    renderCard(AGENT, { runningNow: true });
    expect(screen.getByText('Running now')).toBeTruthy();
  });

  it('shows the Needs me badge only when asked', () => {
    renderCard(AGENT);
    expect(screen.queryByText('Needs me')).toBeNull();
    cleanup();
    renderCard(AGENT, { needsMe: true });
    expect(screen.getByText('Needs me')).toBeTruthy();
  });
});

describe('AgentCard wake-ups', () => {
  it('has no Pause / Play without wake tasks, and says so', () => {
    renderCard(AGENT, { onWakeToggle: vi.fn() });
    expect(screen.queryByRole('button', { name: /wake-ups for/ })).toBeNull();
    expect(screen.getByText('No wake-ups')).toBeTruthy();
  });

  it('Pause on a running agent, Play on a paused one, without navigating', () => {
    const onWakeToggle = vi.fn();
    renderCard(AGENT, { wake: WAKE('running'), onWakeToggle });
    fireEvent.click(screen.getByRole('button', { name: 'Pause wake-ups for admin-assistant' }));
    expect(onWakeToggle).toHaveBeenCalledWith('admin-assistant', 'pause');
    expect(screen.getByTestId('location').textContent).toBe('/');
    cleanup();
    renderCard(AGENT, { wake: WAKE('paused'), onWakeToggle });
    expect(screen.getByRole('button', { name: 'Play wake-ups for admin-assistant' })).toBeTruthy();
  });
});

describe('AgentCard "..." menu', () => {
  it('hands the agent and the trigger to the page for an app agent, without navigating', () => {
    const onMenu = vi.fn();
    renderCard(AGENT, { onMenu });
    const trigger = screen.getByRole('button', { name: 'More actions for admin-assistant' });
    fireEvent.click(trigger);
    expect(onMenu).toHaveBeenCalledWith(AGENT, trigger);
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('gives a global agent View .md and Download, never Delete', async () => {
    const onViewMd = vi.fn();
    const onDownload = vi.fn();
    renderCard(GLOBAL_AGENT, { onMenu: vi.fn(), onViewMd, onDownload });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for verifier' }));
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent?.trim());
    expect(items).toEqual(['View .md', 'Download']);
    fireEvent.click(screen.getByRole('menuitem', { name: /Download/ }));
    expect(onDownload).toHaveBeenCalledWith('agent-sdk-dev:verifier');
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('keeps the primary action (the name link) outside the menu, with the full name as title', () => {
    renderCard(AGENT, { onMenu: vi.fn() });
    const link = screen.getByRole('link', { name: 'admin-assistant' });
    expect(link.getAttribute('title')).toBe('admin-assistant');
    expect(link.closest('[role="menu"]')).toBeNull();
  });
});

describe('AgentCard calm card', () => {
  it('shows a global agent source as plain muted text, not a filled badge', () => {
    renderCard(GLOBAL_AGENT);
    const source = screen.getByText('agent-sdk-dev');
    expect(source.className).toMatch(/text-fg-muted/);
    expect(source.className).not.toMatch(/bg-/);
  });
});

describe('AgentCard findings', () => {
  const finding = (level: 'error' | 'warning', message: string) => ({ level, file: 'agent.md', where: 'color', message });

  it('draws nothing for a clean agent', () => {
    renderCard(AGENT);
    expect(screen.queryByTestId('finding-error')).toBeNull();
    expect(screen.queryByTestId('finding-warning')).toBeNull();
  });

  it('shows the first error message in red, ahead of any warning', () => {
    renderCard({ ...AGENT, findings: [finding('warning', 'not installed: x'), finding('error', 'color needs a value'), finding('error', 'second')] });
    const mark = screen.getByTestId('finding-error');
    expect(mark.textContent).toBe('color needs a value');
    expect(mark.parentElement?.className).toMatch(/text-err/);
    expect(screen.queryByTestId('finding-warning')).toBeNull();
  });

  it('shows an amber mark for warnings only', () => {
    renderCard({ ...AGENT, findings: [finding('warning', 'not installed: x')] });
    expect(screen.getByTestId('finding-warning').parentElement?.className).toMatch(/text-warn/);
    expect(screen.queryByTestId('finding-error')).toBeNull();
  });

  it('labels an external agent', () => {
    renderCard(GLOBAL_AGENT);
    expect(screen.getByText(/external, read-only/)).toBeTruthy();
  });
});

// A React memo comparator must name every field the card renders: each change below must reach the screen.
describe('AgentCard memo comparator', () => {
  const rerenderWith = (first: Partial<Props>, next: Partial<Props>, agent: AgentSummary = AGENT) => {
    const view = renderCard(agent, first);
    view.rerender(cardOf(agent, next));
    return within(view.container);
  };

  it.each([
    ['needsMe', {}, { needsMe: true }, () => screen.getByText('Needs me')],
    ['runningNow', {}, { runningNow: true }, () => screen.getByText('Running now')],
    ['kind', {}, { kind: 'system' as const }, () => screen.getByTestId('kind-badge')],
    ['color', {}, { color: '#112233' }, () => screen.getByText('AA').getAttribute('style')?.includes('rgb(17, 34, 51)') || null],
    ['lastRun', {}, { lastRun: '9h ago' }, () => screen.getByText('9h ago')],
    ['nextWake', {}, { nextWake: 'In 1h 0m' }, () => screen.getByText('In 1h 0m')],
    ['wake state', { wake: WAKE('running'), onWakeToggle: vi.fn() }, { wake: WAKE('paused'), onWakeToggle: vi.fn() }, () => screen.getByRole('button', { name: /Play wake-ups/ })],
    ['highlighted', {}, { highlighted: true }, () => document.querySelector('[data-highlighted="true"]')],
  ])('a changed %s is drawn', (_name, first, next, probe) => {
    rerenderWith(first as Partial<Props>, next as Partial<Props>);
    expect(probe()).toBeTruthy();
  });

  it('a changed description and a new finding are drawn', () => {
    const view = renderCard(AGENT);
    view.rerender(cardOf({ ...AGENT, role: 'New role', findings: [{ level: 'warning', file: 'agent.md', where: 'x', message: 'm' }] }));
    expect(screen.getByText('New role')).toBeTruthy();
    expect(screen.getByTestId('finding-warning')).toBeTruthy();
  });
});
