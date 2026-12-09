/**
 * The five TERMINAL branches of the delivery fork
 * (docs/plans/2026-08-28-voice-terminal-control-design.md, phase 4).
 *
 * Every branch is asserted with doubles because the value of these actions is
 * partly what they do NOT do: no branch may touch the chat socket or the
 * agent seam -- a terminal turn addresses a PTY, never an agent -- and the
 * read branch must produce NO cue kind, because the read-back audio IS the
 * feedback and a cue would talk over it.
 */
import { describe, it, expect, vi } from 'vitest';
import { deliverRoutedTurn, expectsReply, earlyStopInput } from './wakeTurnDelivery';

const TERMINAL = { type: 'terminal', phrase: 'terminal' } as const;
const RUN = { type: 'terminalRun', phrase: 'run it' } as const;
const STOP = { type: 'terminalStop', phrase: 'stop it' } as const;
const READ = { type: 'terminalRead', phrase: 'read it' } as const;
const SELECT = { type: 'terminalSelect', phrase: 'switch terminal' } as const;
const SHOW = { type: 'terminalShow', phrase: 'show terminal' } as const;
const STOP_ALL = { type: 'stopAll', phrase: 'stop' } as const;

function makeDeps(overrides = {}) {
  return {
    sendToChat: vi.fn(),
    deliverToAgent: vi.fn(async () => true),
    terminalInput: vi.fn(async () => true),
    selectTerminal: vi.fn(async () => ({ ok: true as const, id: 'S1', projectId: 'p1' })),
    showTerminal: vi.fn(),
    stopEverything: vi.fn(),
    readTerminal: vi.fn(async () => 'PASS tests 3/3'),
    speakText: vi.fn(),
    echoRunCommand: vi.fn(),
    onCancelled: vi.fn(),
    onDelivered: vi.fn(),
    ...overrides,
  };
}

describe('deliverRoutedTurn -- terminal actions', () => {
  it('terminal: types the payload, touches no chat, reports typed', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('git status', TERMINAL, deps);
    expect(deps.terminalInput).toHaveBeenCalledWith({ text: 'git status' });
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'typed');
  });

  it('terminal: an empty payload is silence -- nothing typed, nothing reported', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('   ', TERMINAL, deps);
    expect(deps.terminalInput).not.toHaveBeenCalled();
    expect(deps.onDelivered).not.toHaveBeenCalled();
    expect(deps.onCancelled).not.toHaveBeenCalled();
  });

  it('terminalRun: types the payload AND presses enter in ONE call, then echoes', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('git status', RUN, deps);
    // One request, text before key, so staging and running cannot interleave
    // with another caller's write.
    expect(deps.terminalInput).toHaveBeenCalledWith({ text: 'git status', key: 'enter' });
    expect(deps.echoRunCommand).toHaveBeenCalledWith('git status');
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'ran');
  });

  it('terminalRun: an empty payload is a BARE ENTER -- no echo, still reported', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('', RUN, deps);
    expect(deps.terminalInput).toHaveBeenCalledWith({ key: 'enter' });
    expect(deps.echoRunCommand).not.toHaveBeenCalled();
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'ran');
  });

  it('terminalStop: presses ctrl-c and IGNORES any payload', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('right now please', STOP, deps);
    expect(deps.terminalInput).toHaveBeenCalledWith({ key: 'ctrl-c' });
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'stopped');
  });

  it('terminalRead: speaks the tail and fires NO delivered kind -- the audio is the feedback', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('', READ, deps);
    expect(deps.readTerminal).toHaveBeenCalled();
    expect(deps.speakText).toHaveBeenCalledWith('PASS tests 3/3');
    expect(deps.onDelivered).not.toHaveBeenCalled();
    expect(deps.onCancelled).not.toHaveBeenCalled();
  });

  it('terminalRead: an EMPTY terminal is said out loud, never silence', async () => {
    const deps = makeDeps({ readTerminal: vi.fn(async () => '') });
    await deliverRoutedTurn('', READ, deps);
    expect(deps.speakText).toHaveBeenCalledTimes(1);
    const spoken = (deps.speakText as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(spoken.length).toBeGreaterThan(0);
  });

  it('terminalRead: a failed read cancels loudly', async () => {
    const deps = makeDeps({ readTerminal: vi.fn(async () => null) });
    await deliverRoutedTurn('', READ, deps);
    expect(deps.speakText).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledWith('', 'undeliverable', { workspaceId: '', phrase: 'read it' });
  });

  it('terminalSelect: hands the spoken name to the target seam and reports terminalSwitched', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('build', SELECT, deps);
    expect(deps.selectTerminal).toHaveBeenCalledWith('build');
    expect(deps.showTerminal).toHaveBeenCalledWith({ ok: true, id: 'S1', projectId: 'p1' });
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'terminalSwitched');
  });

  it('terminalSelect: an unknown or ambiguous name cancels loudly with the text preserved', async () => {
    const deps = makeDeps({ selectTerminal: vi.fn(async () => ({ ok: false as const })) });
    await deliverRoutedTurn('nonesuch', SELECT, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('nonesuch', 'undeliverable', { workspaceId: '', phrase: 'switch terminal' });
    expect(deps.onDelivered).not.toHaveBeenCalled();
  });

  it('terminalShow bare: opens the terminal window, retargets NOTHING, reports terminalShown', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('', SHOW, deps);
    expect(deps.showTerminal).toHaveBeenCalled();
    expect(deps.selectTerminal).not.toHaveBeenCalled();
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'terminalShown');
  });

  it('terminalShow with a name: retargets FIRST, then shows -- the doubled switch-and-look', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('build', SHOW, deps);
    expect(deps.selectTerminal).toHaveBeenCalledWith('build');
    expect(deps.showTerminal).toHaveBeenCalledWith({ ok: true, id: 'S1', projectId: 'p1' });
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'terminalShown');
  });

  it('terminalShow with an UNKNOWN name cancels loudly and does NOT open the window', async () => {
    // Showing anyway would put the WRONG terminal in front of the user with a
    // success cue playing over it -- a misroute with a scene change on top.
    const deps = makeDeps({ selectTerminal: vi.fn(async () => ({ ok: false as const })) });
    await deliverRoutedTurn('nonesuch', SHOW, deps);
    expect(deps.showTerminal).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledWith('nonesuch', 'undeliverable', { workspaceId: '', phrase: 'show terminal' });
  });

  it('stopAll: one seam stops everything, payload ignored, reports stopped', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('everything now', STOP_ALL, deps);
    expect(deps.stopEverything).toHaveBeenCalled();
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'stopped');
  });

  it('stopAll bare is deliverable and stops', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('', STOP_ALL, deps);
    expect(deps.stopEverything).toHaveBeenCalled();
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'stopped');
  });

  it('every terminal action CANCELS no_host when its seam is absent -- never a silent no-op', async () => {
    for (const [action, absent] of [
      [TERMINAL, { terminalInput: undefined }],
      [RUN, { terminalInput: undefined }],
      [STOP, { terminalInput: undefined }],
      [READ, { readTerminal: undefined }],
      [READ, { speakText: undefined }],
      [SELECT, { selectTerminal: undefined }],
      [SHOW, { showTerminal: undefined }],
      [STOP_ALL, { stopEverything: undefined }],
    ] as const) {
      const deps = makeDeps(absent);
      await deliverRoutedTurn('x', action, deps);
      expect(deps.onCancelled, action.type).toHaveBeenCalledWith('x', 'no_host', { workspaceId: '', phrase: action.phrase });
      expect(deps.onDelivered, action.type).not.toHaveBeenCalled();
    }
  });

  it('a refused input (409 no target, dead session) cancels as undeliverable', async () => {
    for (const action of [TERMINAL, RUN, STOP]) {
      const deps = makeDeps({ terminalInput: vi.fn(async () => false) });
      await deliverRoutedTurn('git status', action, deps);
      expect(deps.onCancelled, action.type).toHaveBeenCalledWith(
        'git status', 'undeliverable', { workspaceId: '', phrase: action.phrase },
      );
    }
  });

  it('a terminalInput that THROWS cancels rather than unwinding into the voice path', async () => {
    const deps = makeDeps({ terminalInput: vi.fn(async () => { throw new Error('dead server'); }) });
    await deliverRoutedTurn('git status', TERMINAL, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('git status', 'undeliverable', { workspaceId: '', phrase: 'terminal' });
  });
});

describe('deliverRoutedTurn -- one terminal per device', () => {
  it.each([
    ['terminal', TERMINAL, 'git status', { sessionId: 'S7', text: 'git status' }],
    ['terminalRun', RUN, 'git status', { sessionId: 'S7', text: 'git status', key: 'enter' }],
    ['terminalRun bare', RUN, '', { sessionId: 'S7', key: 'enter' }],
    ['terminalStop', STOP, '', { sessionId: 'S7', key: 'ctrl-c' }],
  ])('%s passes the displayed sessionId', async (_n, action, text, expected) => {
    const deps = makeDeps({ getDisplayedTerminal: vi.fn(() => ({ id: 'S7' })) });
    await deliverRoutedTurn(text, action, deps);
    expect(deps.terminalInput).toHaveBeenCalledWith(expected);
  });

  it.each([
    ['null', null],
    ['{ id: null }', { id: null }],
  ])('omits sessionId when getDisplayedTerminal returns %s', async (_n, shown) => {
    for (const [action, text, expected] of [
      [TERMINAL, 'ls', { text: 'ls' }],
      [RUN, 'ls', { text: 'ls', key: 'enter' }],
      [STOP, '', { key: 'ctrl-c' }],
    ] as const) {
      const deps = makeDeps({ getDisplayedTerminal: vi.fn(() => shown) });
      await deliverRoutedTurn(text, action, deps);
      expect(deps.terminalInput).toHaveBeenCalledWith(expected);
    }
  });

  it('terminalRead reads the displayed terminal', async () => {
    const deps = makeDeps({ getDisplayedTerminal: vi.fn(() => ({ id: 'S7' })) });
    await deliverRoutedTurn('', READ, deps);
    expect(deps.readTerminal).toHaveBeenCalledWith('S7');
  });

  it.each([[null], [{ id: null }]])('terminalRead with %j reads with undefined', async (shown) => {
    const deps = makeDeps({ getDisplayedTerminal: vi.fn(() => shown) });
    await deliverRoutedTurn('', READ, deps);
    expect(deps.readTerminal).toHaveBeenCalledWith(undefined);
  });
});

describe('expectsReply', () => {
  const FALLBACK = { type: 'fallback', phrase: '' } as never;
  const ROUTE = { type: 'route', phrase: 'anita', workspaceId: 'w' } as never;

  it('a fallback expects a reply only when no terminal is displayed', () => {
    expect(expectsReply(FALLBACK, null)).toBe(true);
    expect(expectsReply(FALLBACK, undefined)).toBe(true);
    expect(expectsReply(FALLBACK, { id: 'S7' })).toBe(false);
    expect(expectsReply(FALLBACK, { id: null })).toBe(false);
  });

  it('unrouted and route turns expect one; terminal actions never do', () => {
    expect(expectsReply(null, { id: 'S7' })).toBe(true);
    expect(expectsReply(ROUTE, { id: 'S7' })).toBe(true);
    expect(expectsReply(RUN as never, null)).toBe(false);
  });
});

describe('earlyStopInput', () => {
  it('aims the early ctrl-c at the displayed terminal', () => {
    expect(earlyStopInput({ id: 'S7' })).toEqual({ sessionId: 'S7', key: 'ctrl-c' });
  });

  it.each([[null], [undefined], [{ id: null }]])('omits sessionId for %j', (shown) => {
    expect(earlyStopInput(shown)).toEqual({ key: 'ctrl-c' });
  });
});
