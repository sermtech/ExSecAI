// @vitest-environment jsdom
// ONE harness+model picker in the composer (calm redesign D11, mock chat.html):
// a single button reading "pi", a middle dot, then the model, that opens a menu with a Harness
// switch, the model list, and the Fast mode row. Factory and Fast also stay
// inline while the composer is wide.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import ComposerPickers, { type ComposerPickersProps } from './ComposerPickers';
import { FULL_CHAT_CAPS } from '../../../lib/chat-surface-model';
import type { ModelInfo } from '../../../lib/types';

// DropdownMenu reads prefers-reduced-motion / pointer; jsdom has no matchMedia.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => cleanup());

const MODELS: ModelInfo[] = [
  { provider: 'pool', id: 'deepseek-v4', name: 'DeepSeek V4' } as ModelInfo,
  { provider: 'pool', id: 'glm-flash', name: 'GLM 5.3 Flash' } as ModelInfo,
];

function props(over: Partial<ComposerPickersProps> = {}): ComposerPickersProps {
  return {
    caps: FULL_CHAT_CAPS,
    isMobile: false,
    backend: 'pi',
    onBackendChange: vi.fn(),
    fastOverride: null,
    fastGlobal: false,
    onCycleFast: vi.fn(),
    chatModel: null,
    models: MODELS,
    onChangeModel: vi.fn(),
    factoryConfig: null,
    onFactoryConfigChange: vi.fn(),
    ...over,
  };
}

const picker = () => screen.getByRole('button', { name: /^Harness and model:/ });

describe('one harness and model picker', () => {
  it('is ONE button naming harness and model; there is no separate harness or model button', () => {
    render(<ComposerPickers {...props()} />);
    // The default is not known yet (the server answer is loading): it is still "Default".
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: pi, Default');
    expect(picker().textContent).toMatch(/pi\s*\u00b7\s*Default$/);
    expect(screen.queryByRole('button', { name: /^Agent harness/ })).toBeNull();
    expect(screen.queryAllByRole('button', { name: /Default/ }).filter((b) => b !== picker())).toEqual([]);
  });

  it('names what the default resolves to: "Default (<model>)" (chat UX F)', () => {
    render(<ComposerPickers {...props({ defaultModelSpec: 'pool/deepseek-v4' })} />);
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: pi, Default (DeepSeek V4)');
    expect(picker().textContent).toMatch(/pi\s*\u00b7\s*Default \(DeepSeek V4\)/);
  });

  it('a default the catalog cannot name is shown as its spec', () => {
    render(<ComposerPickers {...props({ defaultModelSpec: 'hub/unknown-model' })} />);
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: pi, Default (hub/unknown-model)');
  });

  it('says so when no default is configured anywhere (null from the server)', () => {
    render(<ComposerPickers {...props({ defaultModelSpec: null })} />);
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: pi, No default model');
  });

  it('names a pinned model', () => {
    render(<ComposerPickers {...props({ chatModel: 'pool/glm-flash' })} />);
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: pi, GLM 5.3 Flash');
  });

  it('a phone names the harness too, kept short; the accessible name says it in full (chat UX F)', () => {
    render(<ComposerPickers {...props({ isMobile: true, defaultModelSpec: 'pool/deepseek-v4' })} />);
    expect(picker().textContent).toMatch(/^pi\s*\u00b7\s*Default$/);
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: pi, Default (DeepSeek V4)');
  });

  it('a phone on Claude Code reads "Claude - Default"', () => {
    render(<ComposerPickers {...props({ isMobile: true, backend: 'claude-code' })} />);
    expect(picker().textContent).toMatch(/^Claude\s*\u00b7\s*Default$/);
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: Claude Code, Claude Code default');
  });

  it('a phone with a pinned model names harness and model', () => {
    render(<ComposerPickers {...props({ isMobile: true, chatModel: 'pool/glm-flash' })} />);
    expect(picker().textContent).toMatch(/^pi\s*\u00b7\s*GLM 5.3 Flash$/);
  });

  it('opens a menu with a Harness switch and the model list', () => {
    const onBackendChange = vi.fn();
    render(<ComposerPickers {...props({ onBackendChange })} />);
    fireEvent.click(picker());
    const menu = screen.getByRole('menu', { name: 'Harness and model' });
    expect(within(menu).getByText('Harness')).toBeTruthy();
    expect(within(menu).getByText('Model')).toBeTruthy();
    expect(within(menu).getByText('GLM 5.3 Flash')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Claude Code' }));
    expect(onBackendChange).toHaveBeenCalledWith('claude-code');
  });

  it('picking a model sets it and closes the menu', () => {
    const onChangeModel = vi.fn();
    render(<ComposerPickers {...props({ onChangeModel })} />);
    fireEvent.click(picker());
    fireEvent.click(within(screen.getByRole('menu', { name: 'Harness and model' })).getByText('GLM 5.3 Flash'));
    expect(onChangeModel).toHaveBeenCalledWith('pool/glm-flash');
    expect(screen.queryByRole('menu', { name: 'Harness and model' })).toBeNull();
  });

  it('Claude Code takes a typed model in the same menu', () => {
    render(<ComposerPickers {...props({ backend: 'claude-code' })} />);
    // No model: Claude Code runs its own built-in default, which nothing here can name.
    expect(picker().getAttribute('aria-label')).toBe('Harness and model: Claude Code, Claude Code default');
    expect(picker().textContent).toBe('Claude Code default');
    fireEvent.click(picker());
    const menu = screen.getByRole('menu', { name: 'Harness and model' });
    // ClaudeCodeModelInput: aliases plus "Custom...", which opens the typed field.
    expect(within(menu).getByText('Custom...')).toBeTruthy();
    expect(within(menu).queryByRole('textbox', { name: 'Search models' })).toBeNull();
  });

  it('Escape closes it and gives the caret back to the trigger (CHAT-06)', () => {
    render(<ComposerPickers {...props()} />);
    fireEvent.click(picker());
    const menu = screen.getByRole('menu', { name: 'Harness and model' });
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: 'Harness and model' })).toBeNull();
    expect(document.activeElement).toBe(picker());
  });

  it('carries a Fast mode row that cycles and keeps the menu open', () => {
    const onCycleFast = vi.fn();
    render(<ComposerPickers {...props({ onCycleFast })} />);
    fireEvent.click(picker());
    const menu = screen.getByRole('menu', { name: 'Harness and model' });
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Fast mode/ }));
    expect(onCycleFast).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Harness and model' })).not.toBeNull();
  });

  it('keeps Factory and Fast inline for a wide composer, behind the 30rem container gate', () => {
    render(<ComposerPickers {...props()} />);
    const factory = screen.getByRole('button', { name: /^Factory pipeline:/ });
    expect(factory.closest('.\\@\\[30rem\\]\\:contents')).not.toBeNull();
    const fast = screen.getByRole('button', { name: /^Fast mode: auto/ });
    expect(fast.closest('.\\@\\[30rem\\]\\:contents')).not.toBeNull();
  });

  it('the picker is neutral (never accent-filled) and 44px on a finger', () => {
    render(<ComposerPickers {...props()} />);
    expect(picker().className).not.toMatch(/(?<![\w-])bg-accent(?![\w/-])/);
    expect(picker().className).toContain('coarse:min-h-11');
  });
});
