// @vitest-environment jsdom
/**
 * The wiring that makes terminal dictation safe. VoiceInput is mocked so these
 * tests can assert on the PROPS it is handed -- the real component opens a
 * microphone, and what matters here is not that it records but that BOTH of its
 * outputs land in the same place, sanitized, and that neither of them can carry
 * a carriage return into a live shell.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import TerminalVoiceButton from './TerminalVoiceButton';
import { makeVoiceSocket } from '../lib/voiceTestKit';

type CapturedProps = {
  onTextUpdate: (text: string) => void;
  onAutoSend: (text: string) => void;
  neverSends?: boolean;
  hideSttGear?: boolean;
  onOpenSettings?: () => void;
  disabled?: boolean;
};

let captured: CapturedProps | null = null;

vi.mock('./VoiceInput', () => ({
  default: (props: CapturedProps) => {
    captured = props;
    return <div data-testid="voice-input" />;
  },
}));

function renderButton(onInsert: (text: string) => void, disabled?: boolean) {
  render(
    <TerminalVoiceButton
      serverStt={makeVoiceSocket().socket}
      onInsert={onInsert}
      disabled={disabled}
    />,
  );
  if (!captured) throw new Error('VoiceInput was never rendered');
  return captured;
}

beforeEach(() => { captured = null; });
afterEach(cleanup);

describe('TerminalVoiceButton', () => {
  it('inserts a dictated phrase, with a separator so the next one does not run into it', () => {
    const onInsert = vi.fn();
    renderButton(onInsert).onTextUpdate('git status');

    expect(onInsert).toHaveBeenCalledWith('git status ');
  });

  // The whole point of the surface. "auto-send" and a released hold both mean
  // SEND everywhere else in the app; in a shell that would mean RUN.
  it('routes the auto-send sink to the same insert, never a send', () => {
    const onInsert = vi.fn();
    renderButton(onInsert).onAutoSend('npm test');

    expect(onInsert).toHaveBeenCalledWith('npm test ');
  });

  it.each([
    ['onTextUpdate' as const],
    ['onAutoSend' as const],
  ])('never lets %s carry a carriage return into the shell', (sink) => {
    const onInsert = vi.fn();
    renderButton(onInsert)[sink]('ls\rrm -rf /');

    const inserted = onInsert.mock.calls[0][0] as string;
    expect(inserted).not.toMatch(/[\r\n]/);
    expect(inserted).toBe('ls rm -rf / ');
  });

  it('types nothing when a turn produced no words', () => {
    const onInsert = vi.fn();
    const props = renderButton(onInsert);
    props.onTextUpdate('');
    props.onAutoSend('   ');

    expect(onInsert).not.toHaveBeenCalled();
  });

  it('tells the button it never sends, so its labels cannot promise one', () => {
    expect(renderButton(vi.fn()).neverSends).toBe(true);
  });

  it('renders no settings gear: the terminal owns no Voice settings panel', () => {
    const props = renderButton(vi.fn());
    expect(props.hideSttGear).toBe(true);
    expect(props.onOpenSettings).toBeUndefined();
  });

  it('passes disabled through so a disconnected terminal cannot be dictated into', () => {
    expect(renderButton(vi.fn(), true).disabled).toBe(true);
  });
});
