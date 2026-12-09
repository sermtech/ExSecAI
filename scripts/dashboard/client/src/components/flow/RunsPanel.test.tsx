// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

import RunsPanel from './RunsPanel';
import { MAX_INLINE_BYTES } from '../../lib/run-files';
import type { AutomationRun, AutomationRunSummary, RunFileEntry } from '../../lib/types';

let runs: { isLoading: boolean; error: unknown; data: AutomationRunSummary[] | undefined };
let run: { isLoading: boolean; error: unknown; data: AutomationRun | undefined };
let files: { isLoading: boolean; error: unknown; data: RunFileEntry[] | undefined };
let fileText: { isLoading: boolean; error: unknown; data: string | undefined };
const textArgs: Array<unknown[]> = [];

const previewMutate = vi.fn();
vi.mock('../../hooks/useAutomations', () => ({
  useStartPreview: () => ({ mutate: previewMutate, reset: vi.fn(), isPending: false, error: null }),
  usePreviewJob: () => ({ data: undefined, refetch: vi.fn() }),
  useStopPreview: () => ({ mutate: vi.fn(), isPending: false }),
  useAutomationRuns: () => ({ ...runs, isFetching: false, refetch: vi.fn() }),
  useAutomationRun: () => run,
  useRunFiles: () => files,
  useRunFileText: (...args: unknown[]) => { textArgs.push(args); return fileText; },
}));

const SUMMARIES: AutomationRunSummary[] = [
  { runId: 'r-new', source: 'live', task: 'Automations/inbox--daily.md', status: 'complete', startedAt: '2026-10-02T07:00:00Z', updatedAt: '2026-10-02T07:01:00Z', endedAt: '2026-10-02T07:01:04Z', account: null, summary: '3 nodes' },
  { runId: 'r-prev', source: 'preview', task: null, status: 'failed', startedAt: '2026-10-01T09:00:00Z', updatedAt: '2026-10-01T09:00:30Z', account: null },
  { runId: 'r-old', source: 'live', task: 'Personal/inbox.md', status: 'complete', startedAt: '2026-08-01T07:00:00Z', updatedAt: '2026-08-01T07:01:00Z', account: null, legacy: true },
];

const RUN: AutomationRun = {
  runId: 'r-new', source: 'live', task: 'Automations/inbox--daily.md',
  record: {
    status: 'complete', startedAt: '2026-10-02T07:00:00Z', updatedAt: '2026-10-02T07:01:00Z',
    nodes: {
      wake: { status: 'ok', startedAt: null, completedAt: '2026-10-02T07:00:01Z', attempts: 0 },
      draft: { status: 'failed', startedAt: null, completedAt: '2026-10-02T07:00:09Z', attempts: 0 },
      'each/inner': { status: 'ok', startedAt: null, completedAt: null, attempts: 0 },
    },
  },
  outputs: null,
};

beforeEach(() => {
  textArgs.length = 0;
  previewMutate.mockReset();
  runs = { isLoading: false, error: null, data: SUMMARIES };
  run = { isLoading: false, error: null, data: RUN };
  files = { isLoading: false, error: null, data: [] };
  fileText = { isLoading: false, error: null, data: undefined };
});
afterEach(cleanup);

const open = (runId: string) => fireEvent.click(screen.getByRole('button', { name: `run ${runId}` }));

describe('a run node list', () => {
  it('is in EXECUTION order (by start), not declaration order', () => {
    run = {
      isLoading: false, error: null,
      data: {
        ...RUN,
        record: {
          ...RUN.record,
          nodes: {
            first: { status: 'ok', startedAt: '2026-10-02T07:00:05Z', completedAt: '2026-10-02T07:00:06Z', attempts: 0 },
            second: { status: 'ok', startedAt: '2026-10-02T07:00:01Z', completedAt: '2026-10-02T07:00:02Z', attempts: 0 },
          },
        },
      },
    };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    const ids = screen.getAllByText(/^(first|second)$/).map((e) => e.textContent);
    expect(ids).toEqual(['second', 'first']);
  });
});

describe('the index', () => {
  it('loading, error, and empty are three different messages', () => {
    runs = { isLoading: true, error: null, data: undefined };
    const a = render(<RunsPanel name="inbox" />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading runs/);
    a.unmount();

    runs = { isLoading: false, error: new Error('500: boom'), data: undefined };
    const b = render(<RunsPanel name="inbox" />);
    expect(screen.getByRole('alert').textContent).toMatch(/boom/);
    b.unmount();

    runs = { isLoading: false, error: null, data: [] };
    render(<RunsPanel name="inbox" />);
    expect(screen.getByText(/No run has been recorded yet/)).toBeTruthy();
  });

  it('lists the rows in the order the server gave, labelling preview and legacy', () => {
    render(<RunsPanel name="inbox" />);
    const buttons = screen.getAllByRole('button', { name: /^run / });
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['run r-new', 'run r-prev', 'run r-old']);

    expect(within(buttons[0]).getByText('LIVE')).toBeTruthy();
    expect(within(buttons[0]).getByText('3 nodes')).toBeTruthy();
    expect(within(buttons[0]).queryByText('legacy')).toBeNull();
    expect(within(buttons[1]).getByText('PREVIEW')).toBeTruthy();
    expect(within(buttons[1]).getByText('Failed')).toBeTruthy();
    expect(within(buttons[2]).getByText('legacy')).toBeTruthy();
  });
});

describe('opening a run', () => {
  it('shows top-level node statuses and hides a subgraph\'s inner keys', () => {
    render(<RunsPanel name="inbox" />);
    open('r-new');
    expect(screen.getByText('wake')).toBeTruthy();
    // The status (icon + word) sits beside its node id (the index rows above also say "Failed", so scope to the node).
    expect(within(screen.getByText('draft').closest('li')!).getByText('Failed')).toBeTruthy();
    expect(within(screen.getByText('wake').closest('li')!).getByText('Complete')).toBeTruthy();
    expect(screen.queryByText('each/inner')).toBeNull();
  });

  it('says a run with no files produced none', () => {
    render(<RunsPanel name="inbox" />);
    open('r-new');
    expect(screen.getByText('This run produced no files.')).toBeTruthy();
  });

  it('opens html in a NEW tab through the raw file route, and never inline', () => {
    files = { isLoading: false, error: null, data: [{ path: 'work/index.html', size: 9000, mtimeMs: 1 }] };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    const link = screen.getByRole('link', { name: 'open work/index.html in a new tab' });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toMatch(/noopener/);
    expect(link.getAttribute('href')).toMatch(/\/automations\/inbox\/runs\/r-new\/file\?path=work%2Findex\.html$/);
    expect(screen.queryByRole('button', { name: /show work\/index\.html/ })).toBeNull();
  });

  it('shows a text file inline only after Show, fetching that file for that run', () => {
    files = { isLoading: false, error: null, data: [{ path: 'work/notes.md', size: 12, mtimeMs: 1 }] };
    fileText = { isLoading: false, error: null, data: '# notes\nhello' };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    expect(screen.queryByLabelText('contents of work/notes.md')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'show work/notes.md' }));
    expect(screen.getByLabelText('contents of work/notes.md').textContent).toBe('# notes\nhello');
    expect(textArgs.at(-1)).toEqual(['inbox', 'r-new', 'work/notes.md']);

    fireEvent.click(screen.getByRole('button', { name: 'hide work/notes.md' }));
    expect(screen.queryByLabelText('contents of work/notes.md')).toBeNull();
  });

  it('does not offer to show a text file over the size cap, only a raw link', () => {
    files = { isLoading: false, error: null, data: [{ path: 'work/big.log', size: MAX_INLINE_BYTES + 1, mtimeMs: 1 }] };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    expect(screen.queryByRole('button', { name: /show work\/big\.log/ })).toBeNull();
    expect(screen.getByText(/Larger than 256 KB/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'open work/big.log in a new tab' })).toBeTruthy();
  });

  it('offers a link only for a binary file', () => {
    files = { isLoading: false, error: null, data: [{ path: 'work/shot.png', size: 100, mtimeMs: 1 }] };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    expect(screen.getByRole('link', { name: 'open work/shot.png in a new tab' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /show work\/shot\.png/ })).toBeNull();
  });

  it('reports a failed inline read instead of an empty box', () => {
    files = { isLoading: false, error: null, data: [{ path: 'work/notes.md', size: 12, mtimeMs: 1 }] };
    fileText = { isLoading: false, error: new Error('404: gone'), data: undefined };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    fireEvent.click(screen.getByRole('button', { name: 'show work/notes.md' }));
    expect(screen.getByRole('alert').textContent).toMatch(/gone/);
  });

  it('a legacy run carries the note that its files may not be listed', () => {
    render(<RunsPanel name="inbox" />);
    open('r-old');
    expect(screen.getByText(/predates the automation's own folder layout/)).toBeTruthy();
  });

  it('a failed file listing is an error, not "no files"', () => {
    files = { isLoading: false, error: new Error('GET .../files did not answer { files }'), data: undefined };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    expect(screen.getByRole('alert').textContent).toMatch(/did not answer/);
    expect(screen.queryByText('This run produced no files.')).toBeNull();
  });

  it('clicking the open row again closes it', () => {
    render(<RunsPanel name="inbox" />);
    open('r-new');
    open('r-new');
    expect(screen.queryByText('Nodes')).toBeNull();
  });
});


describe('the legacy tag explains itself', () => {
  it('its tooltip names the layout change and the date', () => {
    render(<RunsPanel name="inbox" />);
    const tag = screen.getByText('legacy');
    expect(tag.getAttribute('title')).toMatch(/before .*one-folder layout of 2026-09-28/);
  });
});

describe('a run row', () => {
  it('shows an expand affordance that follows the open state', () => {
    render(<RunsPanel name="inbox" />);
    const row = () => screen.getByRole('button', { name: 'run r-new' });
    expect(within(row()).getByTestId('run-chevron').getAttribute('data-open')).toBe('false');
    fireEvent.click(row());
    expect(within(row()).getByTestId('run-chevron').getAttribute('data-open')).toBe('true');
  });

  it('shows the duration when the run recorded both stamps, and nothing when it did not', () => {
    render(<RunsPanel name="inbox" />);
    const buttons = screen.getAllByRole('button', { name: /^run / });
    expect(within(buttons[0]).getByText('1m 04s')).toBeTruthy();
    // r-prev has no endedAt: no duration is invented from updatedAt.
    expect(within(buttons[1]).queryByText(/\d+s$|ms$/)).toBeNull();
  });
});

describe('node outcomes are shown as recorded', () => {
  const nodes = (n: AutomationRun['record']['nodes']): AutomationRun => ({ ...RUN, record: { ...RUN.record, nodes: n } });
  const stamp = { startedAt: null, completedAt: null, attempts: 0 };

  it('skipped stays "Skipped" and blocked stays "Blocked", each with its own plain-words tooltip', () => {
    run = {
      isLoading: false, error: null,
      data: nodes({ a: { status: 'skipped', ...stamp }, b: { status: 'blocked', ...stamp } }),
    };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    const skipped = screen.getByText('Skipped').closest('[title]') as HTMLElement;
    const blocked = screen.getByText('Blocked').closest('[title]') as HTMLElement;
    expect(skipped.getAttribute('title')).toMatch(/skipped on purpose|by a person|by the run/i);
    expect(blocked.getAttribute('title')).toMatch(/nothing reached it|never reached/i);
    expect(skipped.getAttribute('title')).not.toBe(blocked.getAttribute('title'));
  });

  it('shows the cost of a node only when its recorded output carries a number', () => {
    run = {
      isLoading: false, error: null,
      data: {
        ...nodes({ ask: { status: 'ok', ...stamp }, plain: { status: 'ok', ...stamp } }),
        outputs: {
          runId: 'r-new',
          nodes: {
            ask: { outcome: 'ok', at: '2026-10-02T07:00:02Z', output: { text: 'hi', costUsd: 0.0123 } },
            plain: { outcome: 'ok', at: '2026-10-02T07:00:03Z', output: { text: 'no cost key' } },
          },
        },
      },
    };
    render(<RunsPanel name="inbox" />);
    open('r-new');
    expect(screen.getByText('$0.0123')).toBeTruthy();
    expect(screen.getAllByText(/^\$/)).toHaveLength(1);
  });
});

describe('row actions', () => {
  it('"Show on canvas" hands the clicked row run id to the page', () => {
    const onShow = vi.fn();
    render(<RunsPanel name="inbox" onShowOnCanvas={onShow} />);
    fireEvent.click(within(screen.getByTestId('run-row-r-prev')).getByRole('button', { name: 'show run r-prev on the canvas' }));
    expect(onShow).toHaveBeenCalledTimes(1);
    expect(onShow).toHaveBeenCalledWith('r-prev');
  });

  it('has no "Show on canvas" when the page gave no way to select a run', () => {
    render(<RunsPanel name="inbox" />);
    expect(screen.queryByRole('button', { name: /on the canvas/ })).toBeNull();
  });

  it('"Preview again with this event" opens the form set to the run event with model calls OFF', () => {
    render(<RunsPanel name="inbox" onShowOnCanvas={vi.fn()} />);
    const row = screen.getByTestId('run-row-r-prev');
    fireEvent.click(within(row).getByRole('button', { name: 'Preview again with this event' }));
    expect((screen.getByLabelText('reuse the event from') as HTMLSelectElement).value).toBe('r-prev');
    expect(screen.getByLabelText(/Real model calls/).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(previewMutate.mock.calls[0][0]).toMatchObject({ name: 'inbox', payloadRunId: 'r-prev', llm: false });
  });

  it('the preview form is portalled out of the (overflow-auto) list, so no ancestor can clip it', () => {
    const { container } = render(<RunsPanel name="inbox" onShowOnCanvas={vi.fn()} />);
    const row = screen.getByTestId('run-row-r-prev');
    fireEvent.click(within(row).getByRole('button', { name: 'Preview again with this event' }));
    const form = screen.getByRole('dialog', { name: 'Preview again with this event' });
    expect(container.contains(form)).toBe(false);
    expect(form.parentElement).toBe(document.body);
    expect(form.style.position).toBe('fixed');
  });

  it('offers the preview action on every row', () => {
    // Settling (select the new run) is PreviewForm's contract, covered in its own test.
    const onShow = vi.fn();
    render(<RunsPanel name="inbox" onShowOnCanvas={onShow} />);
    expect(screen.getAllByRole('button', { name: 'Preview again with this event' })).toHaveLength(3);
  });
});
