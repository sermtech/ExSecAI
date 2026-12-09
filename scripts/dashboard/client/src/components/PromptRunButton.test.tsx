// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import PromptRunButton from './PromptRunButton';
import type { ChatDestination, PromptRunTarget } from '../lib/prompt-run-target';
import { installMatchMedia } from '../test-utils/chat-surface-fixtures';

const h = vi.hoisted(() => ({
  destination: null as ChatDestination | null,
  target: 'current' as PromptRunTarget,
  setTarget: vi.fn(),
}));
vi.mock('../hooks/useChatTrigger', () => ({ useChatTrigger: () => ({ destination: h.destination }) }));
vi.mock('../hooks/useSettings', () => ({ usePromptRunTarget: () => ({ target: h.target, setTarget: h.setTarget }) }));

const AGENT: ChatDestination = {
  kind: 'agent', workspaceId: 'fw-work', chatId: 'ac-1', projectName: 'fw-work', label: 'fw-work / Fix login', harness: 'pi',
};
const TERMINAL: ChatDestination = { kind: 'terminal', projectId: 'fw-work', projectName: 'fw-work', label: 'fw-work / T1', harness: 'pi' };

function setup() {
  const onRun = vi.fn();
  const onCompose = vi.fn();
  render(<PromptRunButton promptTitle="Standup" onRun={onRun} onCompose={onCompose} />);
  return { onRun, onCompose };
}
const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Choose where to run Standup' }));

beforeEach(() => {
  installMatchMedia(false);
  h.destination = AGENT;
  h.target = 'current';
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('PromptRunButton', () => {
  it('a plain click runs in the remembered target, and the button names where that is', () => {
    const { onRun } = setup();
    const run = screen.getByRole('button', { name: 'Run Standup in fw-work / Fix login' });
    fireEvent.click(run);
    expect(onRun).toHaveBeenCalledWith('current');
  });

  it('Shift+click starts a new chat; Alt+click only fills the composer', () => {
    const { onRun, onCompose } = setup();
    const run = screen.getByRole('button', { name: /^Run Standup in/ });
    fireEvent.click(run, { shiftKey: true });
    expect(onRun).toHaveBeenLastCalledWith('new');
    fireEvent.click(run, { altKey: true });
    expect(onCompose).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it('the menu offers the three targets, marks the remembered one, and a pick runs there AND becomes the default', () => {
    const { onRun } = setup();
    openMenu();
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringContaining('fw-work / Fix login'),
      expect.stringContaining('General chat'),
      expect.stringContaining('in fw-work'),
    ]);
    expect(items[0].getAttribute('aria-checked')).toBe('true');
    fireEvent.click(items[1]);
    expect(h.setTarget).toHaveBeenCalledWith('general');
    expect(onRun).toHaveBeenCalledWith('general');
  });

  it('the menu carries Add to composer', () => {
    const { onCompose } = setup();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Add to composer/ }));
    expect(onCompose).toHaveBeenCalledTimes(1);
  });

  it('on a terminal, Current chat is disabled and says why; a plain click still reaches the caller, which refuses it out loud', () => {
    h.destination = TERMINAL;
    const { onRun } = setup();
    openMenu();
    const current = screen.getAllByRole('menuitemradio')[0] as HTMLButtonElement;
    expect(current.disabled).toBe(true);
    expect(current.title).toMatch(/terminal/i);
    // The plain click still goes through onRun, where useRunPrompt refuses it out loud.
    fireEvent.click(screen.getByRole('button', { name: /^Run Standup in/ }));
    expect(onRun).toHaveBeenCalledWith('current');
  });
});
