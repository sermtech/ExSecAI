import { describe, it, expect } from 'vitest';
import { endPhraseWithinBound, heardEndPhrase, stripEndPhrase } from './endword';

/**
 * Ported from butler's `test/test_endpointing_policies.py` (EndWordEnd), which is
 * where this design comes from. The cases are the ones that make the difference
 * between a usable end phrase and a keyword trigger nobody can live with.
 */
const PHRASES = ['over to you', 'send it', 'go ahead', 'over'];

describe('heardEndPhrase -- the phrase only counts at the TAIL', () => {
  it('hears the phrase at the end of what has been said so far', () => {
    expect(heardEndPhrase('add a retry to the fetch helper send it', PHRASES)).toBe(true);
  });

  it('does NOT hear it mid-sentence', () => {
    // The failure that makes a naive substring trigger unusable: "send it back
    // to the previous version" must keep listening.
    expect(heardEndPhrase('send it back to the previous version', PHRASES)).toBe(false);
    expect(heardEndPhrase('go ahead and delete the branch', PHRASES)).toBe(false);
  });

  it('scrolls off the tail as the user keeps talking', () => {
    // The same utterance, one word later. End-anchoring is what makes this
    // change its mind without any extra state.
    expect(heardEndPhrase('ship it over', PHRASES)).toBe(true);
    expect(heardEndPhrase('ship it over there', PHRASES)).toBe(false);
  });

  it('tolerates trailing punctuation and whitespace', () => {
    expect(heardEndPhrase('run the tests. send it.', PHRASES)).toBe(true);
    expect(heardEndPhrase('run the tests. send it!  ', PHRASES)).toBe(true);
    expect(heardEndPhrase('run the tests, send it?', PHRASES)).toBe(true);
  });

  it('ignores case', () => {
    expect(heardEndPhrase('Run The Tests. Send It.', PHRASES)).toBe(true);
  });

  it('is false for empty or phrase-free text', () => {
    expect(heardEndPhrase('', PHRASES)).toBe(false);
    expect(heardEndPhrase('   ', PHRASES)).toBe(false);
    expect(heardEndPhrase('i am still thinking', PHRASES)).toBe(false);
  });

  it('matches a WHOLE word, so "sender" is not "send it" and "overture" is not "over"', () => {
    expect(heardEndPhrase('the overture', PHRASES)).toBe(false);
    expect(heardEndPhrase('hand it over', PHRASES)).toBe(true);
  });

  it('is false when no phrases are configured, rather than matching everything', () => {
    expect(heardEndPhrase('send it', [])).toBe(false);
  });

  it('is not fooled by a regex metacharacter in a user-supplied phrase', () => {
    expect(heardEndPhrase('anything at all', ['.*'])).toBe(false);
    expect(heardEndPhrase('that is it .*', ['.*'])).toBe(true);
  });
});

describe('stripEndPhrase -- the phrase is control, not content', () => {
  it('takes the phrase off the end of the instruction', () => {
    expect(stripEndPhrase('add a retry and run the tests. send it.', PHRASES))
      .toBe('add a retry and run the tests.');
    expect(stripEndPhrase('do the thing over', PHRASES)).toBe('do the thing');
  });

  it('lets the LONGEST phrase win, so no dangling "to you" is left behind', () => {
    expect(stripEndPhrase('ship the branch over to you', PHRASES)).toBe('ship the branch');
  });

  it('leaves an empty string for a bare end phrase, rather than throwing', () => {
    expect(stripEndPhrase('send it', PHRASES)).toBe('');
    expect(stripEndPhrase('  over to you.  ', PHRASES)).toBe('');
  });

  it('strips a trailing comma left behind by the phrase', () => {
    expect(stripEndPhrase('rerun the suite, send it', PHRASES)).toBe('rerun the suite');
  });

  it('leaves a mid-sentence occurrence completely alone', () => {
    expect(stripEndPhrase('send it back to the previous version', PHRASES))
      .toBe('send it back to the previous version');
  });

  it('preserves the original casing of what it keeps', () => {
    expect(stripEndPhrase('Rerun The Suite. Send It.', PHRASES)).toBe('Rerun The Suite.');
  });

  it('returns the text unchanged when no phrases are configured', () => {
    expect(stripEndPhrase('send it', [])).toBe('send it');
  });
});

describe('punctuation inside a phrase', () => {
  // A transcriber inserts commas where it likes: "okay, send it." is the same
  // utterance as "okay send it". Matching only the literal spacing means the
  // phrase works or fails depending on the STT's punctuation mood.
  const P = ['okay send it', 'over to you', 'send it'];

  it('matches when the transcriber put a comma inside the phrase', () => {
    expect(heardEndPhrase('rerun the suite. okay, send it.', P)).toBe(true);
  });

  it('strips the whole phrase, comma and all, leaving no filler', () => {
    expect(stripEndPhrase('rerun the suite. okay, send it.', P)).toBe('rerun the suite.');
  });

  it('tolerates doubled spacing inside the phrase', () => {
    expect(heardEndPhrase('do the thing over  to  you', P)).toBe(true);
  });

  it('still refuses the phrase mid-sentence', () => {
    expect(heardEndPhrase('okay, send it back to the old version', P)).toBe(false);
  });
});

describe('non-ASCII phrases', () => {
  // JS `\w` and `\b` are ASCII-only, so a phrase starting with an accented
  // letter silently lost its word-boundary guard and matched mid-word. The app
  // supports multilingual STT, so a non-English end phrase is a real config.
  const FR = ['a toi'];
  const ACCENT = ['\u00e0 toi'];

  it('still guards a word boundary for an ASCII phrase', () => {
    expect(heardEndPhrase('voila a toi', FR)).toBe(true);
    expect(heardEndPhrase('voilaa toi', FR)).toBe(false);
  });

  it('guards the boundary for an accented phrase too', () => {
    expect(heardEndPhrase('\u00e0 toi', ACCENT)).toBe(true);
    expect(heardEndPhrase('voil\u00e0 toi', ACCENT)).toBe(false);
  });

  it('strips an accented phrase without eating the preceding word', () => {
    expect(stripEndPhrase('fais le truc \u00e0 toi', ACCENT)).toBe('fais le truc');
  });
});

describe('endPhraseWithinBound -- the phrase is at the tail, or nearly', () => {
  // The CLOSE-side companion to stripEndPhraseFromClosedTurn's 48-char
  // reconcile. Parakeet keeps decoding after the speaker stops and glues a few
  // tokens onto the partial the reducer is holding, which makes the end-anchored
  // test miss and the turn run to its ceiling. This asks the weaker question --
  // "is the phrase within CLOSE_DRIFT_BOUND_CHARS of the end" -- and the bound
  // is what keeps it from answering yes to a sentence the speaker is still
  // saying.
  const P = ['over to you', 'okay send it', 'send it', 'go ahead', 'over'];

  it('says yes at the tail, exactly as the strict matcher does', () => {
    expect(endPhraseWithinBound('run the tests, send it', P)).toBe(true);
  });

  it('says yes when the decoder glued a few tokens on after the phrase', () => {
    // The recorded 2026-08-27 case B, verbatim: 16 characters of decoder tail.
    expect(endPhraseWithinBound('okay send it up just in shop', P)).toBe(true);
  });

  it('still says NO to a sentence that merely contains the phrase', () => {
    // 24 characters follow the phrase here, and 29 below: this is the speaker
    // still talking, not the decoder trailing, and closing the turn on it would
    // send half an instruction.
    expect(endPhraseWithinBound('send it back to the old version', P)).toBe(false);
    expect(endPhraseWithinBound('send it back to the previous version', P)).toBe(false);
  });

  it('respects an explicit bound', () => {
    expect(endPhraseWithinBound('send it up just in shop', P, 8)).toBe(false);
    expect(endPhraseWithinBound('send it up just in shop', P, 40)).toBe(true);
  });

  it('says no when no phrase occurs at all, and on an empty list', () => {
    expect(endPhraseWithinBound('i am still thinking', P)).toBe(false);
    expect(endPhraseWithinBound('send it', [])).toBe(false);
  });

  it('keeps the same word boundaries as the strict matcher', () => {
    // "send it" must not hit inside "send items", and "over" must not hit
    // inside "the overture" -- the bound loosens the ANCHOR, never the word rule.
    expect(endPhraseWithinBound('send items to the printer', P)).toBe(false);
    expect(endPhraseWithinBound('play the overture', P)).toBe(false);
  });
});
