// The live dictation preview's two pure rules: where the ghost sits in the typed
// text, and whether a wake turn lands in the chat on screen
// (docs/plans/2026-10-29-live-preview-everywhere.md).
import { describe, it, expect } from 'vitest';
import { mirrorParts, wakePreviewPlacement, wakePreviewText, type WakePreviewContext } from './livePreview';
import { spliceSpoken, appendSpoken } from '../hooks/useComposerSeed';
import { MAIN_CHAT_WORKSPACE_ID } from './voiceRouting';

const shown = (input: string, p: Parameters<typeof mirrorParts>[1]) => {
  const m = mirrorParts(input, p);
  return `${m.before}${m.ownLine ? '\n' : m.lead}${m.ghost}${m.trail}${m.after}`;
};

describe('mirrorParts: the ghost sits where the final lands', () => {
  it('appended: after the typed text with one space', () => {
    expect(shown('typed', { text: 'words', sends: false })).toBe('typed words');
    expect(shown('', { text: 'words', sends: false })).toBe('words');
  });

  it('sent alone: on its own line', () => {
    expect(shown('typed', { text: 'words', sends: true })).toBe('typed\nwords');
    expect(shown('', { text: 'words', sends: true })).toBe('words');
  });

  it('at a caret inside the text: exactly what spliceSpoken will produce', () => {
    for (const [input, at] of [['shopping list: and bread', 15], ['ab', 1], ['a b', 2], ['x ', 1]] as const) {
      expect(shown(input, { text: 'milk', sends: false, spoken: true, at })).toBe(spliceSpoken(input, 'milk', at).text);
    }
  });

  it('a caret at the end is the append', () => {
    expect(shown('typed', { text: 'words', sends: false, spoken: true, at: 5 })).toBe(appendSpoken('typed', 'words'));
  });
});

const MAIN = MAIN_CHAT_WORKSPACE_ID;
const ctx = (over: Partial<WakePreviewContext> = {}): WakePreviewContext => ({
  mode: 'multi', unaddressed: 'current', addressHeard: null,
  displayedWorkspaceId: 'ws-code', mainChatWorkspaceId: MAIN,
  agents: [
    { phrase: 'agent code', workspaceId: 'ws-code', aliases: ['coder'] },
    { phrase: 'agent church', workspaceId: 'ws-church' },
    { phrase: 'dictate', action: 'dictate' },
    { phrase: 'show me', workspaceId: 'ws-church', action: 'view' },
  ],
  ...over,
});

describe('wakePreviewPlacement: does the turn land in the chat on screen', () => {
  it('single mode: every turn goes to the main chat', () => {
    expect(wakePreviewPlacement(ctx({ mode: 'single', displayedWorkspaceId: MAIN }))).toEqual({ sends: true });
    expect(wakePreviewPlacement(ctx({ mode: 'single' }))).toBeNull();
  });

  it('multi, nothing addressed: the chat on screen gets it, unless unaddressed turns are cancelled', () => {
    expect(wakePreviewPlacement(ctx())).toEqual({ sends: true });
    expect(wakePreviewPlacement(ctx({ unaddressed: 'cancel' }))).toBeNull();
  });

  it('addressed to the chat on screen, by phrase or alias, any case', () => {
    expect(wakePreviewPlacement(ctx({ addressHeard: 'agent code' }))).toEqual({ sends: true });
    expect(wakePreviewPlacement(ctx({ addressHeard: 'Coder' }))).toEqual({ sends: true });
  });

  it('addressed to another agent, a view switch, or an unknown phrase: not here', () => {
    expect(wakePreviewPlacement(ctx({ addressHeard: 'agent church' }))).toBeNull();
    expect(wakePreviewPlacement(ctx({ addressHeard: 'show me' }))).toBeNull();
    expect(wakePreviewPlacement(ctx({ addressHeard: 'nobody' }))).toBeNull();
  });

  it('a dictate command goes INTO the composer on screen', () => {
    expect(wakePreviewPlacement(ctx({ addressHeard: 'dictate' }))).toEqual({ sends: false });
  });
});

describe('review fixes (2026-10-29)', () => {
  it('a wake word bound to the main chat with no roster row draws in the main chat', () => {
    // bindingTargetPhrase seeds 'main chat' for that binding.
    expect(wakePreviewPlacement(ctx({ addressHeard: 'main chat', displayedWorkspaceId: MAIN }))).toEqual({ sends: true });
    expect(wakePreviewPlacement(ctx({ addressHeard: 'main chat' }))).toBeNull();
  });

  it('the ghost drops the address the final strips, and is empty while only the address is heard', () => {
    const c = ctx({ addressHeard: 'agent code' });
    expect(wakePreviewText('agent code, run the tests', c, ['jarvis'])).toBe('run the tests');
    expect(wakePreviewText('agent code', c, ['jarvis'])).toBe('');
    expect(wakePreviewText('run the tests', ctx(), ['jarvis'])).toBe('run the tests');
    expect(wakePreviewText('dictate buy milk', ctx({ addressHeard: 'dictate' }), ['jarvis'])).toBe('buy milk');
  });
});

// Verifier finding (2026-10-29): a REMOTE preview (wake / desk) lands through
// appendSpoken / spliceSpoken, which handle trailing whitespace differently from
// the composer mic's own join. The ghost must use the rule its final uses.
describe('mirrorParts for a remote (spoken) preview', () => {
  const cases = ['Groceries:\n', 'trailing  ', 'plain', ''];
  it('unfocused: exactly where appendSpoken puts the final', () => {
    for (const input of cases) {
      expect(shown(input, { text: 'milk', sends: false, spoken: true })).toBe(appendSpoken(input, 'milk'));
    }
  });
  it('focused, caret anywhere including the end: exactly where spliceSpoken puts it', () => {
    for (const input of cases) {
      for (const at of [0, Math.floor(input.length / 2), input.length]) {
        expect(shown(input, { text: 'milk', sends: false, spoken: true, at })).toBe(spliceSpoken(input, 'milk', at).text);
      }
    }
  });
  it('the composer mic keeps its own join (no trim)', () => {
    expect(shown('Groceries:\n', { text: 'milk', sends: false })).toBe('Groceries:\n milk');
  });
});
