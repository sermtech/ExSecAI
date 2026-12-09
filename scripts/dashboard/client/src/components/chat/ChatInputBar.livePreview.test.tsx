// @vitest-environment jsdom
// The live dictation preview (docs/plans/2026-10-29-composer-live-dictation-preview.md):
// the words being recognised show IN the input box, where they will land, and are
// never part of the input value.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import ChatInputBar, { type ChatInputBarProps } from './ChatInputBar';
import type { LivePreview } from '../../lib/livePreview';

// The mic is faked at its seam: the test drives what it reports.
const mic = vi.hoisted(() => ({ report: null as null | ((p: LivePreview | null) => void) }));
vi.mock('../VoiceInput', () => ({
  default: (props: { onLivePreview?: (p: LivePreview | null) => void }) => {
    mic.report = props.onLivePreview ?? null;
    return <button type="button" title="mic" />;
  },
}));
vi.mock('./AttachViewChip', () => ({ useAttachView: () => ({ phase: 'idle', error: null, attach: vi.fn() }) }));

afterEach(() => { cleanup(); mic.report = null; });

function props(over: Partial<ChatInputBarProps> = {}): ChatInputBarProps {
  return {
    input: '', isConnected: true, isStreaming: false, isMobile: false,
    hasAttachments: false, attachments: [], isDragOver: false,
    textareaRef: { current: null }, fileInputRef: { current: null },
    onInputChange: vi.fn(), onKeyDown: vi.fn(), onPaste: vi.fn(), onSend: vi.fn(),
    onAbort: vi.fn(), onFilePick: vi.fn(), onFileInputChange: vi.fn(),
    onRemoveAttachment: vi.fn(), onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn(),
    onVoiceTextUpdate: vi.fn(), onVoiceAutoSend: vi.fn(), onOpenVoiceSettings: vi.fn(),
    ...over,
  };
}

const textarea = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const ghost = () => screen.queryByTestId('live-preview-ghost');
const mirror = () => screen.queryByTestId('live-preview-mirror');
const report = (p: LivePreview | null) => act(() => { mic.report!(p); });

describe('composer live dictation preview', () => {
  it('shows nothing while no partial is live', () => {
    render(<ChatInputBar {...props({ input: 'typed' })} />);
    expect(mic.report).toBeTypeOf('function');
    expect(mirror()).toBeNull();
    expect(textarea().className).not.toContain('text-transparent');
  });

  it('dictation: the partial sits right after the typed text, on the same line', () => {
    render(<ChatInputBar {...props({ input: 'typed text' })} />);
    report({ text: 'what I am saying', sends: false });
    expect(ghost()?.textContent).toBe('what I am saying');
    // Typed text, ONE space, the ghost: exactly where the final will be appended.
    expect(mirror()?.textContent).toBe('typed text what I am saying');
    expect(mirror()?.querySelector('br')).toBeNull();
    // The input value is untouched.
    expect(textarea().value).toBe('typed text');
  });

  it('dictation into an empty composer: the ghost alone, no placeholder under it', () => {
    render(<ChatInputBar {...props({ input: '' })} />);
    report({ text: 'hello', sends: false });
    expect(mirror()?.textContent).toBe('hello');
    expect(textarea().getAttribute('placeholder')).toBe('');
  });

  it('auto-send or a hold: the partial goes on its own line under the typed text', () => {
    render(<ChatInputBar {...props({ input: 'typed text' })} />);
    report({ text: 'sent alone', sends: true });
    expect(ghost()?.textContent).toBe('sent alone');
    expect(mirror()?.querySelector('br')).not.toBeNull();
    expect(textarea().value).toBe('typed text');
  });

  it('the mirror is the one visible renderer while the preview shows', () => {
    render(<ChatInputBar {...props({ input: 'typed' })} />);
    report({ text: 'words', sends: false });
    // Text, caret and scrollbar of the textarea are all hidden, so nothing of it
    // can sit at a different place from the mirror's words.
    expect(textarea().className).toEqual(expect.stringContaining('text-transparent'));
    expect(textarea().className).toEqual(expect.stringContaining('caret-transparent'));
    expect(textarea().className).toEqual(expect.stringContaining('overflow-hidden'));
    expect(mirror()?.getAttribute('aria-hidden')).toBe('true');
    // Capped at the height the surfaces grow the textarea to, so the box does
    // not jump taller than typed text could make it.
    expect(mirror()?.style.maxHeight).toBe('96px');
  });

  it('a cleared partial removes the preview and restores the textarea', () => {
    render(<ChatInputBar {...props({ input: 'typed' })} />);
    report({ text: 'words', sends: false });
    report(null);
    expect(mirror()).toBeNull();
    expect(textarea().className).not.toContain('text-transparent');
    expect(textarea().getAttribute('placeholder')).not.toBe('');
  });

  it('Send ignores the preview: disabled on an empty input, and sends only through onSend', () => {
    const onSend = vi.fn();
    render(<ChatInputBar {...props({ input: '', onSend })} />);
    report({ text: 'not typed', sends: false });
    const send = screen.getByTitle('Send (Enter)') as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();
  });
});

// A preview from OUTSIDE the composer: a wake turn or desk dictation
// (docs/plans/2026-10-29-live-preview-everywhere.md).
describe('composer remote preview', () => {
  it('draws a remote preview like the local one', () => {
    render(<ChatInputBar {...props({ input: 'typed', remotePreview: { text: 'from jarvis', sends: true } })} />);
    expect(ghost()?.textContent).toBe('from jarvis');
    expect(mirror()?.querySelector('br')).not.toBeNull();
    expect(textarea().value).toBe('typed');
  });

  it('at a caret inside the text, the ghost sits there', () => {
    render(<ChatInputBar {...props({ input: 'list: and bread', remotePreview: { text: 'milk', sends: false, spoken: true, at: 6 } })} />);
    expect(mirror()?.textContent).toBe('list: milk and bread');
  });

  it("the composer's own mic wins while both are live", () => {
    render(<ChatInputBar {...props({ input: '', remotePreview: { text: 'remote', sends: true } })} />);
    report({ text: 'local', sends: false });
    expect(ghost()?.textContent).toBe('local');
    report(null);
    expect(ghost()?.textContent).toBe('remote');
  });
});
