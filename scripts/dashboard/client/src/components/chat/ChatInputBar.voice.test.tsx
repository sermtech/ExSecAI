// @vitest-environment jsdom
// `voice={false}`: the passive pane of a split draws no mic (voice follows
// focus; docs/plans/2026-10-30-chat-split-view.md AC5).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import ChatInputBar, { type ChatInputBarProps } from './ChatInputBar';

vi.mock('../VoiceInput', () => ({ default: () => <button type="button">mic</button> }));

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

afterEach(cleanup);

describe('the mic', () => {
  it('is drawn by default', () => {
    render(<ChatInputBar {...props()} />);
    expect(screen.queryByRole('button', { name: 'mic' })).not.toBeNull();
  });

  it('is not drawn with voice={false}', () => {
    render(<ChatInputBar {...props({ voice: false })} />);
    expect(screen.queryByRole('button', { name: 'mic' })).toBeNull();
  });
});
