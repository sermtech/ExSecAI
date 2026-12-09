// @vitest-environment jsdom
/**
 * The wizard could create PRD, Evolve and GAN loops only, although POST
 * /api/ralph-loops already creates a goal loop from { mode: 'goal', goalContent,
 * judge } (ralph-loop-service#_createGoalLoop requires "## Goal" and "## Success
 * Criteria"). The Goal loop card closes that gap through the SAME create mutation.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const mutate = vi.fn();
vi.mock('../../hooks/useRalphLoops', () => ({
  useRalphLoopTemplates: () => ({ data: [] }),
  useCreateRalphLoop: () => ({ mutate, isPending: false }),
}));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [] }) }));
vi.mock('../ModelPicker', () => ({ default: () => <div data-testid="model-picker" /> }));
vi.mock('../ClaudeCodeModelInput', () => ({ default: () => <div /> }));
vi.mock('../markdown/MarkdownEditor', () => ({
  default: ({ content, onChange, filePath }: { content: string; onChange: (v: string) => void; filePath: string }) => (
    <textarea aria-label={filePath} value={content} onChange={e => onChange(e.target.value)} />
  ),
}));

import { NewLoopFlow } from './NewLoopFlow';

afterEach(() => { cleanup(); mutate.mockReset(); });

function toGoalStep() {
  fireEvent.click(screen.getByRole('button', { name: /Goal loop/i }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ship it' } });
  fireEvent.change(screen.getByLabelText('Target directory'), { target: { value: 'E:/proj' } });
  fireEvent.click(screen.getByRole('button', { name: /Next: goal definition/i }));
}

describe('NewLoopFlow goal loop', () => {
  it('offers a Goal loop card beside PRD, Evolve and GAN', () => {
    render(<NewLoopFlow onClose={vi.fn()} />);
    for (const name of [/PRD loop/i, /Evolve loop/i, /GAN loop/i, /Goal loop/i]) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
  });

  it('creates a goal loop with goal.md content and the judge setting', () => {
    render(<NewLoopFlow onClose={vi.fn()} />);
    toGoalStep();
    const editor = screen.getByLabelText('goal.md') as HTMLTextAreaElement;
    expect(editor.value).toMatch(/^## Goal/m);
    expect(editor.value).toMatch(/^## Success Criteria/m);
    fireEvent.click(screen.getByRole('checkbox', { name: /LLM judge/i }));
    fireEvent.click(screen.getByRole('button', { name: /Create goal loop/i }));
    expect(mutate).toHaveBeenCalledTimes(1);
    const input = mutate.mock.calls[0][0];
    expect(input).toMatchObject({ name: 'Ship it', directory: 'E:/proj', mode: 'goal', judge: true });
    expect(input.goalContent).toMatch(/## Success Criteria/);
  });

  it('refuses to create a goal loop whose definition lacks the required sections', () => {
    render(<NewLoopFlow onClose={vi.fn()} />);
    toGoalStep();
    fireEvent.change(screen.getByLabelText('goal.md'), { target: { value: '## Goal\nonly a goal' } });
    const create = screen.getByRole('button', { name: /Create goal loop/i }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(screen.getByText(/needs a "## Success Criteria" section/)).toBeTruthy();
    fireEvent.click(create);
    expect(mutate).not.toHaveBeenCalled();
  });
});
