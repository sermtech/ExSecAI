// @vitest-environment jsdom
/**
 * Chat capability cards against the FROZEN contract
 * (docs/plans/2026-09-28-chat-capabilities.md 6.2-6.7), with the server faked at
 * `fetch` and the stream hub faked at its context seam. Every state a card
 * record can be in is drawn from what `GET /cards/:id` answers -- the card never
 * trusts its own mutation's response.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import CapabilityCard from './CapabilityCard';
import { StreamHubContext } from '../../../contexts/stream-hub-context-value';
import type { StreamHubClient } from '../../../lib/stream-hub-client';
import type { CardRef } from '../../../lib/agent-activity-types';
import type { CardRecord, JobSnapshot } from '../../../lib/types';
import {
  START_RECORDING_EVENT, OPEN_LIVE_ASSIST_EVENT,
  type StartRecordingDetail, type OpenLiveAssistDetail,
} from '../../../lib/capability-client-actions';

// --- fake server -------------------------------------------------------------

interface Call { method: string; url: string; body: unknown }
let calls: Call[] = [];
let cards: Record<string, CardRecord> = {};
/** Per-route overrides: `${METHOD} ${path}` -> handler returning [status, body]. */
let routes: Record<string, (body: unknown) => [number, unknown]> = {};

function record(over: Partial<CardRecord> & { id: string }): CardRecord {
  return {
    v: 1, capability: 'council', action: 'start', kind: 'confirm', state: 'pending',
    title: 'Move to HQ?', params: {}, createdAt: 1790575200000, updatedAt: 1790575200000,
    ...over,
  };
}

function installFetch() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const key = `${method} ${url}`;
    let status = 200;
    let payload: unknown;
    if (routes[key]) {
      [status, payload] = routes[key](body);
    } else {
      const m = url.match(/^\/api\/capabilities\/cards\/([^/]+)$/);
      if (method === 'GET' && m && cards[decodeURIComponent(m[1])]) payload = cards[decodeURIComponent(m[1])];
      else { status = 404; payload = { error: `no fake route ${key}` }; }
    }
    return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
  }));
}

// --- fake hub ----------------------------------------------------------------

let hubHandlers: Map<string, (snapshot: unknown) => void>;
function makeHub(): StreamHubClient {
  hubHandlers = new Map();
  return {
    subscribe: (topic: string, handler: (snapshot: unknown) => void) => {
      hubHandlers.set(topic, handler);
      return () => hubHandlers.delete(topic);
    },
    isConnected: () => true,
    onStatusChange: () => () => {},
  } as unknown as StreamHubClient;
}

function renderCard(card: CardRef) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const hub = makeHub();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <StreamHubContext.Provider value={hub}>
        <MemoryRouter>{children}</MemoryRouter>
      </StreamHubContext.Provider>
    </QueryClientProvider>
  );
  return render(<CapabilityCard card={card} />, { wrapper });
}

const ref = (id: string, kind: CardRef['kind'] = 'confirm', capability = 'council'): CardRef =>
  ({ v: 1, id, capability, kind, title: 'Move to HQ?' });

function snapshot(over: Partial<JobSnapshot> = {}): JobSnapshot {
  return {
    capability: 'council', id: 'c-123', title: 'Move to HQ?', status: 'working',
    startedAt: new Date(Date.now() - 65_000).toISOString(),
    progress: { done: 2, total: 5, label: 'Round' },
    feed: [{ who: 'Skeptic', text: 'Heat is a real cost.' }, { who: 'Optimist', text: 'Taxes are lower.' }],
    page: '/councils/c-123',
    controls: [{ action: 'stop', label: 'Stop', risk: 'write' }, { action: 'continue', label: 'Continue', risk: 'spend' }],
    ...over,
  };
}

beforeEach(() => {
  calls = [];
  cards = {};
  routes = {};
  installFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CapabilityCard: confirm', () => {
  it('pending shows the title, the describe line, Confirm and Cancel -- and no job', async () => {
    cards['card-1'] = record({ id: 'card-1', describe: 'Three seats deliberate on moving to the new HQ' });
    renderCard(ref('card-1'));
    await screen.findByText('Three seats deliberate on moving to the new HQ');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    // Nothing runs until the tap: no job subscription exists for a pending confirm.
    expect(screen.queryByTestId('job-card')).toBeNull();
    expect(hubHandlers.size).toBe(0);
  });

  it('Confirm POSTs confirm, re-reads the card, and becomes the live job card', async () => {
    cards['card-1'] = record({ id: 'card-1' });
    routes['POST /api/capabilities/cards/card-1/confirm'] = () => {
      cards['card-1'] = record({ id: 'card-1', kind: 'job', state: 'running', jobId: 'c-123' });
      return [200, { ok: true }];
    };
    renderCard(ref('card-1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await screen.findByTestId('job-card');
    expect(calls.some((c) => c.method === 'POST' && c.url === '/api/capabilities/cards/card-1/confirm')).toBe(true);
    expect(hubHandlers.has('capability-job:council/c-123')).toBe(true);
  });

  it('Cancel POSTs cancel and shows the muted final line', async () => {
    cards['card-1'] = record({ id: 'card-1' });
    routes['POST /api/capabilities/cards/card-1/cancel'] = () => {
      cards['card-1'] = record({ id: 'card-1', state: 'canceled' });
      return [200, { ok: true }];
    };
    renderCard(ref('card-1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    const final = await screen.findByTestId('capability-card-final');
    expect(final.textContent).toContain('Canceled');
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });

  it('a 409 on Confirm (expired meanwhile) re-reads the card and shows it expired', async () => {
    cards['card-1'] = record({ id: 'card-1' });
    routes['POST /api/capabilities/cards/card-1/confirm'] = () => {
      cards['card-1'] = record({ id: 'card-1', state: 'expired' });
      return [409, { error: 'card is not pending (expired)' }];
    };
    renderCard(ref('card-1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    const final = await screen.findByTestId('capability-card-final');
    expect(final.textContent).toContain('Expired before it was confirmed');
  });

  it('expired and failed render a final line with the reason, never buttons', async () => {
    cards['card-e'] = record({ id: 'card-e', state: 'expired' });
    cards['card-f'] = record({ id: 'card-f', state: 'failed', error: 'council route answered 500' });
    renderCard(ref('card-e'));
    renderCard(ref('card-f'));
    await waitFor(() => expect(screen.getAllByTestId('capability-card-final')).toHaveLength(2));
    const text = screen.getAllByTestId('capability-card-final').map((l) => l.textContent).join(' | ');
    expect(text).toContain('Expired before it was confirmed');
    expect(text).toContain('council route answered 500');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a card the server cannot find says so instead of drawing nothing', async () => {
    renderCard(ref('card-missing'));
    const err = await screen.findByTestId('capability-card-error');
    expect(err.textContent).toContain('card unavailable');
  });
});

describe('CapabilityCard: client actions (window-event contract)', () => {
  it('Start recording asks the shell, then reports the capture id with started', async () => {
    cards['card-r'] = record({ id: 'card-r', capability: 'recording', kind: 'client_action', title: 'Record', clientAction: { type: 'start_recording', label: 'Start recording' } });
    routes['POST /api/capabilities/cards/card-r/started'] = () => {
      cards['card-r'] = record({ id: 'card-r', capability: 'recording', kind: 'job', state: 'running', jobId: 'cap-9', title: 'Record' });
      return [200, { ok: true }];
    };
    const shell = vi.fn((e: Event) => {
      const detail = (e as CustomEvent<StartRecordingDetail>).detail;
      detail.handled = true;
      detail.reply({ captureId: 'cap-9' });
    });
    window.addEventListener(START_RECORDING_EVENT, shell);
    try {
      renderCard(ref('card-r', 'client_action', 'recording'));
      fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
      await screen.findByTestId('job-card');
      expect(shell).toHaveBeenCalledTimes(1);
      const started = calls.filter((c) => c.url === '/api/capabilities/cards/card-r/started');
      expect(started).toEqual([{ method: 'POST', url: '/api/capabilities/cards/card-r/started', body: { jobId: 'cap-9' } }]);
      expect(hubHandlers.has('capability-job:recording/cap-9')).toBe(true);
    } finally {
      window.removeEventListener(START_RECORDING_EVENT, shell);
    }
  });

  it('a recorder refusal is shown and nothing is reported', async () => {
    cards['card-r'] = record({ id: 'card-r', capability: 'recording', kind: 'client_action', title: 'Record', clientAction: { type: 'start_recording', label: 'Start recording' } });
    const shell = (e: Event) => {
      const detail = (e as CustomEvent<StartRecordingDetail>).detail;
      detail.handled = true;
      detail.reply({ error: 'A recording is already running on this device' });
    };
    window.addEventListener(START_RECORDING_EVENT, shell);
    try {
      renderCard(ref('card-r', 'client_action', 'recording'));
      fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
      await screen.findByText('A recording is already running on this device');
      expect(calls.some((c) => c.url.endsWith('/started'))).toBe(false);
    } finally {
      window.removeEventListener(START_RECORDING_EVENT, shell);
    }
  });

  it('with no shell listening the card fails loudly rather than waiting forever', async () => {
    cards['card-r'] = record({ id: 'card-r', capability: 'recording', kind: 'client_action', title: 'Record', clientAction: { type: 'start_recording', label: 'Start recording' } });
    renderCard(ref('card-r', 'client_action', 'recording'));
    fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
    await screen.findByText('No recorder is listening in this window');
  });

  it('Open live assist dispatches the agent and card id, and waits for the page to report', async () => {
    cards['card-l'] = record({
      id: 'card-l', capability: 'live_assist', kind: 'client_action', title: 'Live assist', params: { agent: 'researcher' }, clientAction: { type: 'open_live_assist', label: 'Open live assist' },
    });
    const seen: OpenLiveAssistDetail[] = [];
    const shell = (e: Event) => {
      const detail = (e as CustomEvent<OpenLiveAssistDetail>).detail;
      detail.handled = true;
      seen.push({ ...detail });
    };
    window.addEventListener(OPEN_LIVE_ASSIST_EVENT, shell);
    try {
      renderCard(ref('card-l', 'client_action', 'live_assist'));
      fireEvent.click(await screen.findByRole('button', { name: 'Open live assist' }));
      await screen.findByText(/Live assist is open with researcher/);
      expect(seen).toEqual([{ handled: true, agent: 'researcher', cardId: 'card-l' }]);
      // The PAGE reports the session id; the card itself never does.
      expect(calls.some((c) => c.url.endsWith('/started'))).toBe(false);
    } finally {
      window.removeEventListener(OPEN_LIVE_ASSIST_EVENT, shell);
    }
  });

  it('a client_action card whose record names no clientAction says so and offers no button', async () => {
    // The server names the client action (card.clientAction); the client keeps no
    // capability -> action map, so a record without one cannot be acted on.
    cards['card-x'] = record({ id: 'card-x', capability: 'teleport', kind: 'client_action' });
    renderCard(ref('card-x', 'client_action', 'teleport'));
    await screen.findByText(/does not say which client action/);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('live assist with no agent still opens (the page lets the user pick one)', async () => {
    cards['card-n'] = record({
      id: 'card-n', capability: 'live_assist', kind: 'client_action', title: 'Live assist', params: {},
      clientAction: { type: 'open_live_assist', label: 'Open live assist' },
    });
    renderCard(ref('card-n', 'client_action', 'live_assist'));
    expect(await screen.findByRole('button', { name: /Open live assist/ })).toBeTruthy();
  });
});

describe('JobCard (through CapabilityCard)', () => {
  async function renderRunningJob() {
    cards['card-j'] = record({ id: 'card-j', kind: 'job', state: 'running', jobId: 'c-123' });
    renderCard(ref('card-j', 'job'));
    await screen.findByTestId('job-card');
  }

  it('subscribes to the ONE hub topic capability-job:<capability>/<jobId>', async () => {
    await renderRunningJob();
    expect([...hubHandlers.keys()]).toEqual(['capability-job:council/c-123']);
  });

  it('renders a snapshot: status, elapsed, progress, feed newest at bottom, page link', async () => {
    await renderRunningJob();
    act(() => { hubHandlers.get('capability-job:council/c-123')!(snapshot()); });
    expect(screen.getByTestId('job-status').textContent).toContain('Working');
    expect(screen.getByTestId('job-elapsed').textContent).toMatch(/^1m \d+s$/);
    expect(screen.getByTestId('job-progress').textContent).toBe('Round: 2 / 5');
    const feed = screen.getByTestId('job-feed');
    const lines = [...feed.children].map((c) => c.textContent);
    expect(lines).toEqual(['Skeptic: Heat is a real cost.', 'Optimist: Taxes are lower.']);
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/councils/c-123');
    expect(screen.queryByTestId('job-result')).toBeNull();
  });

  it('shows the result when the job completes', async () => {
    await renderRunningJob();
    act(() => {
      hubHandlers.get('capability-job:council/c-123')!(snapshot({
        status: 'completed', endedAt: new Date().toISOString(), result: { text: 'Verdict: stay' }, controls: [],
      }));
    });
    expect(screen.getByTestId('job-status').textContent).toContain('Completed');
    expect(screen.getByTestId('job-result').textContent).toContain('Verdict: stay');
  });

  it('a write control invokes the capability action with the job id', async () => {
    routes['POST /api/capabilities/invoke'] = () => [200, { text: 'Council stopped.' }];
    await renderRunningJob();
    act(() => { hubHandlers.get('capability-job:council/c-123')!(snapshot()); });
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await screen.findByText('Council stopped.');
    const invoke = calls.find((c) => c.url === '/api/capabilities/invoke');
    expect(invoke?.body).toEqual({ capability: 'council', action: 'stop', params: { id: 'c-123' } });
  });

  it('a spend control does not run: its answer is a confirm card, rendered inside the job card', async () => {
    routes['POST /api/capabilities/invoke'] = () => {
      cards['card-2'] = record({ id: 'card-2', action: 'continue', title: 'Continue the council', describe: 'Two more rounds' });
      return [200, {
        text: 'A confirm card is shown to the user.',
        card: { v: 1, id: 'card-2', capability: 'council', kind: 'confirm', title: 'Continue the council' },
      }];
    };
    await renderRunningJob();
    act(() => { hubHandlers.get('capability-job:council/c-123')!(snapshot()); });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('Two more rounds');
    expect(screen.getByTestId('capability-card-confirm')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
  });

  it('before the first snapshot it says it is waiting, not empty', async () => {
    await renderRunningJob();
    expect(screen.getByText(/Waiting for the job's first update/)).toBeTruthy();
  });
});
