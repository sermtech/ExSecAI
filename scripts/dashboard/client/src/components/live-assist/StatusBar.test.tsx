// @vitest-environment jsdom
/**
 * The running session's status bar (D-043, calm redesign): the state is a word
 * beside the one live dot (never colour alone), Stop is a neutral button that asks
 * first, and Config appears while paused.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import StatusBar from './StatusBar';
import type { LiveAssistConfig } from '../../lib/types';

afterEach(cleanup);

const CONFIG = {
  agentName: 'admin-assistant', agentDescription: '', skills: ['google-all'],
  sessionMode: 'sliding', transcriptionModel: 'server-stt',
} as LiveAssistConfig;

function renderBar(over: Partial<Parameters<typeof StatusBar>[0]> = {}) {
  const props = {
    config: CONFIG, sessionLabel: 'Board call', startTime: Date.now(), audioLevel: 0,
    isListening: true, isPaused: false, isMuted: false,
    onPause: vi.fn(), onUnpause: vi.fn(), onStop: vi.fn(), onMute: vi.fn(), onUnmute: vi.fn(),
    onEditConfig: vi.fn(), onVoiceSettings: vi.fn(), onLabelChange: vi.fn(),
    ...over,
  };
  render(<StatusBar {...props} />);
  return props;
}

describe('StatusBar', () => {
  it('names the state in words', () => {
    renderBar();
    expect(screen.getByText('Listening')).toBeTruthy();
    cleanup();
    renderBar({ isMuted: true });
    expect(screen.getByText('Muted')).toBeTruthy();
    cleanup();
    renderBar({ isPaused: true });
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Config/ })).toBeTruthy();
  });

  it('shows the agent beside the label when they differ', () => {
    renderBar();
    expect(screen.getByText('Board call')).toBeTruthy();
    expect(screen.getByText('admin-assistant')).toBeTruthy();
  });

  it('Stop is neutral and asks before stopping', () => {
    const props = renderBar();
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(stop.className).not.toMatch(/\bbg-err\b|\btext-err\b/);
    fireEvent.click(stop);
    expect(props.onStop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(props.onStop).toHaveBeenCalledTimes(1);
  });
});
