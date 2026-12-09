// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

import PreviewForm from './PreviewForm';
import type { AutomationRunSummary, PreviewJob } from '../../lib/types';

/**
 * PreviewForm owns two things: what gets SENT to `POST /:name/preview`, and
 * reading `usePreviewJob`'s poll into "form" vs "progress". Both hooks are
 * mocked so this suite is about PreviewForm's own logic, not the network --
 * the hooks themselves are covered in `hooks/useAutomations.test.tsx`.
 */

const startMutate = vi.fn();
const startReset = vi.fn();
let startState: { isPending: boolean; error: unknown } = { isPending: false, error: null };

const jobRefetch = vi.fn();
let jobState: { data: PreviewJob | null | undefined } = { data: undefined };

const stopMutate = vi.fn();

vi.mock('../../hooks/useAutomations', () => ({
  useStopPreview: () => ({ mutate: stopMutate, isPending: false }),
  useStartPreview: () => ({ mutate: startMutate, reset: startReset, isPending: startState.isPending, error: startState.error }),
  usePreviewJob: () => ({ data: jobState.data, refetch: jobRefetch }),
}));

const RUNS: AutomationRunSummary[] = [
  {
    runId: 'live-1', source: 'live', task: 'inbox.md', status: 'complete',
    startedAt: '2026-09-26T08:00:00Z', updatedAt: '2026-09-26T08:00:05Z', account: 'me@example.com',
  },
  {
    runId: 'preview-0', source: 'preview', task: null, status: 'complete',
    startedAt: '2026-09-25T08:00:00Z', updatedAt: '2026-09-25T08:00:05Z', account: null,
  },
];

beforeEach(() => {
  startMutate.mockReset();
  startReset.mockReset();
  stopMutate.mockReset();
  jobRefetch.mockReset();
  startState = { isPending: false, error: null };
  jobState = { data: undefined };
});
afterEach(cleanup);

function openPanel(props: Partial<Parameters<typeof PreviewForm>[0]> = {}) {
  const onSettled = props.onSettled ?? vi.fn();
  const utils = render(
    <PreviewForm
      automationName="inbox"
      label={props.label ?? 'Preview'}
      runs={props.runs ?? RUNS}
      defaultRunId={props.defaultRunId ?? 'live-1'}
      onSettled={onSettled}
      until={props.until}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: props.label ?? 'Preview' }));
  return { ...utils, onSettled };
}

describe('opening the panel', () => {
  it('prefills the account from the newest LIVE run', () => {
    openPanel();
    expect((screen.getByPlaceholderText('name@example.com') as HTMLInputElement).value).toBe('me@example.com');
  });

  it('leaves the account empty when no live run has one', () => {
    openPanel({ runs: [RUNS[1]] });
    expect((screen.getByPlaceholderText('name@example.com') as HTMLInputElement).value).toBe('');
  });

  it('preselects "reuse the event from" with the run the canvas is showing', () => {
    openPanel({ defaultRunId: 'preview-0' });
    expect((screen.getByLabelText('reuse the event from') as HTMLSelectElement).value).toBe('preview-0');
  });

  it('the warning about real reads and captured writes is always shown', () => {
    openPanel();
    expect(screen.getByText(/Reads are REAL/)).toBeTruthy();
    expect(screen.getByText(/nothing is sent or created/)).toBeTruthy();
  });
});

describe('starting a preview', () => {
  it('sends the until node, trimmed account, chosen event and the llm flag', () => {
    openPanel({ label: 'Run up to here', until: 'compose' });
    fireEvent.change(screen.getByPlaceholderText('name@example.com'), { target: { value: '  me@example.com  ' } });
    fireEvent.click(screen.getByLabelText('Real model calls (costs money)'));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    expect(startMutate).toHaveBeenCalledTimes(1);
    const [payload] = startMutate.mock.calls[0];
    expect(payload).toEqual({
      name: 'inbox', until: 'compose', account: 'me@example.com', payloadRunId: 'live-1', llm: true,
    });
  });

  it('omits account and payloadRunId when left blank / "no event"', () => {
    openPanel();
    fireEvent.change(screen.getByPlaceholderText('name@example.com'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('reuse the event from'), { target: { value: 'none' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const [payload] = startMutate.mock.calls[0];
    expect(payload).toEqual({ name: 'inbox', llm: false });
  });

  it('shows the server\'s own message on a refused start', () => {
    startState = { isPending: false, error: new Error('a preview of "inbox" is already running; wait for it to finish') };
    openPanel();
    expect(screen.getByText(/already running/)).toBeTruthy();
  });
});

describe('Run this agent for real (Phase 3 C6)', () => {
  const AGENT_LABEL = /Run this agent for real/;
  const mountAgent = (label: string, until?: string) => {
    render(
      <PreviewForm automationName="inbox" label={label} until={until} runs={RUNS} defaultRunId="live-1" onSettled={vi.fn()} agentsOption />,
    );
    fireEvent.click(screen.getByRole('button', { name: label }));
  };

  it('is absent unless the caller asks for it, so the toolbar Preview cannot start an agent', () => {
    openPanel();
    expect(screen.queryByLabelText(AGENT_LABEL)).toBeNull();
  });

  it('is OFF by default, and an unchecked box sends no agents flag at all', () => {
    mountAgent('Run up to here', 'research');
    expect(screen.getByLabelText(AGENT_LABEL).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect('agents' in startMutate.mock.calls[0][0]).toBe(false);
  });

  it('checked, it sends agents: true beside until, and llm stays independent', () => {
    mountAgent('Run up to here', 'research');
    fireEvent.click(screen.getByLabelText(AGENT_LABEL));
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(startMutate.mock.calls[0][0]).toMatchObject({ until: 'research', agents: true, llm: false });
  });

  it('warns that a full-access agent acts outside the app and is not captured', () => {
    mountAgent('Preview');
    expect(screen.getByText(/acts outside the app, and that is NOT captured/)).toBeTruthy();
  });

  it('does not remember the choice when the panel is closed and opened again', () => {
    mountAgent('Preview');
    fireEvent.click(screen.getByLabelText(AGENT_LABEL));
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByLabelText(AGENT_LABEL).getAttribute('aria-checked')).toBe('false');
  });
});

describe('a preview already running', () => {
  it('shows progress instead of the form', () => {
    jobState = { data: { runId: 'preview-9', state: 'running', startedAt: '2026-09-26T08:00:00Z', exitCode: null, logTail: 'working...' } };
    openPanel();
    expect(screen.getByText('Running')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.getByText('working...')).toBeTruthy();
  });

  it('offers Stop, which asks the server to kill the preview of THIS automation', () => {
    jobState = { data: { runId: 'preview-9', state: 'running', startedAt: '2026-09-26T08:00:00Z', exitCode: null, logTail: '' } };
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: /stop/i }));
    expect(stopMutate).toHaveBeenCalledWith({ name: 'inbox' });
  });

  it('offers no Stop once the job is over, and reads a stopped job as Stopped', () => {
    const { rerender } = openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    startMutate.mock.calls[0][1].onSuccess({ runId: 'preview-9' });
    jobState = { data: { runId: 'preview-9', state: 'stopped', startedAt: '2026-09-26T08:00:00Z', exitCode: null, logTail: '' } };
    rerender(<PreviewForm automationName="inbox" label="Preview" runs={RUNS} defaultRunId="live-1" onSettled={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.queryByRole('button', { name: /stop/i })).toBeNull();
    expect(screen.getByText('Stopped')).toBeTruthy();
  });

  it('a freshly opened form shows no result from an earlier job', () => {
    jobState = { data: { runId: 'preview-old', state: 'stopped', startedAt: '', exitCode: null, logTail: '[preview stopped by the operator]' } };
    openPanel();
    expect(screen.queryByText('Stopped')).toBeNull();
    expect(screen.queryByText(/preview stopped by the operator/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
  });

});

describe('a job this panel started', () => {
  it('calls onSettled exactly once, when it reaches done -- not while running', async () => {
    const onSettled = vi.fn();
    const { rerender } = openPanel({ onSettled });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    const [, opts] = startMutate.mock.calls[0];
    opts.onSuccess({ runId: 'preview-42' });
    expect(jobRefetch).toHaveBeenCalled();

    jobState = { data: { runId: 'preview-42', state: 'running', startedAt: '', exitCode: null, logTail: '' } };
    rerender(
      <PreviewForm automationName="inbox" label="Preview" runs={RUNS} defaultRunId="live-1" onSettled={onSettled} />,
    );
    expect(onSettled).not.toHaveBeenCalled();

    jobState = { data: { runId: 'preview-42', state: 'done', startedAt: '', exitCode: 0, logTail: 'ok' } };
    rerender(
      <PreviewForm automationName="inbox" label="Preview" runs={RUNS} defaultRunId="live-1" onSettled={onSettled} />,
    );

    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(onSettled).toHaveBeenCalledWith('preview-42');
  });

  it('closes the popover when the job settles, and reopens on demand showing the result', async () => {
    // Left open it covers the inspector's Open / Save buttons, which sit right below the toolbar.
    const onSettled = vi.fn();
    const props = { automationName: 'inbox', label: 'Preview', runs: RUNS, defaultRunId: 'live-1', onSettled };
    const { rerender } = openPanel({ onSettled });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    startMutate.mock.calls[0][1].onSuccess({ runId: 'preview-42' });
    jobState = { data: { runId: 'preview-42', state: 'running', startedAt: '', exitCode: null, logTail: '' } };
    rerender(<PreviewForm {...props} />);
    expect(screen.queryByRole('button', { name: 'close' })).not.toBeNull();

    jobState = { data: { runId: 'preview-42', state: 'done', startedAt: '', exitCode: 0, logTail: 'ok' } };
    rerender(<PreviewForm {...props} />);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'close' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.queryByRole('button', { name: 'close' })).not.toBeNull();
    expect(screen.getByText('Complete')).toBeTruthy();
  });

  it('does NOT fire for a job that was already finished before the panel opened', () => {
    // An old finished job sitting in the cache must not read as "just finished".
    jobState = { data: { runId: 'stale-1', state: 'done', startedAt: '', exitCode: 0, logTail: '' } };
    const onSettled = vi.fn();
    openPanel({ onSettled });
    expect(onSettled).not.toHaveBeenCalled();
  });
});
