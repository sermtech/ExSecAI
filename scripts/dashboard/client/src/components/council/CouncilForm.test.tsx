// @vitest-environment jsdom
/**
 * The council authoring surface: every workflow the engine implements is
 * offered, the brief is collected (the schema, store and prompt assembly have
 * always supported it), and the AI design action applies ATOMICALLY -- a
 * malformed model response leaves every field exactly as the user left it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { CouncilForm } from './CouncilForm';
import { EditCouncil } from './EditCouncil';
import type { Council, CouncilSeat, ModelInfo } from '../../lib/types';

const MODELS: ModelInfo[] = [
  { provider: 'openai', id: 'gpt-x', name: 'GPT X', api: 'openai-completions', reasoning: false },
];

const expandWithAi = vi.fn();
const showToast = vi.fn();
const updateMutateAsync = vi.fn();
let council: Council;

vi.mock('../../lib/api/ai-expand', () => ({ expandWithAi: (...a: unknown[]) => expandWithAi(...a) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
const confirmFn = vi.fn();
vi.mock('../../contexts/confirm-context-value', () => ({ useConfirm: () => confirmFn }));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: MODELS, isLoading: false }) }));
vi.mock('../../hooks/useSkills', () => ({ useSkills: () => ({ data: [] }) }));
vi.mock('../../hooks/useSettings', () => ({
  useSettings: () => ({ data: { default_model: 'zen_bridge/deepseek-v4-flash-free' } }),
}));
vi.mock('../../hooks/useCouncils', () => ({
  useCouncilTemplates: () => ({ data: [] }),
  useSuggestPanel: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCouncil: () => ({ data: council, isLoading: false }),
  useUpdateCouncil: () => ({ mutateAsync: updateMutateAsync, isPending: false }),
}));

const seat = (over: Partial<CouncilSeat> = {}): CouncilSeat => ({
  id: 'seat-1', label: 'Analyst', persona: 'You are an analyst.', instructions: '',
  backend: 'pi', model: null, tools: 'none', context: 'none', skills: [],
  canEnd: true, temperature: 0.7, ...over,
});

const makeCouncil = (over: Partial<Council> = {}): Council => ({
  id: 'c1', folder: 'c1', name: 'Test council', question: 'Rewrite billing?', brief: null,
  panel: [seat()], workflow: 'full', rounds: 3, defaultMode: 'transcript',
  status: 'idle', currentRound: 0, createdAt: '2026-07-29T00:00:00.000Z',
  verdict: null, messages: [], backend: null, model: null, ...over,
});

const GOOD_DESIGN = {
  workflow: 'fanout',
  rounds: 2,
  brief: '## Goals\nDecide the rewrite.',
  panel: [
    { label: 'Platform Engineer', persona: 'You run Go services.', temperature: 0.4 },
    { label: 'Finance Lead', persona: 'You own the billing P&L.', temperature: 0.5 },
  ],
};

beforeEach(() => {
  confirmFn.mockReset();
  confirmFn.mockResolvedValue(true);
  expandWithAi.mockReset();
  showToast.mockReset();
  updateMutateAsync.mockReset();
  council = makeCouncil();
});
afterEach(cleanup);

const onSubmit = vi.fn();
const renderForm = (props: Partial<React.ComponentProps<typeof CouncilForm>> = {}) => {
  onSubmit.mockReset();
  return render(
    <CouncilForm
      title="Ask a council" submitLabel="Ask the council"
      initialQuestion="Rewrite billing?" initialSeats={[seat()]}
      onSubmit={onSubmit} onCancel={vi.fn()} {...props}
    />,
  );
};

const brief = () => screen.getByLabelText('Brief') as HTMLTextAreaElement;

describe('CouncilForm workflows', () => {
  it('offers every workflow the engine implements, fan-out included', () => {
    renderForm();
    for (const label of ['Full deliberation', 'Quick ask', 'Debate to consensus', 'One-shot fan-out']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
  });

  it('submits the workflow the user picked', () => {
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'One-shot fan-out' }));
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].workflow).toBe('fanout');
  });
});

describe('CouncilForm brief', () => {
  it('round-trips the brief through onSubmit', () => {
    renderForm();
    fireEvent.change(brief(), { target: { value: '## Goals\nShip it.' } });
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    expect(onSubmit.mock.calls[0][0].brief).toBe('## Goals\nShip it.');
  });

  it('prefills the brief a council already has', () => {
    renderForm({ initialBrief: '## Context\nLegacy PHP.' });
    expect(brief().value).toBe('## Context\nLegacy PHP.');
  });
});

describe('CouncilForm "Draft brief with AI"', () => {
  it('fills the brief from the model', async () => {
    expandWithAi.mockResolvedValue({ result: { brief: '## Goals\nFrom the model.' }, model: 'm' });
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: /Draft with AI/ }));
    await waitFor(() => expect(brief().value).toBe('## Goals\nFrom the model.'));
    expect(expandWithAi.mock.calls[0][0]).toBe('brief');
    expect(expandWithAi.mock.calls[0][1]).toBe('Rewrite billing?');
  });

  it('leaves the brief untouched when the model returns nothing usable', async () => {
    expandWithAi.mockResolvedValue({ result: { notABrief: 1 }, model: 'm' });
    renderForm({ initialBrief: 'mine' });
    fireEvent.click(screen.getByRole('button', { name: /Draft with AI/ }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(showToast.mock.calls[0][0]).toBe('error');
    expect(brief().value).toBe('mine');
  });
});

describe('CouncilForm "Design with AI"', () => {
  it('applies workflow, rounds, brief and panel together', async () => {
    expandWithAi.mockResolvedValue({ result: GOOD_DESIGN, model: 'm' });
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: /Design with AI/ }));
    await waitFor(() => expect(brief().value).toBe('## Goals\nDecide the rewrite.'));
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    const v = onSubmit.mock.calls[0][0];
    expect(v.workflow).toBe('fanout');
    expect(v.rounds).toBe(2);
    expect(v.brief).toBe('## Goals\nDecide the rewrite.');
    expect(v.seats.map((s: CouncilSeat) => s.label)).toEqual(['Platform Engineer', 'Finance Lead']);
    expect(expandWithAi.mock.calls[0][0]).toBe('council-design');
  });

  it.each([
    ['an unknown workflow', { ...GOOD_DESIGN, workflow: 'roundtable' }],
    ['a non-integer round count', { ...GOOD_DESIGN, rounds: 'three' }],
    ['an out-of-range round count', { ...GOOD_DESIGN, rounds: 0 }],
    ['a missing brief', { ...GOOD_DESIGN, brief: undefined }],
    ['an empty panel', { ...GOOD_DESIGN, panel: [] }],
    ['a seat with no persona', { ...GOOD_DESIGN, panel: [{ label: 'Ghost' }] }],
    ['no JSON object at all', 'a lovely council indeed'],
  ])('changes NOTHING when the model returns %s', async (_name, bad) => {
    expandWithAi.mockResolvedValue({ result: bad, model: 'm' });
    renderForm({ initialBrief: 'mine', initialWorkflow: 'quick', initialRounds: 5 });
    fireEvent.click(screen.getByRole('button', { name: /Design with AI/ }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(showToast.mock.calls[0][0]).toBe('error');
    expect(brief().value).toBe('mine');
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    const v = onSubmit.mock.calls[0][0];
    expect(v.workflow).toBe('quick');
    expect(v.rounds).toBe(5);
    expect(v.brief).toBe('mine');
    expect(v.seats.map((s: CouncilSeat) => s.label)).toEqual(['Analyst']);
  });

  it('surfaces a failed request without touching the form', async () => {
    expandWithAi.mockRejectedValue(new Error('500 from /api/ai/expand'));
    renderForm({ initialBrief: 'mine' });
    fireEvent.click(screen.getByRole('button', { name: /Design with AI/ }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(showToast.mock.calls[0][0]).toBe('error');
    expect(brief().value).toBe('mine');
  });
});

describe('EditCouncil council tier', () => {
  it('names the council value on an inheriting seat instead of hedging', () => {
    council = makeCouncil({ backend: 'claude-code', model: 'anthropic/opus', panel: [seat({ backend: null, model: null })] });
    render(<EditCouncil councilId="c1" onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText('Runs on Claude Code (council)')).toBeTruthy();
    expect(screen.getByText('Uses opus (council)')).toBeTruthy();
    expect(screen.queryByText('Runs on the council harness, else Pi')).toBeNull();
  });

  it('sends the brief on save', async () => {
    council = makeCouncil({ brief: 'old brief' });
    render(<EditCouncil councilId="c1" onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(brief().value).toBe('old brief');
    fireEvent.change(brief(), { target: { value: 'new brief' } });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalled());
    expect(updateMutateAsync.mock.calls[0][0].patch.brief).toBe('new brief');
  });
});

/**
 * OPTIONAL workspace attachment. Most councils are personal decisions with no
 * directory at all, so the DEFAULT -- an untouched field submitting null -- is
 * the case that must never regress.
 */
describe('CouncilForm workspace attachment', () => {
  const wsField = () => screen.getByLabelText('Workspace directory') as HTMLInputElement;

  it('submits null when the user never touches it', () => {
    renderForm();
    expect(wsField().value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    expect(onSubmit.mock.calls[0][0].workspaceDir).toBeNull();
  });

  it('round-trips a directory through onSubmit', () => {
    renderForm();
    fireEvent.change(wsField(), { target: { value: 'E:/PROJECTS/exsecai' } });
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    expect(onSubmit.mock.calls[0][0].workspaceDir).toBe('E:/PROJECTS/exsecai');
  });

  it('prefills the directory a council is already attached to', () => {
    renderForm({ initialWorkspaceDir: 'E:/PROJECTS/app' });
    expect(wsField().value).toBe('E:/PROJECTS/app');
  });

  it('clears the attachment back to null', () => {
    renderForm({ initialWorkspaceDir: 'E:/PROJECTS/app' });
    fireEvent.click(screen.getByRole('button', { name: 'Clear workspace' }));
    expect(wsField().value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    expect(onSubmit.mock.calls[0][0].workspaceDir).toBeNull();
  });

  it('EditCouncil prefills and saves the attachment', async () => {
    council = makeCouncil({ workspaceDir: 'E:/PROJECTS/app' });
    render(<EditCouncil councilId="c1" onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect((screen.getByLabelText('Workspace directory') as HTMLInputElement).value).toBe('E:/PROJECTS/app');
    fireEvent.click(screen.getByRole('button', { name: 'Clear workspace' }));
    fireEvent.click(screen.getByRole('button', { name: /Save changes/ }));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalled());
    expect(updateMutateAsync.mock.calls[0][0].patch.workspaceDir).toBeNull();
  });
});

describe('CouncilForm round stepper', () => {
  it('names both stepper buttons and changes the round count', () => {
    renderForm({ initialRounds: 3 });
    fireEvent.click(screen.getByRole('button', { name: 'More rounds' }));
    fireEvent.click(screen.getByRole('button', { name: 'More rounds' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fewer rounds' }));
    fireEvent.click(screen.getByRole('button', { name: /Ask the council/ }));
    expect(onSubmit.mock.calls[0][0].rounds).toBe(4);
  });

  it('marks the selected workflow with aria-pressed', () => {
    renderForm({ initialWorkflow: 'quick' });
    expect(screen.getByRole('button', { name: 'Quick ask' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Full deliberation' }).getAttribute('aria-pressed')).toBe('false');
  });
});

describe('Cancel never throws a filled form away silently (BUILD-30)', () => {
  it('an untouched form cancels at once', async () => {
    const onCancel = vi.fn();
    renderForm({ onCancel });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(confirmFn).not.toHaveBeenCalled();
  });

  it('a changed form asks in the app dialog, and staying keeps it open', async () => {
    const onCancel = vi.fn();
    confirmFn.mockResolvedValue(false);
    renderForm({ onCancel });
    fireEvent.change(brief(), { target: { value: 'Some context' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(confirmFn).toHaveBeenCalledTimes(1));
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('the back button asks the same way, and confirming leaves', async () => {
    const onCancel = vi.fn();
    renderForm({ onCancel });
    fireEvent.change(brief(), { target: { value: 'Some context' } });
    fireEvent.click(screen.getByRole('button', { name: /Councils/ }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(confirmFn).toHaveBeenCalledTimes(1);
  });
});

describe('the dirty check is stable for seats that arrive without an id', () => {
  it('an untouched form whose seats had no id still cancels at once', async () => {
    const onCancel = vi.fn();
    renderForm({ onCancel, initialSeats: [{ ...seat(), id: '' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    expect(confirmFn).not.toHaveBeenCalled();
  });
});
