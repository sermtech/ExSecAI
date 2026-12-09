// @vitest-environment jsdom
/**
 * Agent routing through the real hook: the authoritative route/cancel decision
 * at the finished transcript.
 *
 * The reducer suite (lib/voiceSessionMachine.routing.test.ts) proves the
 * non-authoritative pill/cue half; this proves the half that matters when it is
 * wrong -- delivery. The decision runs ONCE, inside the same holdsTurn +
 * ownsTurn guards the end-phrase strip already lives in, via the ONE shared
 * finalize helper (scripts/core/voice-routing.js#finalizeRoutedTranscript), so
 * it is attributed to the turn the server echoed and a trailing partial from
 * the previous turn can never route this one.
 *
 * THE DELICATE PART is the cancellation: it is a SIGNAL ONLY. `useWakeAgent`
 * switches Phoenix OFF on 'idle' WITH an errorMessage, so a no-address report
 * that also altered the settling would disarm the hands-free agent every time
 * somebody forgot to say the agent's name. A preserved turn delivered nothing, so wake
 * mode settles to 'cooldown' (FINAL_SETTLED delivered:false) and then re-arms.
 *
 * Mock scaffolding matches useVoiceSession.wake.test.ts: the wake detector is
 * controllable so a real wake turn can be driven end to end.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { VoicePeek } from '../lib/voiceTurn';
import { makeVoiceSocket as makeSocket } from '../lib/voiceTestKit';
import type { UseVoiceSessionOptions } from './useVoiceSession';
import { ABSOLUTE_MAX_TURN_MS } from '../lib/voiceSessionMachine';

let onAudioData: ((data: Float32Array, rate?: number) => void) | null = null;
const audioStartRecording = vi.fn();
const audioStopRecording = vi.fn();

vi.mock('./useAudioSession', () => ({
  useAudioSession: (opts: { onAudioData: (d: Float32Array, r?: number) => void }) => {
    onAudioData = opts.onAudioData;
    return {
      initSession: vi.fn(async () => {}),
      startRecording: audioStartRecording,
      stopRecording: audioStopRecording,
      isRecording: false,
      isSessionActive: true,
      getAudioLevel: () => 0,
      destroySession: vi.fn(),
    };
  },
}));

const vadCallbacks: { onSpeechEnd?: () => void; onSpeechStart?: () => void } = {};
vi.mock('./useVad', () => ({
  useVad: (opts: { onSpeechEnd?: () => void; onSpeechStart?: () => void }) => {
    vadCallbacks.onSpeechEnd = opts.onSpeechEnd;
    vadCallbacks.onSpeechStart = opts.onSpeechStart;
    return {
      init: vi.fn(async () => {}), feedAudio: vi.fn(), flush: vi.fn(async () => {}),
      reset: vi.fn(), isLoading: false, isReady: true, error: null, destroy: vi.fn(),
      dropBacklog: vi.fn(),
      takeFrameStats: () => ({
        framesEnqueued: 0, framesProcessed: 0, skipped: 0, fallbackChunks: 0,
        maxScore: 0, longestRunMs: 0, misfires: 0,
      }),
    };
  },
}));

let wakeFires = false;
vi.mock('../lib/wakeWord', () => ({
  loadWakeWordDetector: vi.fn(async () => ({
    feed: async () => ({ score: wakeFires ? 0.9 : 0.1, fired: wakeFires }),
    reset: vi.fn(),
  })),
  WAKE_WORD_MODEL_URLS: { mel: 'm', embedding: 'e', wake: 'w' },
}));

vi.mock('../lib/chime', () => ({ beep: vi.fn(), playChime: vi.fn(), getBeepCtx: () => null }));

const frame = () => new Float32Array(1280);

const ROUTING = {
  mode: 'multi',
  agents: [
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'agent personal', workspaceId: 'fw-personal' },
    { phrase: 'switch to work', workspaceId: 'fw-work', action: 'view' },
    { phrase: 'dictate', action: 'dictate' },
  ],
} as const;

const END_PHRASES = ['over to you', 'send it', 'go ahead', 'over'];

beforeEach(() => {
  onAudioData = null;
  audioStartRecording.mockClear();
  audioStopRecording.mockClear();
  wakeFires = false;
  vadCallbacks.onSpeechEnd = undefined;
  vadCallbacks.onSpeechStart = undefined;
});

afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

async function importHook() {
  vi.resetModules();
  return (await import('./useVoiceSession')).useVoiceSession;
}

type SttResult = { text: string; chunkId: string; timestamp: string; turnId?: number | null } | null;

/** Stand a wake session up and drive it to an open, speaking turn. */
async function mountWake(overrides: Partial<UseVoiceSessionOptions> = {}) {
  const useVoiceSession = await importHook();
  const { socket, startStt, stopStt } = makeSocket();
  const onTurn = vi.fn();
  const onDictate = vi.fn();
  const onCueBoundary = vi.fn();
  const onDiscardedTranscript = vi.fn();
  const view = renderHook(
    ({ peek, result }: { peek: VoicePeek; result: SttResult }) =>
      useVoiceSession({
        socket: { ...socket, sttPeek: peek, sttResult: result },
        mode: 'wake', wakeEngine: 'openwakeword',
        sink: 'turn',
        endpoint: 'endword',
        endPhrases: END_PHRASES,
        routing: ROUTING,
        onCueBoundary,
        onDiscardedTranscript,
        onDictate,
        onTurn,
        ...overrides,
      }),
    { initialProps: { peek: { text: '', turnId: null } as VoicePeek, result: null as SttResult } },
  );
  await act(async () => { await view.result.current.start(); });
  wakeFires = true;
  await act(async () => { onAudioData?.(frame(), 16000); });
  wakeFires = false;
  const turnId = (startStt.mock.calls[0][0] as { turnId: number }).turnId;
  await act(async () => { vadCallbacks.onSpeechStart?.(); });
  return { view, startStt, stopStt, onTurn, onDictate, onCueBoundary, onDiscardedTranscript, turnId };
}

/** Close the turn (endword: phrase at the tail, then the pause) and hand the final in. */
async function finishTurn(
  h: Awaited<ReturnType<typeof mountWake>>,
  spokenTail: string,
  finalText: string,
) {
  await act(async () => {
    h.view.rerender({ peek: { text: spokenTail, turnId: h.turnId }, result: null });
  });
  await act(async () => { vadCallbacks.onSpeechEnd?.(); });
  await act(async () => {
    h.view.rerender({
      peek: { text: '', turnId: h.turnId },
      result: { text: finalText, chunkId: 'c1', timestamp: 't', turnId: h.turnId },
    });
  });
}

describe('delivery with a resolved action', () => {
  it('routes an addressed turn: both strips applied, action on the meta', async () => {
    const h = await mountWake();
    await finishTurn(h,
      'jarvis agent work check the deploy send it',
      'jarvis agent work check the deploy send it');

    expect(h.onTurn).toHaveBeenCalledTimes(1);
    expect(h.onTurn.mock.calls[0][0]).toBe('check the deploy');
    // A row with no `action` field is a ROUTE row -- absence means route, and
    // the live roster's rows are exactly the ones that carry no action field.
    expect(h.onTurn.mock.calls[0][1]).toMatchObject({
      action: { type: 'route', workspaceId: 'fw-work', phrase: 'agent work' },
    });
    expect(h.onCueBoundary).not.toHaveBeenCalled();
    expect(h.onDiscardedTranscript).not.toHaveBeenCalled();
    expect(h.view.result.current.errorMessage).toBeNull();
  });

  it('surfaces addressHeard for the pill while the turn is still open', async () => {
    const h = await mountWake();
    expect(h.view.result.current.addressHeard).toBeNull();
    await act(async () => {
      h.view.rerender({ peek: { text: 'jarvis agent work check', turnId: h.turnId }, result: null });
    });
    expect(h.view.result.current.addressHeard).toBe('agent work');
  });

  it('single mode (routing absent) is today behavior: delivered, no action', async () => {
    const h = await mountWake({ routing: undefined });
    await finishTurn(h, 'what time is it send it', 'what time is it send it');

    expect(h.onTurn).toHaveBeenCalledTimes(1);
    expect(h.onTurn.mock.calls[0][0]).toBe('what time is it');
    expect(h.onTurn.mock.calls[0][1].action).toBeNull();
    expect(h.view.result.current.errorMessage).toBeNull();
  });
});

describe('the send-nothing actions reach the sink THROUGH this hook', () => {
  // This suite exists because of a real defect that shipped green: the hook has
  // its OWN "is there anything to deliver" guard, upstream of the one in
  // wakeTurnDelivery, and only the downstream one carried the `view` exception.
  // Every test for that exception called deliverRoutedTurn DIRECTLY, so the
  // seam between the two was never driven and a bare "switch to work send it"
  // was silently dropped -- no switch, no cue, no error. Same shape as the
  // 2026-08-19 tail strip that shipped at one of its two sites.

  it('a BARE view phrase still reaches the sink, though it strips to nothing', async () => {
    const h = await mountWake();
    await finishTurn(h, 'switch to work send it', 'switch to work send it');

    expect(h.onTurn).toHaveBeenCalledTimes(1);
    // Empty text is the NORMAL case for a view row: its whole effect is the
    // switch, so the action -- not the payload -- is what must survive.
    expect(h.onTurn.mock.calls[0][0]).toBe('');
    expect(h.onTurn.mock.calls[0][1]).toMatchObject({
      action: { type: 'view', workspaceId: 'fw-work', phrase: 'switch to work' },
    });
    expect(h.view.result.current.errorMessage).toBeNull();
    expect(h.onCueBoundary).not.toHaveBeenCalled();
  });

  it('a view phrase WITH a payload carries the payload too', async () => {
    const h = await mountWake();
    await finishTurn(h, 'switch to work check the deploy send it', 'switch to work check the deploy send it');

    expect(h.onTurn).toHaveBeenCalledTimes(1);
    expect(h.onTurn.mock.calls[0][0]).toBe('check the deploy');
    expect(h.onTurn.mock.calls[0][1]).toMatchObject({ action: { type: 'view' } });
  });

  it('a dictate phrase reaches the sink with its payload', async () => {
    const h = await mountWake();
    await finishTurn(h, 'dictate buy milk and eggs send it', 'dictate buy milk and eggs send it');

    expect(h.onTurn).toHaveBeenCalledTimes(1);
    expect(h.onTurn.mock.calls[0][0]).toBe('buy milk and eggs');
    expect(h.onTurn.mock.calls[0][1]).toMatchObject({ action: { type: 'dictate' } });
  });

  it('an EMPTY dictate is still the loud no-op, not a delivery', async () => {
    // The counterweight: `view` gains the exception and `dictate` must not.
    // An explicit capture command with nothing to capture is a mistake worth
    // reporting, and delivering it would put an empty turn somewhere.
    const h = await mountWake();
    await finishTurn(h, 'dictate send it', 'dictate send it');

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.view.result.current.errorMessage).toMatch(/nothing was captured/i);
    expect(h.onCueBoundary).toHaveBeenCalledWith('cancelled', { reason: 'empty_payload' });
  });

  it('an ADDRESSED route that strips to nothing stays the QUIET path', async () => {
    // And the other counterweight: "agent work send it" is an abandoned press,
    // not an action. It must not start delivering just because view does.
    const h = await mountWake();
    await finishTurn(h, 'agent work send it', 'agent work send it');

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.view.result.current.errorMessage).toBeNull();
    expect(h.onCueBoundary).not.toHaveBeenCalled();
  });
});

describe('cancellation: no address in multi mode', () => {
  it('calls NO sink, reports, fires both callbacks, and the turn still settles', async () => {
    // `unaddressed: 'cancel'` is stated EXPLICITLY because the shipped default
    // is now 'current' -- an unmatched turn falls back to the displayed chat.
    // This suite pins the other policy, which is the one-field way back to
    // fail-fast, and having to opt into it here is itself proof the option
    // reaches the matcher.
    const h = await mountWake({ routing: { ...ROUTING, unaddressed: 'cancel' } });
    await finishTurn(h, 'what time is it send it', 'what time is it send it');

    // Nothing delivered anywhere.
    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onDictate).not.toHaveBeenCalled();

    // The refusal is loud and names the fix.
    expect(h.view.result.current.errorMessage).toMatch(/No agent was addressed/);
    expect(h.view.result.current.errorMessage).toMatch(/agent work/);

    // The spoken-cue boundary and the composer preservation (decision 7.1).
    expect(h.onCueBoundary).toHaveBeenCalledTimes(1);
    expect(h.onCueBoundary).toHaveBeenCalledWith('cancelled', { reason: 'no_address' });
    expect(h.onDiscardedTranscript).toHaveBeenCalledTimes(1);
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('what time is it');

    // A SIGNAL ONLY: the turn settles exactly as an empty final does. NOT
    // 'idle' -- that plus an errorMessage is what useWakeAgent reads as a dead
    // session and answers by switching the hands-free agent off. And 'cooldown',
    // not 'speaking' (2026-10-08): nothing was delivered, so there is no reply
    // to wait out.
    expect(h.view.result.current.voiceState).toBe('cooldown');
  });

  it('an address with no instruction stays the QUIET empty-turn path', async () => {
    // "agent work send it" strips to nothing: an empty instruction, not a
    // refusal. The existing not-sent behavior covers it, with no error and no
    // discarded-transcript callback -- there is nothing to preserve.
    const h = await mountWake();
    await finishTurn(h, 'jarvis agent work send it', 'jarvis agent work send it');

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onCueBoundary).not.toHaveBeenCalled();
    expect(h.onDiscardedTranscript).not.toHaveBeenCalled();
    expect(h.view.result.current.errorMessage).toBeNull();
    // Nothing delivered, so straight to the cooldown (2026-10-08).
    expect(h.view.result.current.voiceState).toBe('cooldown');
  });
});

describe('a DAMAGED address (uncertain_address, 2026-10-29) is never delivered', () => {
  it('with a suggestion: no sink, the words go to onUncertainAddress UNSENT, cancelled cue', async () => {
    // "agent personal, check the deploy" heard with its first word lost. Under
    // the owner's live `unaddressed: current` this was SENT to the displayed chat.
    const onUncertainAddress = vi.fn();
    const h = await mountWake({ onUncertainAddress });
    await finishTurn(h, 'Personal, check the deploy send it', 'Personal, check the deploy send it');

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onDictate).not.toHaveBeenCalled();
    expect(onUncertainAddress).toHaveBeenCalledTimes(1);
    expect(onUncertainAddress).toHaveBeenCalledWith(
      'check the deploy',
      { type: 'route', workspaceId: 'fw-personal', phrase: 'agent personal' },
    );
    expect(h.onDiscardedTranscript).not.toHaveBeenCalled();
    expect(h.onCueBoundary).toHaveBeenCalledWith('cancelled', { reason: 'uncertain_address' });
    // The consumer's notice says it; the error chip stays clear.
    expect(h.view.result.current.errorMessage).toBeNull();
    expect(h.view.result.current.voiceState).toBe('cooldown');
  });

  it('with NO suggestion (two agents fit): the words go to the displayed composer and the error names the ambiguity', async () => {
    const onUncertainAddress = vi.fn();
    const routing = {
      mode: 'multi',
      agents: [
        { phrase: 'agent church', workspaceId: 'fw-a' },
        { phrase: 'context church', workspaceId: 'fw-b' },
      ],
    } as const;
    const h = await mountWake({ routing, onUncertainAddress });
    await finishTurn(h, 'Church, reply with olive send it', 'Church, reply with olive send it');

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(onUncertainAddress).not.toHaveBeenCalled();
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('Church, reply with olive');
    expect(h.onCueBoundary).toHaveBeenCalledWith('cancelled', { reason: 'uncertain_address' });
    expect(h.view.result.current.errorMessage).toMatch(/more than one agent/i);
  });
});

describe('routing never reaches the other capture modes', () => {
  it('a direct-mode dictation is NEVER cancelled for lacking an address', async () => {
    // The composer runs this same hook. Routing is a wake-turn contract
    // (design section 8); a dictation must not need to say "agent work".
    const useVoiceSession = await importHook();
    const { socket, startStt } = makeSocket();
    const onTurn = vi.fn();
    const view = renderHook(
      ({ peek, result }: { peek: VoicePeek; result: SttResult }) =>
        useVoiceSession({
          socket: { ...socket, sttPeek: peek, sttResult: result },
          mode: 'direct',
          sink: 'turn',
          endpoint: 'endword',
          endPhrases: END_PHRASES,
          routing: ROUTING,
          onDictate: vi.fn(),
          onTurn,
        }),
      { initialProps: { peek: { text: '', turnId: null } as VoicePeek, result: null as SttResult } },
    );
    await act(async () => { await view.result.current.start(); });
    const turnId = (startStt.mock.calls[0][0] as { turnId: number }).turnId;

    await act(async () => {
      view.rerender({
        peek: { text: '', turnId },
        result: { text: 'note this down send it', chunkId: 'c1', timestamp: 't', turnId },
      });
    });

    expect(onTurn).toHaveBeenCalledTimes(1);
    expect(onTurn.mock.calls[0][0]).toBe('note this down');
    expect(view.result.current.errorMessage).toBeNull();
  });
});


describe('the affirmative-close rule: a watchdog close never delivers', () => {
  // The 2026-08-27 room leak, at the hook level: the five-minute ceiling used
  // to close AND DELIVER, and under `unaddressed: 'current'` the displayed
  // agent received five minutes of a private conversation with no undo. Owner
  // decision: a close the user never signalled sends NOTHING -- the words go
  // to the recovery surface (errorMessage + cancelled cue + the composer), so
  // a legitimate long dictation costs one manual Send instead of a leak.
  it('preserves a CEILING-closed turn to the composer -- nothing is sent anywhere', async () => {
    vi.useFakeTimers();
    const h = await mountWake();
    await act(async () => {
      h.view.rerender({ peek: { text: 'the room talking and talking', turnId: h.turnId }, result: null });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(ABSOLUTE_MAX_TURN_MS + 100); });   // wake ceiling fires
    await act(async () => {
      h.view.rerender({
        peek: { text: '', turnId: h.turnId },
        result: { text: 'the room talking and talking', chunkId: 'c1', timestamp: 't', turnId: h.turnId },
      });
    });

    expect(h.onTurn).not.toHaveBeenCalled();
    expect(h.onDictate).not.toHaveBeenCalled();
    expect(h.onCueBoundary).toHaveBeenCalledWith('cancelled', { reason: 'watchdog_close' });
    expect(h.onDiscardedTranscript).toHaveBeenCalledWith('the room talking and talking');
    expect(h.view.result.current.errorMessage).toMatch(/not sent/i);
  });

  it('still settles the turn -- wake mode lands in cooldown then armed, never idle-with-error', async () => {
    // The same signal-only contract the no_address cancellation holds:
    // useWakeAgent switches Phoenix OFF on 'idle' WITH an errorMessage, so a
    // preserve that also altered the settling would disarm the hands-free
    // agent every time the ceiling fired. A wake turn's ceiling is
    // ABSOLUTE_MAX_TURN_MS whatever endwordMaxTurnMs says, and a turn that
    // delivered nothing settles to cooldown (not speaking) and then re-arms.
    vi.useFakeTimers();
    const h = await mountWake();
    await act(async () => {
      h.view.rerender({ peek: { text: 'words on screen', turnId: h.turnId }, result: null });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(ABSOLUTE_MAX_TURN_MS + 100); });
    await act(async () => {
      h.view.rerender({
        peek: { text: '', turnId: h.turnId },
        result: { text: 'words on screen', chunkId: 'c1', timestamp: 't', turnId: h.turnId },
      });
    });
    expect(h.view.result.current.voiceState).toBe('cooldown');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(h.view.result.current.voiceState).toBe('armed');
    expect(h.onTurn).not.toHaveBeenCalled();
  });
});

describe('the drifted-final reconcile rides the close reason (case B through the hook)', () => {
  it('strips a drifted end phrase when the reducer closed the turn on one', async () => {
    // The turn was CLOSED by 'send it' heard in a partial; the server's final
    // is a different decode that kept filling, so the phrase is no longer at
    // its tail and the end-anchored strip alone would deliver "check the
    // deploy send it up just in shop" -- the 2026-08-27 case B delivery,
    // reproduced byte-shape here. Only the reducer knows the close reason,
    // and this is the test that the hook actually hands it to finalize.
    const h = await mountWake();
    await finishTurn(h,
      'jarvis agent work check the deploy send it',
      'jarvis agent work check the deploy send it up just in shop');

    expect(h.onTurn).toHaveBeenCalledTimes(1);
    expect(h.onTurn.mock.calls[0][0]).toBe('check the deploy');
  });
});
