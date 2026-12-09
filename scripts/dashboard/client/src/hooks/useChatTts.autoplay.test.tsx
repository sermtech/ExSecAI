// @vitest-environment jsdom
/**
 * The auto-played reply must OWN the stop button (owner case, 2026-08-28).
 *
 * `playMessage` always set `playingMessageId`, so a manually started read
 * showed the square and could be stopped. The AUTOPLAY path called
 * `speech.speak` directly and set NOTHING -- so while a reply read itself
 * aloud, every speaker button showed the idle icon, and clicking one STARTED
 * A SECOND READ instead of stopping the first. "It only starts, never stops."
 *
 * Since 2026-10-27 (docs/plans/2026-10-27-tts-per-device-spec.md) a reply is
 * auto-spoken only when output.enabled AND this device's speech.autoplay AND
 * the surface is displayed AND this tab started the turn (`ownTurn`).
 */
import type { TtsBackend } from '../lib/ttsEngines';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useChatTts, type ChatTtsSocket } from './useChatTts';

const speak = vi.fn();
const stop = vi.fn();
const speakPiece = vi.fn();
const updateTtsSettings = vi.fn();
/** output.autoplayMode for the mounted hook; each describe sets its own. */
let autoplayMode: 'live' | 'final' = 'final';
let backend: TtsBackend = 'browser';
/** THIS device's "Speak replies on this device" (useDeviceSpeech); each case sets it. */
let deviceAutoplay = true;
/** useSpeechOutput's steady "this surface is talking" flag; each case sets it. */
let speaking = false;
const updateDeviceSpeech = vi.fn();

vi.mock('./useSpeechOutput', () => ({
  useSpeechOutput: () => ({
    speak,
    stop,
    speakPiece,
    isPlaying: false,
    speaking,
    warmUp: vi.fn(),
    beginSession: vi.fn(),
    enqueuePcmChunk: vi.fn(),
    isSessionStopped: vi.fn(() => false),
    getCurrentSessionId: vi.fn(() => null),
    setStopSignalSender: vi.fn(),
    playCueFile: vi.fn(async () => true),
  }),
}));
vi.mock('./useTtsSettings', () => ({
  useTtsSettings: () => [
    { enabled: true, autoPlay: true, autoplayMode, backend, voice: 'af_heart', speed: 1, volume: 80 },
    updateTtsSettings,
  ],
}));
vi.mock('./useSettings', () => ({
  useChimeSetting: () => ({ enabled: false, toggle: vi.fn() }),
}));
vi.mock('./useVoiceConfig', () => ({
  useVoiceConfig: () => ({ language: 'en-US' }),
}));
vi.mock('./useDeviceSpeech', () => ({
  useDeviceSpeech: () => ({
    autoplay: deviceAutoplay, isDeclared: true, update: updateDeviceSpeech, saving: false,
  }),
}));

/** `own`: this tab started the running turn (the socket's useOwnTurn). */
function makeSocket(own = false): ChatTtsSocket {
  return {
    isConnected: true,
    startTts: vi.fn(),
    stopTts: vi.fn(),
    speakMessage: vi.fn(),
    onTurnEndRef: { current: null },
    onAgentEndRef: { current: null },
    setTtsAuto: vi.fn(),
    ownTurn: own,
    isOwnTurn: () => own,
    onOwnTurnStartRef: { current: null },
  };
}

beforeEach(() => { deviceAutoplay = true; speaking = false; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('the auto-played reply and the per-message stop button', () => {
  beforeEach(() => { autoplayMode = 'final'; });

  it('an AUTO-PLAYED reply sets playingMessageId, so its button shows stop', () => {
    const socket = makeSocket(true);
    const { result } = renderHook(() => useChatTts({
      source: 'chat', socket, messages: [],
    }));

    act(() => { socket.onAgentEndRef.current?.('the reply text', 'msg-7'); });

    expect(speak).toHaveBeenCalledWith('the reply text', 'msg-7', { autoPlay: true });
    // THE FIX: without this, no button anywhere shows the square while the
    // reply reads itself, and a click starts a second read over the first.
    expect(result.current.playingMessageId).toBe('msg-7');
  });

  it('a manually started read still sets it (the path that always worked)', () => {
    const socket = makeSocket();
    const { result } = renderHook(() => useChatTts({
      source: 'chat', socket, messages: [],
    }));

    act(() => { result.current.playMessage({ id: 'msg-3', content: 'hello' }); });

    expect(result.current.playingMessageId).toBe('msg-3');
  });

  it('stopMessage clears it either way', () => {
    const socket = makeSocket(true);
    const { result } = renderHook(() => useChatTts({
      source: 'chat', socket, messages: [],
    }));

    act(() => { socket.onAgentEndRef.current?.('text', 'msg-9'); });
    act(() => { result.current.stopMessage(); });

    expect(stop).toHaveBeenCalled();
    expect(result.current.playingMessageId).toBeNull();
  });
});

/**
 * output.autoplayMode 'live' (V4, 2026-10-08): the SERVER cuts the reply into
 * sentences and speaks it; the client only opts in with `tts_auto`, keeps the
 * stop square, and plays `speech_piece` on the browser backend. Since
 * 2026-10-27 it opts in only for the length of a turn THIS TAB started.
 */
describe("autoplayMode 'live': the server speaks while the reply is written", () => {
  beforeEach(() => { autoplayMode = 'live'; backend = 'browser'; });
  afterEach(() => { backend = 'browser'; });

  /** `own`: mounted while an own turn is running (a reconnect mid-turn). */
  function mount(own = false) {
    const socket = makeSocket(own);
    const view = renderHook((props: { s: ChatTtsSocket }) => useChatTts({
      source: 'chat', socket: props.s, messages: [],
    }), { initialProps: { s: socket } });
    return { socket, view };
  }

  function pieceEvent(text: string, run: number, source: string = 'chat') {
    window.dispatchEvent(new CustomEvent('speech_piece', {
      detail: { text, run, __ttsSource: source },
    }));
  }

  it('idle on connect: opted OUT of live speech, but says it speaks (D6)', () => {
    const { socket } = mount();
    expect(socket.setTtsAuto).toHaveBeenCalledWith(false, 'browser', true);
    expect(socket.setTtsAuto).toHaveBeenCalledTimes(1);
  });

  it('an own turn starting opts in AT ONCE, from the hook the socket runs before the prompt', () => {
    const { socket } = mount();
    vi.mocked(socket.setTtsAuto).mockClear();
    socket.onOwnTurnStartRef.current?.();
    expect(socket.setTtsAuto).toHaveBeenCalledWith(true, 'browser', true);
  });

  it('opts out when the own turn ends', () => {
    const { socket, view } = mount(true);
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(true, 'browser', true);
    view.rerender({ s: { ...socket, ownTurn: false } });
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(false, 'browser', true);
  });

  it('sends it again on reconnect mid own turn', () => {
    const { socket, view } = mount(true);
    view.rerender({ s: { ...socket, isConnected: false } });
    view.rerender({ s: { ...socket, isConnected: true } });
    expect(socket.setTtsAuto).toHaveBeenCalledTimes(2);
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(true, 'browser', true);
  });

  it('sends it again when the backend changes', () => {
    const { socket, view } = mount(true);
    backend = 'kokoro';
    view.rerender({ s: socket });
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(true, 'kokoro', true);
    expect(socket.setTtsAuto).toHaveBeenCalledTimes(2);
  });

  it('sends live:false when the mode leaves live', () => {
    const { socket, view } = mount(true);
    autoplayMode = 'final';
    view.rerender({ s: socket });
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(false, 'browser', true);
  });

  it('a turn this tab did not start is never opted in (another device, Telegram, a schedule)', () => {
    const { socket, view } = mount();
    act(() => { socket.onTurnEndRef.current?.('Their answer.', 'msg-x'); });
    act(() => { socket.onAgentEndRef.current?.('Their answer.', 'msg-x'); });
    expect(socket.setTtsAuto).not.toHaveBeenCalledWith(true, expect.anything(), expect.anything());
    expect(view.result.current.playingMessageId).toBeNull();
    expect(speak).not.toHaveBeenCalled();
  });

  it('never sends text itself: no tts_stream sender exists and speak() is not used', () => {
    const { socket } = mount(true);
    expect('streamTts' in socket).toBe(false);
    act(() => { socket.onTurnEndRef.current?.('Looking it up.', 'msg-1'); });
    expect(speak).not.toHaveBeenCalled();
  });

  it('turn_end gives the turn message the stop square; agent_end does not speak', () => {
    const { socket, view } = mount(true);
    act(() => { socket.onTurnEndRef.current?.('Looking it up.', 'msg-1'); });
    expect(view.result.current.playingMessageId).toBe('msg-1');
    act(() => { socket.onAgentEndRef.current?.('You have two meetings', 'msg-2'); });
    expect(speak).not.toHaveBeenCalled();
  });

  it('a speech_piece for this surface reaches speakPiece with its run number', () => {
    mount();
    act(() => { pieceEvent('Hello there.', 3); });
    expect(speakPiece).toHaveBeenCalledWith('Hello there.', 3);
  });

  it("a speech_piece tagged for another surface is ignored", () => {
    mount();
    act(() => { pieceEvent('Not mine.', 1, 'workspace-agent'); });
    expect(speakPiece).not.toHaveBeenCalled();
  });

  it("'final' mode speaks the last own turn at agent_end and never opts in", () => {
    autoplayMode = 'final';
    const { socket } = mount(true);
    expect(socket.setTtsAuto).toHaveBeenCalledWith(false, 'browser', true);
    socket.onOwnTurnStartRef.current?.();
    expect(socket.setTtsAuto).not.toHaveBeenCalledWith(true, expect.anything(), expect.anything());
    act(() => { socket.onAgentEndRef.current?.('the reply', 'msg-4'); });
    expect(speak).toHaveBeenCalledWith('the reply', 'msg-4', { autoPlay: true });
  });

  it("'final' mode stays quiet at agent_end for a turn this tab did not start", () => {
    autoplayMode = 'final';
    const { socket } = mount(false);
    act(() => { socket.onAgentEndRef.current?.('their reply', 'msg-6'); });
    expect(speak).not.toHaveBeenCalled();
  });
});

/**
 * THE PER-DEVICE SWITCH (docs/plans/2026-10-27-tts-per-device-spec.md D2/D3).
 */
describe('speech.autoplay on this device', () => {
  afterEach(() => { autoplayMode = 'final'; });

  it('off: live mode never opts in, even for an own turn, and says it does not speak', () => {
    autoplayMode = 'live';
    deviceAutoplay = false;
    const socket = makeSocket(true);
    renderHook(() => useChatTts({ source: 'chat', socket, messages: [] }));
    socket.onOwnTurnStartRef.current?.();
    expect(socket.setTtsAuto).not.toHaveBeenCalledWith(true, expect.anything(), expect.anything());
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(false, 'browser', false);
  });

  it("off: 'final' mode stays quiet at agent_end of an own turn", () => {
    deviceAutoplay = false;
    const socket = makeSocket(true);
    renderHook(() => useChatTts({ source: 'chat', socket, messages: [] }));
    act(() => { socket.onAgentEndRef.current?.('the reply', 'msg-8'); });
    expect(speak).not.toHaveBeenCalled();
  });

  it('off: manual Read aloud still plays on this device (D4)', () => {
    deviceAutoplay = false;
    const { result } = renderHook(() => useChatTts({ source: 'chat', socket: makeSocket(), messages: [] }));
    act(() => { result.current.playMessage({ id: 'msg-1', content: 'read me' }); });
    expect(speak).toHaveBeenCalledWith('read me', 'msg-1');
  });

  it('reports the device switch as autoPlay', () => {
    deviceAutoplay = false;
    const off = renderHook(() => useChatTts({ source: 'chat', socket: makeSocket(), messages: [] }));
    expect(off.result.current.autoPlay).toBe(false);
    cleanup();
    deviceAutoplay = true;
    const on = renderHook(() => useChatTts({ source: 'chat', socket: makeSocket(), messages: [] }));
    expect(on.result.current.autoPlay).toBe(true);
  });
});

/**
 * ONLY THE CHAT ON SCREEN SPEAKS (2026-10-25). ChatPanel is mounted in Layout
 * at all times, so its socket kept reading the General Manager's replies aloud
 * while the window displayed a different agent. `displayed: false` opts the
 * socket out of live speech, tells the server it is not a speaker, and keeps
 * 'final' mode quiet at agent_end.
 */
describe('displayed: a surface not on screen does not speak', () => {
  afterEach(() => { autoplayMode = 'final'; backend = 'browser'; });

  function mount(displayed: boolean | undefined, own = true) {
    const socket = makeSocket(own);
    const view = renderHook((props: { d: boolean | undefined }) => useChatTts({
      source: 'chat', socket, messages: [], displayed: props.d,
    }), { initialProps: { d: displayed } });
    return { socket, view };
  }

  it('live mode, not displayed: opts out and says it does not speak', () => {
    autoplayMode = 'live';
    const { socket } = mount(false);
    expect(socket.setTtsAuto).toHaveBeenCalledWith(false, 'browser', false);
    expect(socket.setTtsAuto).toHaveBeenCalledTimes(1);
  });

  it('opts back in when the surface is displayed again, and out when it leaves', () => {
    autoplayMode = 'live';
    const { socket, view } = mount(false);
    view.rerender({ d: true });
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(true, 'browser', true);
    view.rerender({ d: false });
    expect(socket.setTtsAuto).toHaveBeenLastCalledWith(false, 'browser', false);
  });

  it("'final' mode, not displayed: agent_end says nothing", () => {
    const { socket } = mount(false);
    expect(socket.setTtsAuto).toHaveBeenCalledWith(false, 'browser', false);
    act(() => { socket.onAgentEndRef.current?.('the reply', 'msg-5'); });
    expect(speak).not.toHaveBeenCalled();
  });

  it('absent means displayed: surfaces that only exist while on screen are unchanged', () => {
    autoplayMode = 'live';
    const { socket } = mount(undefined);
    expect(socket.setTtsAuto).toHaveBeenCalledWith(true, 'browser', true);
  });
});

describe('warmUpForSend', () => {
  afterEach(() => { backend = 'browser'; });

  it('on a server engine also asks the server to page it back in (naming no voice)', () => {
    // The server speaks with the selected engine's voice from voice.json; a
    // client-sent kokoro voice would be refused by pocket.
    for (const engine of ['kokoro', 'pocket'] as const) {
      backend = engine;
      const socket = makeSocket();
      const { result, unmount } = renderHook(() => useChatTts({ source: 'chat', socket, messages: [] }));
      act(() => { result.current.warmUpForSend(); });
      expect(socket.startTts).toHaveBeenCalledWith({ warm: true });
      unmount();
    }
  });

  it('on the browser backend never touches the server', () => {
    const socket = makeSocket();
    const { result } = renderHook(() => useChatTts({ source: 'chat', socket, messages: [] }));
    act(() => { result.current.warmUpForSend(); });
    expect(socket.startTts).not.toHaveBeenCalledWith(expect.objectContaining({ warm: true }));
  });

  it('does nothing on a device that does not speak replies', () => {
    backend = 'kokoro';
    deviceAutoplay = false;
    const socket = makeSocket();
    const { result } = renderHook(() => useChatTts({ source: 'chat', socket, messages: [] }));
    act(() => { result.current.warmUpForSend(); });
    expect(socket.startTts).not.toHaveBeenCalledWith(expect.objectContaining({ warm: true }));
  });
});

describe('setAutoPlay', () => {
  it("writes THIS device's speech.autoplay -- never the global output.autoplay (the desk switch)", () => {
    const { result } = renderHook(() => useChatTts({ source: 'chat', socket: makeSocket(), messages: [] }));
    act(() => { result.current.setAutoPlay(false); });
    expect(updateDeviceSpeech).toHaveBeenCalledWith({ autoplay: false });
    expect(updateTtsSettings).not.toHaveBeenCalled();
  });
});

/**
 * THE STOP SQUARE MUST SURVIVE THE GAP BETWEEN SENTENCES (2026-10-29).
 *
 * The square used to clear whenever `isPlaying` went false, and on the browser
 * backend that happens after EVERY sentence of a live reply. The button then
 * read "Read aloud" while the next sentence played, and a tap started a second
 * read over the first. It now keys on `speaking` (session open OR audio
 * draining) and holds through a quiet gap while an own live turn still runs.
 */
describe('the stop square follows speech, not each utterance', () => {
  afterEach(() => { autoplayMode = 'final'; });

  it('exposes speaking', () => {
    speaking = true;
    const { result } = renderHook(() => useChatTts({ source: 'chat', socket: makeSocket(), messages: [] }));
    expect(result.current.speaking).toBe(true);
  });

  it('live own turn: a quiet gap between sentences keeps the square; the turn ending clears it', () => {
    autoplayMode = 'live';
    const socket = makeSocket(true);
    const view = renderHook((props: { s: ChatTtsSocket }) => useChatTts({
      source: 'chat', socket: props.s, messages: [],
    }), { initialProps: { s: socket } });
    speaking = true;
    view.rerender({ s: socket });
    act(() => { socket.onTurnEndRef.current?.('First part.', 'msg-1'); });
    speaking = false;           // the gap: next sentence not here yet
    view.rerender({ s: socket });
    expect(view.result.current.playingMessageId).toBe('msg-1');
    view.rerender({ s: { ...socket, ownTurn: false, isOwnTurn: () => false } });
    expect(view.result.current.playingMessageId).toBeNull();
  });

  it('a manual read clears when speech really ends', () => {
    const socket = makeSocket();
    const view = renderHook(() => useChatTts({ source: 'chat', socket, messages: [] }));
    act(() => { view.result.current.playMessage({ id: 'msg-3', content: 'hello' }); });
    speaking = true;
    view.rerender();
    expect(view.result.current.playingMessageId).toBe('msg-3');
    speaking = false;
    view.rerender();
    expect(view.result.current.playingMessageId).toBeNull();
  });
});
