// @vitest-environment node
/**
 * The pure roster helpers, tested without mounting anything.
 *
 * `phraseForWorkspace` earns a test file of its own because its ONLY consumers
 * live inside `components/Layout.tsx`, which cannot be mounted in a unit test --
 * the same reason `council-cascade.ts` and `modelPickerPlacement.ts` are their
 * own modules. An inline decision in Layout that nothing can reach is exactly
 * the shape that has shipped broken here before.
 *
 * The rest of this module's helpers are driven through
 * `components/voice/VoiceRosterEditor.test.tsx`, where the control that calls
 * them lives; they are not restated here.
 */
import { describe, it, expect } from 'vitest';
import {
  phraseForWorkspace, rosterRow, terminalRowsFor, TERMINAL_ROW_DEFS,
  isEarlyStopPhrase, earlyStopAction, rosterPhraseError, rosterAliasesError,
  switchToRowsFor, dictateRowFor, sourceRowFor,
} from './voiceRoster';
import { MAIN_CHAT_WORKSPACE_ID } from './voiceRouting';

const END_PHRASES = ['over to you', 'okay send it', 'send it', 'go ahead', 'over'];
// The default config's wake vocabulary (wakePhrasesOf on the defaults).
const WAKE_PHRASES = ['hey jarvis', 'jarvis'];

describe('rosterRow -- workspace-less actions', () => {
  it('omits the workspaceId KEY for every terminal action, exactly as dictate does', () => {
    for (const action of ['terminal', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalSelect'] as const) {
      const row = rosterRow('zap', action, 'fw-should-be-dropped');
      expect('workspaceId' in row, action).toBe(false);
      expect(row.action).toBe(action);
    }
  });
});

describe('terminalRowsFor -- the one-click terminal vocabulary', () => {
  it('writes the six default rows against the LIVE end phrases -- no collisions', () => {
    const rows = terminalRowsFor([], END_PHRASES, WAKE_PHRASES);
    expect(rows).toEqual(TERMINAL_ROW_DEFS.map((d) => ({ phrase: d.phrase, action: d.action })));
    expect(rows).toHaveLength(6);
  });

  it('skips a phrase already taken, so a second click is a no-op for it', () => {
    const rows = terminalRowsFor([{ phrase: 'run it', action: 'terminalRun' }], END_PHRASES, WAKE_PHRASES);
    expect(rows.some((r) => r.phrase === 'run it')).toBe(false);
    expect(rows).toHaveLength(5);
  });

  it('skips a phrase the validators would refuse, never 400ing the whole save', () => {
    // An end-phrase vocabulary containing "it" collides with every phrase
    // CONTAINING that substring -- "run it", "read it" and "swITch terminal"
    // (containment is the server's rule, not word-bounded). The survivors
    // still land.
    const rows = terminalRowsFor([], ['it'], WAKE_PHRASES);
    expect(rows.map((r) => r.phrase)).toEqual(['terminal', 'stop', 'show terminal']);
  });

  it('is fully idempotent: with all five present it writes nothing', () => {
    const first = terminalRowsFor([], END_PHRASES, WAKE_PHRASES);
    expect(terminalRowsFor(first, END_PHRASES, WAKE_PHRASES)).toEqual([]);
  });
});

describe('earlyStopAction -- the sanctioned early fires', () => {
  const AGENTS = [
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'stop it', action: 'terminalStop' as const },
    { phrase: 'stop', action: 'stopAll' as const },
    { phrase: 'run it', action: 'terminalRun' as const },
  ];

  it('fires ONLY for terminalStop and stopAll rows -- every constituent must be idempotent', () => {
    expect(earlyStopAction(AGENTS, 'stop it')).toBe('terminalStop');
    expect(earlyStopAction(AGENTS, 'stop')).toBe('stopAll');
    expect(earlyStopAction(AGENTS, 'run it')).toBeNull();
    expect(earlyStopAction(AGENTS, 'agent work')).toBeNull();
    expect(earlyStopAction(AGENTS, 'terminal')).toBeNull();
    // The boolean wrapper agrees by construction (it delegates).
    expect(isEarlyStopPhrase(AGENTS, 'stop')).toBe(true);
    expect(isEarlyStopPhrase(AGENTS, 'run it')).toBe(false);
  });
});

describe('phraseForWorkspace', () => {
  // WHY THIS IS NOT `agents.find(a => a.workspaceId === id)`: one workspace can
  // legitimately carry TWO rows -- "agent anita" (route) and "switch to anita"
  // (view) -- and both call sites feed the answer to a spoken cue's {agent}
  // placeholder. A bare find is FIRST-WINS on array order, so a view row ahead
  // of its route row makes the app say "No address. Sent to switch to anita."
  // and "switch to anita is done." The rendered file for that sentence really
  // does exist: voice-cue-render expands {agent} per ROW PHRASE and keys the
  // manifest by it, so the wrong line is not just possible, it is reachable.
  const ANITA = 'fw-anita';

  it('prefers the ROUTE row when a workspace also has a view row', () => {
    expect(phraseForWorkspace([
      { phrase: 'agent anita', workspaceId: ANITA },
      { phrase: 'switch to anita', workspaceId: ANITA, action: 'view' },
    ], ANITA)).toBe('agent anita');
  });

  it('prefers the route row even when the VIEW row comes first', () => {
    // The ordering that makes a bare find wrong. Bulk-add appends, so today the
    // route rows happen to lead -- which is precisely why this was latent and
    // why pinning it matters: deleting a route row, or any future reorder,
    // silently changes what the room hears.
    expect(phraseForWorkspace([
      { phrase: 'switch to anita', workspaceId: ANITA, action: 'view' },
      { phrase: 'agent anita', workspaceId: ANITA },
    ], ANITA)).toBe('agent anita');
  });

  it('treats an ABSENT action as route, because that is what absence means', () => {
    // The 13 live rows carry no action field at all. If absence did not count
    // as route here, the fix would name the view row on every real table.
    expect(phraseForWorkspace([
      { phrase: 'switch to anita', workspaceId: ANITA, action: 'view' },
      { phrase: 'agent anita', workspaceId: ANITA },
    ], ANITA)).toBe('agent anita');
  });

  it('falls back to a view row when that is the only row naming the workspace', () => {
    // Naming it awkwardly beats not naming it: with no phrase the cue drops to
    // its agentless line, which cannot say where the turn went -- and for
    // sentFallback that is the whole point of the stage.
    expect(phraseForWorkspace([
      { phrase: 'switch to anita', workspaceId: ANITA, action: 'view' },
    ], ANITA)).toBe('switch to anita');
  });

  it('returns null when no row names the workspace', () => {
    // A real state, not an error: the displayed chat may simply have no row.
    // Both call sites coalesce it into the "use the agentless line" path.
    expect(phraseForWorkspace([{ phrase: 'agent work', workspaceId: 'fw-work' }], ANITA)).toBeNull();
    expect(phraseForWorkspace([], ANITA)).toBeNull();
  });

  it('handles the main-chat sentinel exactly like a workspace id', () => {
    // The sentinel is now bulk-addable as a view row, so it is the id most
    // likely to carry both kinds at once.
    expect(phraseForWorkspace([
      { phrase: 'switch to main chat', workspaceId: MAIN_CHAT_WORKSPACE_ID, action: 'view' },
      { phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID },
    ], MAIN_CHAT_WORKSPACE_ID)).toBe('agent chat');
  });

  it('ignores a dictate row, which names no workspace at all', () => {
    expect(phraseForWorkspace([
      { phrase: 'dictate', action: 'dictate' },
      { phrase: 'agent anita', workspaceId: ANITA },
    ], ANITA)).toBe('agent anita');
  });
});

describe('earlyStopAction -- aliases (2026-10-15)', () => {
  it('an ALIAS of a stop row fires early exactly like its phrase', () => {
    const agents = [{ phrase: 'stop', aliases: ['halt'], action: 'stopAll' as const }];
    expect(earlyStopAction(agents, 'halt')).toBe('stopAll');
  });
});

// The editor must refuse what the SERVER refuses (voice-config.js
// validateRoutingCoherence): every configured form -- phrase AND alias -- is
// held to one duplicate, prefix, wake and end-phrase rule.
describe('aliases are taken phrases (2026-10-16)', () => {
  const ANITA = [{ phrase: 'agent anita', workspaceId: 'fw-a', aliases: ['switch to anita'] }];

  it('rosterPhraseError refuses a phrase equal to another row ALIAS', () => {
    expect(rosterPhraseError('switch to anita', ANITA, END_PHRASES, WAKE_PHRASES)).toMatch(/already/);
  });

  it('rosterPhraseError refuses a prefix clash with another row alias', () => {
    expect(rosterPhraseError('switch to anita now', ANITA, END_PHRASES, WAKE_PHRASES)).toMatch(/prefix/);
  });

  it('switchToRowsFor skips a phrase an existing alias already holds', () => {
    const existing = [
      { phrase: 'agent anita', workspaceId: 'fw-a', aliases: ['switch to anita'] },
    ];
    expect(switchToRowsFor([{ id: 'fw-a', name: 'Anita' }], existing)).toEqual([]);
  });

  it('dictateRowFor returns null when an alias already says "dictate"', () => {
    const existing = [{ phrase: 'agent anita', workspaceId: 'fw-a', aliases: ['dictate'] }];
    expect(dictateRowFor(existing, END_PHRASES, WAKE_PHRASES)).toBeNull();
  });
});

describe('rosterAliasesError -- the server rules, applied to one alias list', () => {
  const agents = [
    { phrase: 'agent wilma', workspaceId: 'fw-w' },
    { phrase: 'agent bob', workspaceId: 'fw-b', aliases: ['agent rob'] },
  ];
  it('accepts a clean list', () => {
    expect(rosterAliasesError('agent wilma', ['agent vilma'], agents, END_PHRASES, WAKE_PHRASES)).toBeNull();
  });
  it('refuses an alias equal to its own phrase', () => {
    expect(rosterAliasesError('agent wilma', ['agent wilma'], agents, END_PHRASES, WAKE_PHRASES)).toMatch(/already/);
  });
  it('refuses an alias equal to another row phrase or alias', () => {
    expect(rosterAliasesError('agent wilma', ['agent bob'], agents, END_PHRASES, WAKE_PHRASES)).toMatch(/already/);
    expect(rosterAliasesError('agent wilma', ['agent rob'], agents, END_PHRASES, WAKE_PHRASES)).toMatch(/already/);
  });
  it('refuses two equal aliases in the same list', () => {
    expect(rosterAliasesError('agent wilma', ['agent v', 'agent v'], agents, END_PHRASES, WAKE_PHRASES)).toMatch(/already/);
  });
  it('refuses an alias containing an end phrase', () => {
    expect(rosterAliasesError('agent wilma', ['agent go ahead'], agents, END_PHRASES, WAKE_PHRASES)).toMatch(/end phrase/);
  });
  it('does not treat the CURRENT aliases as taken when they are being replaced', () => {
    const own = [{ phrase: 'agent wilma', workspaceId: 'fw-w', aliases: ['agent vilma'] }];
    expect(rosterAliasesError('agent wilma', ['agent vilma', 'agent sam'], own, END_PHRASES, WAKE_PHRASES)).toBeNull();
  });
});

describe('sourceRowFor -- one phrase-to-configured-row mapping', () => {
  const agents = [{ phrase: 'agent wilma', aliases: ['agent vilma'], workspaceId: 'fw-w' }];
  it('maps an alias and a derived phrase to the configured row', () => {
    expect(sourceRowFor(agents, 'agent vilma')?.row.phrase).toBe('agent wilma');
    expect(sourceRowFor(agents, 'switch to vilma')?.row.phrase).toBe('agent wilma');
    expect(sourceRowFor(agents, 'agent wilma')?.row.phrase).toBe('agent wilma');
  });
  it('is null for a phrase nothing matches', () => {
    expect(sourceRowFor(agents, 'nonsense')).toBeNull();
  });
});
