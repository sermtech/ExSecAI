// @vitest-environment jsdom
// The calm composer (docs/design/calm-redesign/BRIEF.md): one roomy box with a
// toolbar -- "+" (files, screenshot, watch my screen), the surface's pickers,
// the mic (an icon, owner 2026-10-27) and a round send -- and a keyboard hint below it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import ChatInputBar, { type ChatInputBarProps } from './ChatInputBar';

vi.mock('../VoiceInput', () => ({ default: (props: Record<string, unknown>) => <button type="button" title="mic" data-props={Object.keys(props).join(',')} /> }));

// The page walker needs a real layout engine; the capture is faked at its seam.
const { dehydrateMock } = vi.hoisted(() => ({
  dehydrateMock: vi.fn(async () => ({
    url: 'http://127.0.0.1:5191/', title: 'Home - ExSecAI', count: 1, truncated: false,
    elements: [{ index: 0, tag: 'button', label: 'New task', text: 'New task' }],
  })),
}));
vi.mock('../../lib/dehydrate', () => ({ dehydratePage: dehydrateMock }));

// DropdownMenu's spring reads prefers-reduced-motion; jsdom has no matchMedia.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => cleanup());

function props(over: Partial<ChatInputBarProps> = {}): ChatInputBarProps {
  return {
    input: 'x', isConnected: true, isStreaming: false, isMobile: false,
    hasAttachments: false, attachments: [], isDragOver: false,
    textareaRef: { current: null }, fileInputRef: { current: null },
    onInputChange: vi.fn(), onKeyDown: vi.fn(), onPaste: vi.fn(), onSend: vi.fn(),
    onAbort: vi.fn(), onFilePick: vi.fn(), onFileInputChange: vi.fn(),
    onRemoveAttachment: vi.fn(), onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn(),
    onVoiceTextUpdate: vi.fn(), onVoiceAutoSend: vi.fn(), onOpenVoiceSettings: vi.fn(),
    ...over,
  };
}

describe('the "+" control', () => {
  it('is the paperclip itself where files are the only way in (a phone)', () => {
    const onFilePick = vi.fn();
    render(<ChatInputBar {...props({ onFilePick })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    expect(onFilePick).toHaveBeenCalledTimes(1);
  });

  it('opens a menu with files, screenshot and watch my screen where the platform has them', () => {
    const onFilePick = vi.fn();
    const onScreenCapture = vi.fn();
    const onToggle = vi.fn();
    render(<ChatInputBar {...props({ onFilePick, onScreenCapture, screenShare: { active: false, onToggle } })} />);
    fireEvent.click(screen.getByRole('button', { name: /Add files, a screenshot or your screen/ }));
    fireEvent.click(screen.getByTitle(/Attach a screenshot/));
    expect(onScreenCapture).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Add files, a screenshot or your screen/ }));
    fireEvent.click(screen.getByTitle(/Watch my screen/));
    expect(onToggle).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Add files, a screenshot or your screen/ }));
    fireEvent.click(screen.getByTitle(/^Attach files/));
    expect(onFilePick).toHaveBeenCalledTimes(1);
  });
});

describe('Attach current view lives in "+" (D11)', () => {
  it('makes "+" a menu even where files are otherwise the only way in, and stages the view', async () => {
    const onStage = vi.fn();
    const onFilePick = vi.fn();
    render(<ChatInputBar {...props({ onFilePick, attachView: { onStage } })} />);
    // No bare paperclip any more: "+" opens the menu.
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Add files/ }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('separator')).toBeTruthy();
    const items = within(menu).getAllByRole('menuitem');
    expect(items[items.length - 1].textContent).toContain('Attach current view');
    fireEvent.click(items[items.length - 1]);
    await waitFor(() => expect(onStage).toHaveBeenCalledTimes(1));
    expect(onStage.mock.calls[0][0]).toContain('New task');
    // Files are still one row of the same menu.
    fireEvent.click(screen.getByRole('button', { name: /^Add files/ }));
    fireEvent.click(screen.getByTitle(/^Attach files/));
    expect(onFilePick).toHaveBeenCalledTimes(1);
  });

  it('a failed capture stays visible next to the composer', async () => {
    dehydrateMock.mockRejectedValueOnce(new Error('walker failed'));
    render(<ChatInputBar {...props({ attachView: { onStage: vi.fn() } })} />);
    fireEvent.click(screen.getByRole('button', { name: /^Add files/ }));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    fireEvent.click(items[items.length - 1]);
    expect((await screen.findByRole('alert')).textContent).toContain('walker failed');
  });

  it('without attachView there is no such row', () => {
    render(<ChatInputBar {...props({ onScreenCapture: vi.fn() })} />);
    fireEvent.click(screen.getByRole('button', { name: /^Add files/ }));
    expect(screen.queryByText('Attach current view')).toBeNull();
  });
});

describe('the toolbar and hint', () => {
  it('Send and Stop are ink (bg-fg text-bg), never the accent', () => {
    const { rerender } = render(<ChatInputBar {...props()} />);
    const send = screen.getByTitle('Send (Enter)');
    expect(send.className).toContain('bg-fg');
    expect(send.className).toContain('text-bg');
    rerender(<ChatInputBar {...props({ isStreaming: true })} />);
    const stop = screen.getByTitle(/^Stop/);
    expect(stop.className).toContain('bg-fg');
    expect(stop.className).toContain('text-bg');
    expect(stop.className).not.toMatch(/(?<![\w-])bg-accent(?![\w/-])/);
  });

  it('draws the surface pickers and the mic, with no words on it', () => {
    render(<ChatInputBar {...props({ tools: <span data-testid="pickers" /> })} />);
    expect(screen.getByTestId('pickers')).toBeTruthy();
    expect(screen.getByTitle('mic').getAttribute('data-props')).not.toMatch(/\blabel\b/);
  });

  it('send is never accent-filled', () => {
    render(<ChatInputBar {...props()} />);
    expect(screen.getByTitle('Send (Enter)').className).not.toMatch(/(?<![\w-])bg-accent(?![\w/-])/);
  });

  it('a commands hint names Enter, Shift+Enter, / and @, and is hidden on touch', () => {
    const { container } = render(<ChatInputBar {...props({ hint: 'commands' })} />);
    const hint = screen.getByText(/Enter to send/);
    expect(hint.textContent).toContain('Shift+Enter for a new line');
    expect(hint.textContent).toContain('/ for commands');
    expect(hint.textContent).toContain('@ to mention an agent, skill, prompt or file');
    expect(hint.className).toContain('coarse:hidden');
    expect(container.querySelector('textarea')?.getAttribute('placeholder')).toBe('Message the agent');
  });

  it('without a hint the placeholder keeps its Ctrl+V tip and no hint line is drawn', () => {
    const { container } = render(<ChatInputBar {...props()} />);
    expect(screen.queryByText(/Enter to send/)).toBeNull();
    expect(container.querySelector('textarea')?.getAttribute('placeholder')).toContain('Ctrl+V');
  });
});
