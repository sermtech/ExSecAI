// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ChatInputBar, { type ChatInputBarProps } from './ChatInputBar';

vi.mock('../VoiceInput', () => ({ default: () => null }));

function props(over: Partial<ChatInputBarProps> = {}): ChatInputBarProps {
  return {
    input: '', isConnected: true, isStreaming: true, isMobile: false,
    hasAttachments: false, attachments: [], isDragOver: false,
    textareaRef: { current: null }, fileInputRef: { current: null },
    onInputChange: vi.fn(), onKeyDown: vi.fn(), onPaste: vi.fn(), onSend: vi.fn(),
    onAbort: vi.fn(), onFilePick: vi.fn(), onFileInputChange: vi.fn(),
    onRemoveAttachment: vi.fn(), onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn(),
    onVoiceTextUpdate: vi.fn(), onVoiceAutoSend: vi.fn(), onOpenVoiceSettings: vi.fn(),
    ...over,
  };
}

describe('the Stop button while a stop is pending', () => {
  it('is a plain Stop with no pulse before the first press', () => {
    render(<ChatInputBar {...props()} />);
    const btn = screen.getByTitle('Stop (Ctrl+C)');
    expect(btn.className).not.toContain('animate-pulse');
  });

  it('stays visible, pulses and says a second press forces', () => {
    const onAbort = vi.fn();
    render(<ChatInputBar {...props({ isStopping: true, onAbort })} />);
    const btn = screen.getByTitle('Stopping... press again to force stop');
    expect(btn.className).toContain('animate-pulse');
    fireEvent.click(btn);
    expect(onAbort).toHaveBeenCalledTimes(1);
  });
});
