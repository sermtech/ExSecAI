// @vitest-environment jsdom
/**
 * Council-level tier of the harness/model cascade, in the deliberation header.
 * It is disabled mid-run: the server refuses the PUT with 409 and the engine
 * calls saveCouncil after every turn, so an edit during a run is a lost-write
 * race, not just a no-op.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { CouncilDeliberation } from './CouncilDeliberation';
import type { Council, CouncilSeat, ModelInfo } from '../../lib/types';

const updateMutate = vi.fn();

const MODELS: ModelInfo[] = [
  { provider: 'openai', id: 'gpt-x', name: 'GPT X', api: 'openai-completions', reasoning: false },
];

let council: Council;

// Every factory below is hoisted above the module body, so nothing in it may
// reference a top-level binding at CALL time -- only inside a lambda.
vi.mock('../../hooks/useCouncils', () => {
  const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return {
    useCouncil: () => ({ data: council, isLoading: false, refetch: vi.fn() }),
    useUpdateCouncil: () => ({ mutate: updateMutate, mutateAsync: updateMutate, isPending: false }),
    useStartCouncil: idle,
    useStopCouncil: idle,
    useContinueCouncil: idle,
    useDeleteCouncil: idle,
    useInjectCouncil: idle,
    useSaveCouncilAsTemplate: idle,
    useExportCouncilVerdict: idle,
    useScheduleCouncil: idle,
    useUnscheduleCouncil: idle,
  };
});

vi.mock('../../hooks/useCouncilStream', () => ({
  useCouncilStream: () => ({
    live: {
      messages: [], streaming: {}, speakingId: null, currentRound: 0, status: 'idle',
      converged: false, concludedBy: null, verdict: null, verdictError: null, done: false,
    },
  }),
}));

vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: MODELS, isLoading: false }) }));
vi.mock('../../hooks/useSettings', () => ({
  useSettings: () => ({ data: { default_model: 'zen_bridge/deepseek-v4-flash-free' } }),
}));

const seat = (over: Partial<CouncilSeat> = {}): CouncilSeat => ({
  id: 'seat-1', label: 'Analyst', persona: 'p', instructions: '',
  backend: 'pi', model: null, tools: 'none', context: 'none', skills: [],
  canEnd: true, temperature: 0.7, ...over,
});

function makeCouncil(over: Partial<Council> = {}): Council {
  return {
    id: 'c1', folder: 'c1', name: 'Test council', question: 'Test council', brief: null,
    panel: [seat()], workflow: 'full', rounds: 3, defaultMode: 'transcript',
    status: 'idle', currentRound: 0, createdAt: '2026-07-29T00:00:00.000Z',
    verdict: null, messages: [], backend: null, model: null, ...over,
  };
}

beforeEach(() => {
  updateMutate.mockReset();
  council = makeCouncil();
});
afterEach(cleanup);

const renderIt = () =>
  render(<CouncilDeliberation councilId="c1" onBack={vi.fn()} onEdit={vi.fn()} />);

describe('CouncilDeliberation harness cascade', () => {
  it('enables the council backend and model control while idle', () => {
    renderIt();
    expect(screen.getByRole('button', { name: 'Pi' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Claude Code' })).toHaveProperty('disabled', false);
    expect(screen.getByTitle('Model')).toHaveProperty('disabled', false);
  });

  it('disables the control while the council is running', () => {
    council = makeCouncil({ status: 'running' });
    renderIt();
    expect(screen.getByRole('button', { name: 'Pi' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Claude Code' })).toHaveProperty('disabled', true);
    expect(screen.getByTitle('Model')).toHaveProperty('disabled', true);
  });

  it('updates only the backend field and never the panel', () => {
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate.mock.calls[0][0]).toEqual({ id: 'c1', patch: { backend: 'claude-code' } });
  });

  it('updates only the model field and never the panel', () => {
    renderIt();
    fireEvent.click(screen.getByTitle('Model'));
    // The popover holds a ModelPicker, whose own trigger opens the catalog.
    fireEvent.click(screen.getByText('Inherit the Settings default'));
    fireEvent.click(screen.getByText('GPT X'));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate.mock.calls[0][0]).toEqual({ id: 'c1', patch: { model: 'openai/gpt-x' } });
  });

  it('names the resolved model and its source instead of saying "default"', () => {
    renderIt();
    expect(screen.getByText('Model: deepseek-v4-flash-free (Settings default)')).toBeTruthy();
  });

  it('names the council model once one is pinned', () => {
    council = makeCouncil({ model: 'openai/gpt-x' });
    renderIt();
    expect(screen.getByText('Model: gpt-x (council)')).toBeTruthy();
  });

  it('writes ONE update for a whole custom-model typing session, not one per keystroke', () => {
    // ClaudeCodeModelInput is a free-text field: it fires onChange on every
    // keystroke, and each council PUT rewrites council.json.
    council = makeCouncil({ backend: 'claude-code' });
    renderIt();
    fireEvent.click(screen.getByTitle('Model'));
    fireEvent.click(screen.getByRole('button', { name: 'Custom...' }));
    const input = screen.getByPlaceholderText('e.g. claude-sonnet-4-5-20250929');
    const typed = 'claude-opus-4-6';
    for (let i = 1; i <= typed.length; i++) {
      fireEvent.change(input, { target: { value: typed.slice(0, i) } });
    }
    expect(updateMutate).not.toHaveBeenCalled();

    // Closing the popover ends the editing session and commits once.
    fireEvent.click(screen.getByTitle('Model'));
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate.mock.calls[0][0]).toEqual({ id: 'c1', patch: { model: typed } });
  });

  it('shows the pending custom model on the trigger before it is committed', () => {
    council = makeCouncil({ backend: 'claude-code' });
    renderIt();
    fireEvent.click(screen.getByTitle('Model'));
    fireEvent.click(screen.getByRole('button', { name: 'Custom...' }));
    fireEvent.change(screen.getByPlaceholderText('e.g. claude-sonnet-4-5-20250929'), { target: { value: 'my-model' } });
    expect(screen.getByText('Model: my-model (council)')).toBeTruthy();
  });

  it('writes nothing when the typing session ends on the value it started with', () => {
    council = makeCouncil({ backend: 'claude-code', model: 'sonnet' });
    renderIt();
    fireEvent.click(screen.getByTitle('Model'));
    fireEvent.click(screen.getByRole('button', { name: 'opus' }));
    fireEvent.click(screen.getByRole('button', { name: 'sonnet' }));
    fireEvent.click(screen.getByTitle('Model'));
    expect(updateMutate).not.toHaveBeenCalled();
  });

  it('shows each seat the harness and model it will actually run on', () => {
    council = makeCouncil({
      backend: 'claude-code',
      model: 'anthropic/opus',
      panel: [seat({ id: 's1', label: 'Inheritor', backend: null, model: null }),
              seat({ id: 's2', label: 'Pinned', backend: 'pi', model: 'openai/gpt-x' })],
    });
    renderIt();
    expect(screen.getByTitle('Inheritor runs on Claude Code (council), model opus (council)')).toBeTruthy();
    expect(screen.getByTitle('Pinned runs on Pi (this seat), model gpt-x (this seat)')).toBeTruthy();
  });
});

// P5 phone migration (2026-10-20). Every header action must be a real, NAMED
// button: the schedule and "more views" triggers used to be bare spans passed
// as DropdownMenu triggers, so neither a keyboard nor the touch gate could reach
// them, and the back arrow and round stepper had no accessible name.
describe('CouncilDeliberation phone-reachable controls', () => {
  it('names the back button and opens it', () => {
    const onBack = vi.fn();
    render(<CouncilDeliberation councilId="c1" onBack={onBack} onEdit={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back to councils' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('renders the schedule and more-views triggers as buttons', () => {
    renderIt();
    expect(screen.getByRole('button', { name: /Schedule/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /More views/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More actions for Test council' })).toBeTruthy();
  });

  it('names the continue round stepper', () => {
    council = makeCouncil({
      status: 'complete',
      messages: [{ id: 'm1', speaker: 'seat-1', label: 'Analyst', content: 'hi', round: 1, ts: '2026-07-29T00:00:00.000Z' }] as Council['messages'],
    });
    renderIt();
    const more = screen.getByRole('button', { name: 'More rounds' });
    fireEvent.click(more);
    expect(screen.getByText('more rounds')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fewer rounds' })).toBeTruthy();
  });
});

describe('the phone puts the transcript first (BUILD-23)', () => {
  it('keeps the view bar, the harness row and the panel strip off the phone (md and up only)', () => {
    renderIt();
    const harnessRow = screen.getByText('Runs on').parentElement as HTMLElement;
    expect(harnessRow.className).toContain('max-md:hidden');
    const panelRow = screen.getByText('Panel').parentElement as HTMLElement;
    expect(panelRow.className).toContain('max-md:hidden');
  });

  it('one phone button opens a sheet holding the views and the harness', () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    renderIt();
    fireEvent.click(screen.getByRole('button', { name: 'View and harness: Transcript' }));
    const sheet = screen.getByRole('dialog', { name: 'View and harness' });
    expect(sheet.textContent).toContain('Runs on');
    expect(sheet.textContent).toContain('Briefing');
  });
});

describe('one status vocabulary and one h1 (BUILD-07, BUILD-14)', () => {
  it('names the council in the page h1 and draws its state with an icon and a word', () => {
    renderIt();
    expect(screen.getByRole('heading', { level: 1, name: 'Test council' })).toBeTruthy();
    const idle = screen.getByText('Idle');
    expect(idle.parentElement!.querySelector('svg')).toBeTruthy();
  });
});
