// @vitest-environment jsdom
/**
 * The agent picker's trigger and its actions are SIBLINGS: a button inside a
 * role="button" div is a nested interactive control (one tap target owning
 * another), and on a phone the inner 22px "..." could not be hit. The actions
 * go through the shared OverflowMenu.
 */
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
const compact = vi.hoisted(() => ({ on: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => compact.on, useIsCompact: () => compact.on }));

import AgentPicker from './AgentPicker';

afterEach(() => { cleanup(); compact.on = false; });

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

const AGENTS = [
  { name: 'admin-assistant', role: 'Helps with admin' },
  { name: 'coder', role: 'Writes code' },
];

function renderPicker(overrides: Partial<Parameters<typeof AgentPicker>[0]> = {}) {
  const props = {
    agents: AGENTS,
    selectedAgent: 'admin-assistant',
    onSelect: vi.fn(),
    defaultAgent: '',
    onToggleDefault: vi.fn(),
    onEdit: vi.fn(),
    ...overrides,
  };
  render(<AgentPicker {...props} />);
  return props;
}

describe('AgentPicker', () => {
  it('the trigger is a real button with no interactive element inside it', () => {
    renderPicker();
    const trigger = screen.getByRole('button', { name: 'admin-assistant' });
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.querySelector('button, [role="button"]')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens the searchable list and selects an agent', () => {
    const props = renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'admin-assistant' }));
    expect(screen.getByPlaceholderText('Search agents...')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'coder' }));
    expect(props.onSelect).toHaveBeenCalledWith('coder');
  });

  it('agent actions are an OverflowMenu beside the trigger', () => {
    const props = renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for admin-assistant' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set as default' }));
    expect(props.onToggleDefault).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for admin-assistant' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit agent' }));
    expect(props.onEdit).toHaveBeenCalledTimes(1);
  });

  it('says Remove default when the selected agent is the default', () => {
    renderPicker({ defaultAgent: 'admin-assistant' });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for admin-assistant' }));
    expect(screen.getByRole('menuitem', { name: 'Remove default' })).toBeTruthy();
  });

  it('draws no actions menu when no agent is selected', () => {
    renderPicker({ selectedAgent: '' });
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
  });
});

describe('AgentPicker on a phone (LIBB-13)', () => {
  it('opens as a bottom sheet and does not raise the keyboard', async () => {
    compact.on = true;
    const props = renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'admin-assistant' }));
    const sheet = screen.getByRole('dialog', { name: 'Choose an agent' });
    expect(sheet).toBeTruthy();
    // The sheet's focus trap focuses the FIRST focusable element (jsdom has no
    // layout, so the trap itself cannot be observed here): that must be a
    // button, never the search field, or a phone raises its keyboard.
    const first = sheet.querySelector('button, input, select, textarea, a[href]');
    expect(first?.tagName).toBe('BUTTON');
    expect(first?.textContent).toBe('Done');
    fireEvent.click(screen.getByRole('button', { name: /^coder/ }));
    expect(props.onSelect).toHaveBeenCalledWith('coder');
  });

  it('keeps the inline list and focuses its search with a mouse-width screen', async () => {
    renderPicker();
    fireEvent.click(screen.getByRole('button', { name: 'admin-assistant' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await new Promise(r => setTimeout(r, 10));
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Search agents...'));
  });
});
