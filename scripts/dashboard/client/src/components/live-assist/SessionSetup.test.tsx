// @vitest-environment jsdom
/**
 * Session setup on a phone: the collapsed Advanced summary is ONE control (the
 * four summary chips each did exactly what the Advanced toggle does, as four
 * 22px targets), the radios are whole-row targets, and the skill picker is the
 * shared DropdownMenu.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import SessionSetup from './SessionSetup';

vi.mock('../../lib/api', () => ({
  fetchAgents: async () => [{ name: 'admin-assistant', role: 'Helps' }],
  fetchSkills: async () => [{ name: 'google-all' }, { name: 'telegram' }],
}));
const updateStt = vi.fn();
vi.mock('../../hooks/useSttSettings', () => ({
  useSttSettings: () => [{ vadMode: 'auto' }, updateStt],
}));
vi.mock('../../hooks/useVoiceConfig', () => ({ useVoiceConfig: () => ({ language: 'en-US' }) }));
vi.mock('../../hooks/useModels', () => ({ useModels: () => ({ models: [] }) }));
vi.mock('../ModelPicker', () => ({ default: () => <div data-testid="model-picker" /> }));
vi.mock('../AgentEditorModal', () => ({ default: () => null }));

afterEach(cleanup);
beforeEach(() => { localStorage.clear(); updateStt.mockClear(); });
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView = () => {};
});

function renderSetup(onStart = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionSetup onStart={onStart} />
    </QueryClientProvider>,
  );
  return onStart;
}

describe('SessionSetup', () => {
  it('collapsed, the Advanced toggle carries the summary and is the only control for it', () => {
    renderSetup();
    const toggle = screen.getByRole('button', { name: /Advanced/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('Sliding');
    expect(toggle.textContent).toContain('en-US');
    expect(toggle.textContent).toContain('Auto VAD');
    expect(toggle.textContent).toContain('0 skills');
    // No separate chip buttons repeating the same action.
    expect(screen.queryByRole('button', { name: 'Sliding' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Advanced/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('radio', { name: /Sliding context/ })).toBeTruthy();
  });

  it('agent mode radios are named by their row and switch the editor', () => {
    renderSetup();
    fireEvent.click(screen.getByRole('radio', { name: 'Custom description' }));
    expect(screen.getByPlaceholderText(/Describe the agent/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Use existing agent' }));
    expect(screen.queryByPlaceholderText(/Describe the agent/)).toBeNull();
  });

  it('the session label is a labelled field', () => {
    renderSetup();
    expect(screen.getByLabelText('Session label (optional)')).toBeTruthy();
  });

  it('push-to-talk radio writes the stt setting', () => {
    renderSetup();
    fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    fireEvent.click(screen.getByRole('radio', { name: /Push-to-talk/ }));
    expect(updateStt).toHaveBeenCalledWith({ vadMode: 'push-to-talk' });
  });

  it('adds a skill from the menu and removes it by its named button', async () => {
    renderSetup();
    fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add skill' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'telegram' }));
    expect(screen.getByText('telegram')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove skill telegram' }));
    expect(screen.queryByText('telegram')).toBeNull();
  });

  it('starts with the selected agent', async () => {
    const onStart = renderSetup();
    await screen.findByRole('button', { name: 'admin-assistant' });
    fireEvent.click(screen.getByRole('button', { name: /Start Live Assist/ }));
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ agentName: 'admin-assistant', sessionMode: 'sliding' }));
  });
});
