// @vitest-environment jsdom
/**
 * A spoken cue must play through the SHARED AudioContext, never a fresh
 * `new Audio()`.
 *
 * Measured on the owner's iPhone (Brave, iOS 18.5) 2026-08-26: every cue logged
 * `cue-start` and `cue-end` on the SAME millisecond and nothing was heard. A
 * media element created outside a user gesture is refused by the iOS autoplay
 * policy; the rejection was caught, reported as "could not play", and the wake
 * word, the routing and the delivery had all worked -- only the sound was gone.
 *
 * jsdom cannot reproduce an autoplay policy, so the catching assertion is
 * structural: the cue path must not construct a media element, and it must
 * reach `chime.ts`'s never-closed context, which a real gesture unlocked once.
 */
import { describe, it, expect } from 'vitest';
// `?raw` rather than fs: the client tsconfig carries no node types, so a
// source-assertion test that reads with fs fails `tsc -b` while passing vitest.
import source from './useSpeechOutput.ts?raw';
import chime from '../lib/chime.ts?raw';
import { CUE_ACTIVITY_START_REASON, CUE_ACTIVITY_END_REASON } from '../lib/tts-event-source';

/**
 * Comments stripped before the structural checks. The comment explaining WHY
 * `new Audio()` is forbidden contains the very string being forbidden, so an
 * assertion over the raw file fails on its own documentation.
 */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('the spoken-cue play path', () => {
  it('does NOT construct a media element', () => {
    expect(code).not.toMatch(/new Audio\s*\(/);
  });

  it('plays through the shared cue engine', () => {
    expect(source).toMatch(/playCueUrl/);
    expect(source).toMatch(/from '\.\.\/lib\/chime'/);
  });

  it('still publishes speech activity around the cue, on BOTH edges', () => {
    // The reply gate reads this; a cue that reported only its start would hold
    // the wake detector disarmed for the life of the page. Since 2026-08-27 the
    // reasons are the SHARED constants from tts-event-source -- the gate uses
    // them to tell a cue from the ANSWER, so an inline string here would make
    // the app's own cue read as the reply starting.
    expect(source).toMatch(/markSpeechActivity\(true, CUE_ACTIVITY_START_REASON\)/);
    expect(source).toMatch(/markSpeechActivity\(false, CUE_ACTIVITY_END_REASON\)/);
    // In a finally, so a refusal cannot latch the gate open.
    expect(source).toMatch(/finally\s*\{[\s\S]*?CUE_ACTIVITY_END_REASON/);
  });

  it('takes the cue reasons from the ONE definition site, and their values hold', () => {
    // The constants must be the imported ones, not a local re-declaration that
    // could drift from what the wake gate's predicate matches.
    expect(source).toMatch(
      /import \{[\s\S]*?CUE_ACTIVITY_START_REASON[\s\S]*?\} from '\.\.\/lib\/tts-event-source'/,
    );
    expect(code).not.toMatch(/const CUE_ACTIVITY_(START|END)_REASON/);
    // The values are trace vocabulary: `reason=cue-start` in
    // CONFIG/voice-trace.log is how the premature-re-arm defect was diagnosed,
    // so a renamed value silently breaks every saved grep and runbook.
    expect(CUE_ACTIVITY_START_REASON).toBe('cue-start');
    expect(CUE_ACTIVITY_END_REASON).toBe('cue-end');
  });
});

describe('the shared cue engine', () => {
  it('decodes into the shared context rather than creating one per cue', () => {
    expect(chime).toMatch(/playCueUrl/);
    expect(chime).toMatch(/getBeepCtx\(\)/);
    expect(chime).toMatch(/decodeAudioData/);
    // iOS caps concurrent AudioContexts; the whole point of this module is that
    // there is exactly one and it is never closed.
    expect(chime.match(/new Ctor\(\)/g) || []).toHaveLength(1);
  });

  it('caches decoded buffers, since a cue replays for the life of the page', () => {
    expect(chime).toMatch(/cueBuffers/);
  });
});
