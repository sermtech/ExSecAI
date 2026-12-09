// @vitest-environment jsdom
/**
 * The shared harness + model control. It was extracted out of AgentLaneHeader
 * when the councils cascade gained a second consumer, so it is tested here on
 * its own rather than through either header.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { createPortal } from 'react-dom';
import BackendModelControl, { Popover } from './BackendModelControl';
import type { ModelInfo } from '../../../lib/types';

const MODELS: ModelInfo[] = [
  { provider: 'openai', id: 'gpt-x', name: 'GPT X', api: 'openai-completions', reasoning: false },
];

function setup(over: Partial<React.ComponentProps<typeof BackendModelControl>> = {}) {
  const onBackendChange = vi.fn();
  const onModelChange = vi.fn();
  const onModelOpenChange = vi.fn();
  render(
    <BackendModelControl
      backend={over.backend ?? 'pi'}
      onBackendChange={onBackendChange}
      model={over.model ?? null}
      onModelChange={onModelChange}
      models={MODELS}
      modelOpen={over.modelOpen ?? false}
      onModelOpenChange={onModelOpenChange}
      {...over}
    />,
  );
  return { onBackendChange, onModelChange, onModelOpenChange };
}

afterEach(cleanup);

describe('BackendModelControl', () => {
  it('renders the Pi model picker when the backend is pi', () => {
    setup({ backend: 'pi', modelOpen: true });
    expect(screen.getByText('Default')).toBeTruthy();
    expect(screen.queryByText('Claude Code default')).toBeNull();
  });

  it('renders the Claude Code model input when the backend is claude-code', () => {
    setup({ backend: 'claude-code', modelOpen: true });
    expect(screen.getByText('Claude Code default')).toBeTruthy();
  });

  it('reports a backend change only when a different backend is picked', () => {
    const { onBackendChange } = setup({ backend: 'pi' });
    fireEvent.click(screen.getByRole('button', { name: 'Pi' }));
    expect(onBackendChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }));
    expect(onBackendChange).toHaveBeenCalledWith('claude-code');
  });

  it('disables every control when disabled is set', () => {
    setup({ disabled: true });
    expect(screen.getByRole('button', { name: 'Pi' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Claude Code' })).toHaveProperty('disabled', true);
    expect(screen.getByTitle('Model')).toHaveProperty('disabled', true);
  });

  it('uses the caller supplied model button label', () => {
    setup({ modelButtonLabel: 'Model: deepseek-v4-flash-free' });
    expect(screen.getByText('Model: deepseek-v4-flash-free')).toBeTruthy();
  });
});

/**
 * THE BUG THIS PINS made the council's model unchangeable with a mouse, and it
 * is worth stating in full because nothing about it looks wrong in either file.
 *
 * Popover closed on any document `mousedown` landing outside its own div.
 * ModelPicker renders its list through `createPortal` into document.body, so a
 * model option is a React DESCENDANT but a DOM SIBLING -- outside by that test.
 * Pressing the mouse on an option therefore closed the popover and unmounted
 * the option before the `click` could fire, so `onModelChange` never ran and no
 * request was ever made. Verified in real Chrome: a real mouse click saved
 * nothing, while a programmatic `.click()` (which fires no mousedown) saved
 * correctly.
 *
 * Only the Pi picker portals, which is why the Claude Code field was fine and
 * why seat-level pickers -- a bare ModelPicker with no Popover around it -- were
 * fine too.
 */
describe('Popover with portaled children', () => {
  it('stays open when the mousedown lands in a portaled descendant', () => {
    const onClose = vi.fn();
    render(
      <Popover open onClose={onClose}>
        {/* createPortal, not a plain child, and that is the entire point: the
            first version of this test nested the marked div INSIDE the popover,
            where `ref.current.contains(target)` already returns true, so it
            passed with or without the fix. A portal puts the node in
            document.body -- a React descendant that is a DOM sibling -- which is
            the only arrangement that exercises the check. */}
        {createPortal(
          <div data-popover-portal=""><button>a model option</button></div>,
          document.body,
        )}
      </Popover>,
    );
    const option = screen.getByRole('button', { name: 'a model option' });
    expect(document.body.contains(option)).toBe(true);
    fireEvent.mouseDown(option);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('still closes on a genuine outside mousedown', () => {
    const onClose = vi.fn();
    render(
      <>
        <button>somewhere else</button>
        <Popover open onClose={onClose}><span>inside</span></Popover>
      </>,
    );
    fireEvent.mouseDown(screen.getByRole('button', { name: 'somewhere else' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close when the mousedown is inside the popover itself', () => {
    const onClose = vi.fn();
    render(
      <Popover open onClose={onClose}><button>inner</button></Popover>,
    );
    fireEvent.mouseDown(screen.getByRole('button', { name: 'inner' }));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('BackendModelControl touch sizing', () => {
  const cls = (el: HTMLElement) => (el.getAttribute('class') ?? '').split(/\s+/);

  it('every control is 44px tall on a finger and owns a square WebKit hit layer', () => {
    setup({ backend: 'pi' });
    for (const name of ['Pi', 'Claude Code', 'Model']) {
      const c = cls(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
      expect(c).toEqual(expect.arrayContaining(['coarse:min-h-11', 'coarse:min-w-11', 'relative', 'before:absolute', "before:content-['']", 'before:-inset-px']));
    }
  });

  it('the active backend reports aria-pressed', () => {
    setup({ backend: 'claude-code' });
    expect(screen.getByRole('button', { name: 'Claude Code' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Pi' }).getAttribute('aria-pressed')).toBe('false');
  });
});

describe('Popover surface', () => {
  it('is opaque in every theme: the surface tint layered over the solid page colour', () => {
    const { container } = render(<Popover open onClose={() => {}}><span>inside</span></Popover>);
    const panel = container.firstElementChild as HTMLElement;
    const c = (panel.getAttribute('class') ?? '').split(/\s+/);
    expect(c).toContain('[background:linear-gradient(var(--bg-secondary),var(--bg-secondary)),var(--bg-primary)]');
    expect(c).not.toContain('bg-[var(--bg-secondary)]');
  });
});
