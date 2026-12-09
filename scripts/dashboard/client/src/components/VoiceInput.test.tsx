// @vitest-environment jsdom
// VoiceInput is shared by the chat composer and the terminal mic, so it owns its
// own touch size: 44x44 on a finger with the square hit layer WebKit needs, the
// desktop 40px kept for a mouse. (Before, the composer lifted it with a wrapper
// and the terminal mic stayed small.)
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import VoiceInput from './VoiceInput';
import { pressHeadsetTarget, resetHeadsetTargetsForTest } from '../lib/headsetTarget';

// A controllable session: tests flip `isListening` / `status` and re-render, and
// read the options VoiceInput handed the hook (its onDictate wrapper).
const mock = vi.hoisted(() => ({
  session: {} as Record<string, unknown>,
  opts: null as null | { onDictate: (text: string) => void; sink: string },
  defaultMode: 'dictation',
}));
function freshSession() {
  mock.session = {
    isListening: false, status: 'idle', audioLevel: 0, currentPeek: '', endPhraseHeard: false,
    errorMessage: null, start: vi.fn(), stop: vi.fn(), pause: vi.fn(),
  };
}
freshSession();
vi.mock('../hooks/useVoiceSession', () => ({
  useVoiceSession: (opts: { onDictate: (text: string) => void; sink: string }) => {
    mock.opts = opts;
    return mock.session;
  },
}));
vi.mock('../hooks/useVoiceConfig', () => ({
  useVoiceConfig: () => ({ input: { vadMode: 'push-to-talk', defaultMode: mock.defaultMode } }),
}));
vi.mock('../hooks/useVoiceSessionConfig', () => ({ useVoiceSessionConfig: () => ({}) }));
vi.mock('../hooks/ambient/useAmbientPublisher', () => ({ useAmbientPublisher: () => {} }));

afterEach(() => {
  cleanup();
  resetHeadsetTargetsForTest();
  freshSession();
  mock.defaultMode = 'dictation';
  vi.useRealTimers();
});

const cls = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);
function expectTouchHit(el: Element) {
  expect(cls(el), el.outerHTML).toEqual(expect.arrayContaining(['coarse:min-w-11', 'coarse:min-h-11', 'before:-inset-px']));
}

describe('VoiceInput touch size', () => {
  it('the mic is 40px with a mouse and 44x44 on a finger', () => {
    render(<VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} />);
    const mic = screen.getByTitle(/Hold to record/);
    expect(cls(mic)).toEqual(expect.arrayContaining(['w-10', 'h-10']));
    expectTouchHit(mic);
  });

  it('the settings gear is 44x44 on a finger too', () => {
    render(<VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} onOpenSettings={() => {}} />);
    expectTouchHit(screen.getByTitle('Voice settings'));
  });
});

describe('VoiceInput as the headset target', () => {
  const props = { onTextUpdate: vi.fn(), onAutoSend: vi.fn() };
  beforeEach(() => { props.onTextUpdate.mockReset(); props.onAutoSend.mockReset(); });

  it('registers only with the opt-in prop', () => {
    render(<VoiceInput {...props} />);
    expect(pressHeadsetTarget('composer')).toBe('no_target');
  });

  it('does not register while disabled', () => {
    render(<VoiceInput {...props} headsetTarget disabled />);
    expect(pressHeadsetTarget('composer')).toBe('no_target');
  });

  it('a press while idle starts the session, like the mic button', () => {
    render(<VoiceInput {...props} headsetTarget />);
    act(() => { expect(pressHeadsetTarget('composer')).toBe('pressed'); });
    expect(mock.session.start).toHaveBeenCalledTimes(1);
    expect(mock.session.stop).not.toHaveBeenCalled();
  });

  it('a press while listening stops INTO THE COMPOSER for both outputs', () => {
    mock.session.isListening = true;
    mock.session.status = 'listening';
    render(<VoiceInput {...props} headsetTarget />);
    act(() => { pressHeadsetTarget('composer'); });
    expect(mock.session.stop).toHaveBeenCalledWith({ sink: 'dictate' });
    act(() => { pressHeadsetTarget('composer_send'); });
    expect(mock.session.stop).toHaveBeenLastCalledWith({ sink: 'dictate' });
  });

  it('composer_send presses the composer Send once the session settles with dictation in it', () => {
    const onHeadsetSend = vi.fn();
    const ui = (p: Record<string, unknown> = {}) =>
      <VoiceInput {...props} headsetTarget onHeadsetSend={onHeadsetSend} {...p} />;
    const { rerender } = render(ui());
    // Start: loading, then listening.
    mock.session.status = 'loading';
    rerender(ui());
    mock.session.status = 'listening';
    mock.session.isListening = true;
    rerender(ui());
    // An earlier phrase of a continuous session lands in the composer.
    act(() => { mock.opts!.onDictate('hello there'); });
    expect(props.onTextUpdate).toHaveBeenCalledWith('hello there');
    act(() => { pressHeadsetTarget('composer_send'); });
    expect(onHeadsetSend).not.toHaveBeenCalled();
    // The final settles.
    mock.session.isListening = false;
    mock.session.status = 'idle';
    rerender(ui());
    expect(onHeadsetSend).toHaveBeenCalledTimes(1);
  });

  it('composer_send sends nothing when nothing was dictated, and composer never sends', () => {
    const onHeadsetSend = vi.fn();
    const ui = () => <VoiceInput {...props} headsetTarget onHeadsetSend={onHeadsetSend} />;
    const { rerender } = render(ui());
    mock.session.status = 'loading'; rerender(ui());
    mock.session.status = 'listening'; mock.session.isListening = true; rerender(ui());
    act(() => { pressHeadsetTarget('composer_send'); });
    mock.session.status = 'idle'; mock.session.isListening = false; rerender(ui());
    expect(onHeadsetSend).not.toHaveBeenCalled();

    mock.session.status = 'loading'; rerender(ui());
    mock.session.status = 'listening'; mock.session.isListening = true; rerender(ui());
    act(() => { mock.opts!.onDictate('words'); });
    act(() => { pressHeadsetTarget('composer'); });
    mock.session.status = 'idle'; mock.session.isListening = false; rerender(ui());
    expect(onHeadsetSend).not.toHaveBeenCalled();
  });

  it('a session that ends in an error does not send', () => {
    const onHeadsetSend = vi.fn();
    const ui = () => <VoiceInput {...props} headsetTarget onHeadsetSend={onHeadsetSend} />;
    const { rerender } = render(ui());
    mock.session.status = 'loading'; rerender(ui());
    mock.session.status = 'listening'; mock.session.isListening = true; rerender(ui());
    act(() => { mock.opts!.onDictate('words'); });
    act(() => { pressHeadsetTarget('composer_send'); });
    mock.session.status = 'error'; mock.session.errorMessage = 'lost'; mock.session.isListening = false;
    rerender(ui());
    expect(onHeadsetSend).not.toHaveBeenCalled();
  });
});

// Owner, 2026-10-27: the mic is an icon and its variations, nothing else. No
// words on the button, no bubble above it -- every state's words are the
// button's title and accessible name.
describe('VoiceInput is icon only', () => {
  const ui = () => <VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} />;
  const mic = () => screen.getByRole('button');

  it('idle: a plain mic, named by its tooltip', () => {
    const { container } = render(ui());
    expect(container.textContent).toBe('');
    expect(mic().getAttribute('aria-label')).toBe(mic().getAttribute('title'));
    expect(mic().getAttribute('title')).toMatch(/Hold to record/);
    expect(container.querySelector('.lucide-mic-off')).toBeNull();
  });

  it('recording: no live-words bubble, the ring carries the state', () => {
    mock.session.isListening = true;
    mock.session.status = 'listening';
    mock.session.currentPeek = 'what I am saying';
    const { container } = render(ui());
    expect(container.textContent).toBe('');
    expect(mic().getAttribute('aria-label')).toMatch(/Recording/);
    expect(container.querySelector('.border-ok')).not.toBeNull();
  });

  it('the end phrase heard turns the ring accent instead of a bubble', () => {
    mock.session.isListening = true;
    mock.session.status = 'listening';
    mock.session.currentPeek = 'ship it send it';
    mock.session.endPhraseHeard = true;
    const { container } = render(ui());
    expect(container.textContent).toBe('');
    expect(container.querySelector('.border-accent')).not.toBeNull();
  });

  it('error: a red icon, the reason only in the tooltip', () => {
    mock.session.status = 'error';
    mock.session.errorMessage = 'The turn ran out its time limit and was NOT sent';
    const { container } = render(ui());
    expect(container.textContent).toBe('');
    expect(mic().getAttribute('title')).toBe('The turn ran out its time limit and was NOT sent');
    expect(mic().getAttribute('aria-label')).toBe('The turn ran out its time limit and was NOT sent');
    expect(cls(mic())).toContain('text-err');
  });
});

// The live partial is REPORTED to the composer, which draws it in the input box
// (docs/plans/2026-10-29-composer-live-dictation-preview.md); the mic itself
// stays icon only.
describe('VoiceInput reports the live partial', () => {
  const listening = (peek: string) => {
    mock.session.isListening = true;
    mock.session.status = 'listening';
    mock.session.currentPeek = peek;
  };

  it('dictation mode: reports the partial as not sending, and still renders no words', () => {
    listening('what I am saying');
    const onLivePreview = vi.fn();
    const { container } = render(<VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} onLivePreview={onLivePreview} />);
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'what I am saying', sends: false });
    expect(container.textContent).toBe('');
  });

  it('auto-send mode: reports the partial as sending', () => {
    mock.defaultMode = 'auto-send';
    listening('send this');
    const onLivePreview = vi.fn();
    render(<VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} onLivePreview={onLivePreview} />);
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'send this', sends: true });
  });

  it('a surface that never sends reports not sending, even in auto-send mode', () => {
    mock.defaultMode = 'auto-send';
    listening('ls -la');
    const onLivePreview = vi.fn();
    render(<VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} neverSends onLivePreview={onLivePreview} />);
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'ls -la', sends: false });
  });

  it('a hold in progress reports sending, since its release sends', () => {
    vi.useFakeTimers();
    const onLivePreview = vi.fn();
    const ui = () => <VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} onLivePreview={onLivePreview} />;
    const { rerender } = render(ui());
    fireEvent.pointerDown(screen.getByRole('button'));
    act(() => { vi.advanceTimersByTime(400); });
    listening('held words');
    rerender(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'held words', sends: true });
    // Released: the final is still in flight (still listening) and WILL be sent,
    // so the preview must not jump inline for the finalize window.
    fireEvent.pointerUp(screen.getByRole('button'));
    expect(mock.session.stop).toHaveBeenCalledWith({ sink: 'turn' });
    rerender(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'held words', sends: true });
    // Settled: the next session, started by a press, follows the configured mode
    // again. (The first click is the one a browser fires after the release, and
    // the component swallows it.)
    mock.session.status = 'idle'; mock.session.isListening = false; mock.session.currentPeek = '';
    rerender(ui());
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByRole('button'));
    expect(mock.session.start).toHaveBeenCalledTimes(2);
    listening('next');
    rerender(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'next', sends: false });
  });

  it('a headset stop in auto-send mode reports not sending: its final lands in the composer', () => {
    mock.defaultMode = 'auto-send';
    listening('into the box');
    const onLivePreview = vi.fn();
    const ui = () => <VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} headsetTarget onLivePreview={onLivePreview} />;
    const { rerender } = render(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'into the box', sends: true });
    act(() => { pressHeadsetTarget('composer'); });
    expect(mock.session.stop).toHaveBeenCalledWith({ sink: 'dictate' });
    rerender(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'into the box', sends: false });
  });

  it('reports null when the partial clears, when not listening, and on unmount', () => {
    listening('words');
    const onLivePreview = vi.fn();
    const ui = () => <VoiceInput onTextUpdate={() => {}} onAutoSend={() => {}} onLivePreview={onLivePreview} />;
    const { rerender, unmount } = render(ui());
    mock.session.currentPeek = '';
    rerender(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith(null);

    // A leftover partial on a session that is no longer listening is not shown.
    mock.session.currentPeek = 'stale';
    mock.session.status = 'error';
    mock.session.isListening = false;
    rerender(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith(null);

    listening('again');
    rerender(ui());
    expect(onLivePreview).toHaveBeenLastCalledWith({ text: 'again', sends: false });
    unmount();
    expect(onLivePreview).toHaveBeenLastCalledWith(null);
  });
});
