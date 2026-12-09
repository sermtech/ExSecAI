// @vitest-environment jsdom
/**
 * Seat-level end of the councils cascade. A seat may PIN its harness/model or
 * INHERIT the council's. Existing councils on disk all carry a literal
 * backend:'pi' on every seat, so without a way to write null back the
 * council-level tier would be unreachable config.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { SeatEditor } from './SeatEditor';
import { normalizeDraft } from './council-meta';
import type { CouncilSeat, ModelInfo } from '../../lib/types';

const expandWithAi = vi.fn();
const showToast = vi.fn();
vi.mock('../../lib/api/ai-expand', () => ({ expandWithAi: (...a: unknown[]) => expandWithAi(...a) }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../../hooks/useSkills', () => ({ useSkills: () => ({ data: [] }) }));
vi.mock('../../hooks/useSettings', () => ({
  useSettings: () => ({ data: { default_model: 'zen_bridge/deepseek-v4-flash-free' } }),
}));

const MODELS: ModelInfo[] = [
  { provider: 'openai', id: 'gpt-x', name: 'GPT X', api: 'openai-completions', reasoning: false },
];

const seat = (over: Partial<CouncilSeat> = {}): CouncilSeat =>
  ({ ...normalizeDraft({ label: 'Analyst', persona: 'You are an analyst.' }), id: 'seat-1', ...over });

beforeEach(() => { expandWithAi.mockReset(); showToast.mockReset(); });
afterEach(cleanup);

describe('SeatEditor "Refine with AI"', () => {
  const renderSeat = (onChange = vi.fn()) => {
    render(
      <SeatEditor
        seats={[seat({ label: 'Analyst', persona: 'Old persona.', temperature: 0.7 })]}
        onChange={onChange} models={MODELS} question="Should we rewrite billing in Go?"
      />,
    );
    return onChange;
  };

  it('replaces ONLY the persona, never the label or the temperature', async () => {
    expandWithAi.mockResolvedValue({ result: { persona: 'A refined persona.', label: 'Renamed', temperature: 0.1 }, model: 'm' });
    const onChange = renderSeat();
    fireEvent.click(screen.getByRole('button', { name: /Refine with AI/ }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const next = onChange.mock.calls[0][0][0] as CouncilSeat;
    expect(next.persona).toBe('A refined persona.');
    expect(next.label).toBe('Analyst');
    expect(next.temperature).toBe(0.7);
  });

  it('sends the seat, its current persona and the council question to the model', async () => {
    expandWithAi.mockResolvedValue({ result: { persona: 'x' }, model: 'm' });
    renderSeat();
    fireEvent.click(screen.getByRole('button', { name: /Refine with AI/ }));
    await waitFor(() => expect(expandWithAi).toHaveBeenCalled());
    expect(expandWithAi.mock.calls[0][0]).toBe('persona');
    const sent = expandWithAi.mock.calls[0][1] as string;
    expect(sent).toContain('Analyst');
    expect(sent).toContain('Old persona.');
    expect(sent).toContain('Should we rewrite billing in Go?');
  });

  it('leaves the seat untouched when the model returns no persona', async () => {
    expandWithAi.mockResolvedValue({ result: { label: 'Renamed' }, model: 'm' });
    const onChange = renderSeat();
    fireEvent.click(screen.getByRole('button', { name: /Refine with AI/ }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(showToast.mock.calls[0][0]).toBe('error');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('leaves the seat untouched when the request fails', async () => {
    expandWithAi.mockRejectedValue(new Error('500 from /api/ai/expand'));
    const onChange = renderSeat();
    fireEvent.click(screen.getByRole('button', { name: /Refine with AI/ }));
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(showToast.mock.calls[0][0]).toBe('error');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('SeatEditor cascade', () => {
  it('normalizeDraft keeps an explicit null backend as inherit and an absent one as pi', () => {
    expect(normalizeDraft({ label: 'A', persona: '', backend: null }).backend).toBeNull();
    expect(normalizeDraft({ label: 'A', persona: '' }).backend).toBe('pi');
    expect(normalizeDraft({ label: 'A', persona: '', backend: 'claude' }).backend).toBe('claude');
  });

  it('writes null when the backend is set to Inherit', () => {
    const onChange = vi.fn();
    render(<SeatEditor seats={[seat({ backend: 'pi' })]} onChange={onChange} models={MODELS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Inherit' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0][0].backend).toBeNull();
  });

  it('shows the council resolved harness and model on a seat that inherits', () => {
    render(
      <SeatEditor
        seats={[seat({ backend: null, model: null })]}
        onChange={vi.fn()}
        models={MODELS}
        council={{ backend: 'claude-code', model: null }}
      />,
    );
    expect(screen.getByText('Runs on Claude Code (council)')).toBeTruthy();
    expect(screen.getByText('Uses deepseek-v4-flash-free (Settings default)')).toBeTruthy();
  });

  it('hedges rather than lies when the council tier is unknown', () => {
    // The create/edit form has no council-level value to hand, so an inheriting
    // seat must NOT claim the Settings default -- the council may pin its own.
    render(<SeatEditor seats={[seat({ backend: null, model: null })]} onChange={vi.fn()} models={MODELS} />);
    expect(screen.getByText('Runs on the council harness, else Pi')).toBeTruthy();
    expect(screen.getByText('Uses the council model, else deepseek-v4-flash-free (Settings default)')).toBeTruthy();
  });

  it('leaves a pinned seat on its own values when the council value changes', () => {
    const pinned = seat({ backend: 'pi', model: 'openai/gpt-x' });
    const { rerender } = render(
      <SeatEditor seats={[pinned]} onChange={vi.fn()} models={MODELS} council={{ backend: null, model: null }} />,
    );
    expect(screen.getByText('Runs on Pi (this seat)')).toBeTruthy();
    expect(screen.getByText('Uses gpt-x (this seat)')).toBeTruthy();
    rerender(
      <SeatEditor
        seats={[pinned]} onChange={vi.fn()} models={MODELS}
        council={{ backend: 'claude-code', model: 'anthropic/opus' }}
      />,
    );
    expect(screen.getByText('Runs on Pi (this seat)')).toBeTruthy();
    expect(screen.getByText('Uses gpt-x (this seat)')).toBeTruthy();
  });

  it('clears a pinned model back to inherit', () => {
    const onChange = vi.fn();
    render(
      <SeatEditor
        seats={[seat({ model: 'openai/gpt-x' })]} onChange={onChange} models={MODELS}
        council={{ backend: null, model: 'anthropic/opus' }}
      />,
    );
    fireEvent.click(screen.getByText('openai/GPT X'));
    fireEvent.click(screen.getByText('Inherit from the council'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0][0].model).toBeNull();
  });
});

// Design-system P5 (2026-10-20): every icon-only control has a name, and a
// segmented choice says which option is on without relying on colour.
describe('SeatEditor accessible controls', () => {
  it('names the expand toggle and reports whether the seat is open', () => {
    render(<SeatEditor seats={[seat()]} onChange={vi.fn()} models={MODELS} />);
    const toggle = screen.getByRole('button', { name: 'Collapse Analyst' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Expand Analyst' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('marks the selected segment with aria-pressed', () => {
    render(<SeatEditor seats={[seat({ backend: 'pi', tools: 'read-only' })]} onChange={vi.fn()} models={MODELS} />);
    expect(screen.getByRole('button', { name: 'Pi' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Inherit' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Read-only' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('names the remove button on an attached skill and removes only that skill', () => {
    const onChange = vi.fn();
    render(<SeatEditor seats={[seat({ skills: ['ckb', 'zg'] })]} onChange={onChange} models={MODELS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove skill ckb' }));
    expect(onChange.mock.calls[0][0][0].skills).toEqual(['zg']);
  });
});
