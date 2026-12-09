// @vitest-environment node
/**
 * Picking a spoken cue to play.
 *
 * The manifest holds a LIST per stage because a single fixed phrase per event
 * becomes a tone you stop hearing after a day -- the variation is the feature,
 * not decoration. Everything here is a lookup over already-rendered files: a
 * cue that has to be synthesized arrives about the time the user has started
 * their next sentence, which is worse than no cue at all.
 */
import { describe, it, expect } from 'vitest';
import { pickCueFile, cueUrl, hasAgentLines, type CueManifest } from './voiceCues';

const MANIFEST: CueManifest = {
  engineVersion: 'kokoro-1',
  stages: {
    sent: {
      'agent work': ['sent-0-aaa.wav', 'sent-1-bbb.wav'],
      'agent personal': ['sent-0-ccc.wav'],
    },
    cancelled: { '*': ['cancelled-0-ddd.wav'] },
    replyFinished: {},
  },
};

describe('pickCueFile', () => {
  it('picks a line rendered for the ADDRESSED agent', () => {
    const file = pickCueFile(MANIFEST, 'sent', 'agent work', () => 0);
    expect(file).toBe('sent-0-aaa.wav');
  });

  it('uses the random source to choose among the alternatives', () => {
    expect(pickCueFile(MANIFEST, 'sent', 'agent work', () => 0.99)).toBe('sent-1-bbb.wav');
  });

  it('falls back to the agentless list when the stage names no agent', () => {
    expect(pickCueFile(MANIFEST, 'cancelled', 'agent work', () => 0)).toBe('cancelled-0-ddd.wav');
  });

  it('returns null for a stage with nothing rendered -- the caller beeps instead', () => {
    expect(pickCueFile(MANIFEST, 'replyFinished', 'agent work', () => 0)).toBeNull();
  });

  it('returns null for an agent with no lines and no agentless fallback', () => {
    expect(pickCueFile(MANIFEST, 'sent', 'agent unknown', () => 0)).toBeNull();
  });

  it('returns null on a missing manifest rather than throwing into the voice path', () => {
    expect(pickCueFile(null, 'sent', 'agent work', () => 0)).toBeNull();
  });

  it('never indexes past the end of the list', () => {
    // Math.random() can return values arbitrarily close to 1; an off-by-one here
    // would be an intermittent silent cue, the worst kind to reproduce.
    expect(pickCueFile(MANIFEST, 'cancelled', null, () => 0.999999999)).toBe('cancelled-0-ddd.wav');
  });
});

describe('hasAgentLines', () => {
  // The client asks the server to render an agent's templated lines the first
  // time it plays a cue for that agent with none rendered (lazy agent cues,
  // 2026-10-08). This is the question that decides whether to ask.
  it('is true only when the stage has files under that exact agent phrase', () => {
    expect(hasAgentLines(MANIFEST, 'sent', 'agent work')).toBe(true);
    expect(hasAgentLines(MANIFEST, 'sent', 'agent unknown')).toBe(false);
    expect(hasAgentLines(MANIFEST, 'cancelled', 'agent work')).toBe(false);
    expect(hasAgentLines(MANIFEST, 'replyFinished', 'agent work')).toBe(false);
    expect(hasAgentLines(null, 'sent', 'agent work')).toBe(false);
  });
});

describe('cueUrl', () => {
  it('builds the served path for a rendered file', () => {
    expect(cueUrl('sent-0-aaa.wav')).toBe('/api/voice/cues/sent-0-aaa.wav');
  });
});
