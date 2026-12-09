/**
 * The unaddressed FALLBACK turn when a terminal is on screen
 * (docs/plans/2026-11-19-voice-terminal-routing.md, contract C1 and change
 * log 4), and the terminal PICK shape of terminalSelect / terminalShow (C2).
 *
 * The value is partly what does NOT happen: a turn spoken at a terminal must
 * never reach the chat, and a focused terminal tab with no terminal behind it
 * must cancel rather than fall through to the chat.
 */
import { describe, it, expect, vi } from 'vitest';
import { deliverRoutedTurn } from './wakeTurnDelivery';

const FALLBACK = { type: 'fallback', phrase: '' } as never;
const SELECT = { type: 'terminalSelect', phrase: 'switch terminal' } as never;
const SHOW = { type: 'terminalShow', phrase: 'show terminal' } as never;

function makeDeps(overrides = {}) {
  return {
    sendToChat: vi.fn(),
    deliverToAgent: vi.fn(async () => true),
    getFallbackTarget: vi.fn(() => ({ workspaceId: 'ws1', phrase: 'anita' })),
    getDisplayedTerminal: vi.fn(() => ({ id: 'S7' })),
    terminalInput: vi.fn(async () => true),
    selectTerminal: vi.fn(async () => ({ ok: true as const, id: 'S2', projectId: 'p1' })),
    showTerminal: vi.fn(),
    speakText: vi.fn(),
    echoRunCommand: vi.fn(),
    onCancelled: vi.fn(),
    onDelivered: vi.fn(),
    ...overrides,
  };
}

describe('deliverRoutedTurn -- fallback into the displayed terminal', () => {
  it('types the text ONLY on THAT session (no key, no echo), reports typed, touches no chat', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('git status', FALLBACK, deps);
    expect(deps.terminalInput).toHaveBeenCalledWith({ sessionId: 'S7', text: 'git status' });
    expect(deps.echoRunCommand).not.toHaveBeenCalled();
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'typed');
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.onCancelled).not.toHaveBeenCalled();
  });

  it('"stop that" as a fallback is only typed, never a key', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('stop that', FALLBACK, deps);
    expect(deps.terminalInput).toHaveBeenCalledTimes(1);
    expect(deps.terminalInput).toHaveBeenCalledWith({ sessionId: 'S7', text: 'stop that' });
  });

  it('a different displayed terminal id is passed through, not cached', async () => {
    const deps = makeDeps({ getDisplayedTerminal: vi.fn(() => ({ id: 'S99' })) });
    await deliverRoutedTurn('ls', FALLBACK, deps);
    expect(deps.terminalInput).toHaveBeenCalledWith({ sessionId: 'S99', text: 'ls' });
  });

  it('a refused input cancels undeliverable and sends nothing to the chat', async () => {
    const deps = makeDeps({ terminalInput: vi.fn(async () => false) });
    await deliverRoutedTurn('ls', FALLBACK, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('ls', 'undeliverable', { workspaceId: '', phrase: '' });
    expect(deps.onDelivered).not.toHaveBeenCalled();
    expect(deps.echoRunCommand).not.toHaveBeenCalled();
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
  });

  it('a terminalInput that throws cancels undeliverable', async () => {
    const deps = makeDeps({ terminalInput: vi.fn(async () => { throw new Error('dead'); }) });
    await deliverRoutedTurn('ls', FALLBACK, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('ls', 'undeliverable', { workspaceId: '', phrase: '' });
    expect(deps.sendToChat).not.toHaveBeenCalled();
  });

  it('a missing terminalInput seam cancels no_host', async () => {
    const deps = makeDeps({ terminalInput: undefined });
    await deliverRoutedTurn('ls', FALLBACK, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('ls', 'no_host', { workspaceId: '', phrase: '' });
    expect(deps.sendToChat).not.toHaveBeenCalled();
  });

  it('a focused terminal tab with NO terminal ({ id: null }) cancels undeliverable, nothing sent anywhere', async () => {
    const deps = makeDeps({ getDisplayedTerminal: vi.fn(() => ({ id: null })) });
    await deliverRoutedTurn('ls', FALLBACK, deps);
    expect(deps.onCancelled).toHaveBeenCalledWith('ls', 'undeliverable', { workspaceId: '', phrase: '' });
    expect(deps.terminalInput).not.toHaveBeenCalled();
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    expect(deps.onDelivered).not.toHaveBeenCalled();
  });

  it('no displayed terminal (null) is the chat fallback, unchanged', async () => {
    const deps = makeDeps({ getDisplayedTerminal: vi.fn(() => null) });
    await deliverRoutedTurn('what is on today', FALLBACK, deps);
    expect(deps.terminalInput).not.toHaveBeenCalled();
    expect(deps.getFallbackTarget).toHaveBeenCalled();
  });

  it('an absent getDisplayedTerminal seam is the chat fallback too', async () => {
    const deps = makeDeps({ getDisplayedTerminal: undefined });
    await deliverRoutedTurn('what is on today', FALLBACK, deps);
    expect(deps.terminalInput).not.toHaveBeenCalled();
    expect(deps.getFallbackTarget).toHaveBeenCalled();
  });
});

describe('deliverRoutedTurn -- terminal picks', () => {
  it('terminalSelect ok: shows the picked terminal and reports terminalSwitched', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('two', SELECT, deps);
    expect(deps.selectTerminal).toHaveBeenCalledWith('two');
    expect(deps.showTerminal).toHaveBeenCalledWith({ ok: true, id: 'S2', projectId: 'p1' });
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'terminalSwitched');
  });

  it('terminalSelect refused with a line: speaks it and cancels unknown_terminal carrying it', async () => {
    const line = 'There is no terminal 5. This project has terminals 1 to 2.';
    const deps = makeDeps({ selectTerminal: vi.fn(async () => ({ ok: false as const, line })) });
    await deliverRoutedTurn('five', SELECT, deps);
    expect(deps.speakText).toHaveBeenCalledWith(line);
    expect(deps.onCancelled).toHaveBeenCalledWith('five', 'unknown_terminal', { workspaceId: '', phrase: 'switch terminal' }, line);
    expect(deps.showTerminal).not.toHaveBeenCalled();
    expect(deps.onDelivered).not.toHaveBeenCalled();
  });

  it('terminalSelect refused without a line: undeliverable, nothing spoken', async () => {
    const deps = makeDeps({ selectTerminal: vi.fn(async () => ({ ok: false as const })) });
    await deliverRoutedTurn('nonesuch', SELECT, deps);
    expect(deps.speakText).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledWith('nonesuch', 'undeliverable', { workspaceId: '', phrase: 'switch terminal' });
    expect(deps.showTerminal).not.toHaveBeenCalled();
  });

  it('terminalShow with a payload: an ok pick goes to showTerminal(pick)', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('two', SHOW, deps);
    expect(deps.showTerminal).toHaveBeenCalledWith({ ok: true, id: 'S2', projectId: 'p1' });
    expect(deps.onDelivered).toHaveBeenCalledWith(null, 'terminalShown');
  });

  it('terminalShow with a payload refused with a line: speaks it, cancels unknown_terminal, does not show', async () => {
    const line = 'This project has no terminals.';
    const deps = makeDeps({ selectTerminal: vi.fn(async () => ({ ok: false as const, line })) });
    await deliverRoutedTurn('one', SHOW, deps);
    expect(deps.speakText).toHaveBeenCalledWith(line);
    expect(deps.onCancelled).toHaveBeenCalledWith('one', 'unknown_terminal', { workspaceId: '', phrase: 'show terminal' }, line);
    expect(deps.showTerminal).not.toHaveBeenCalled();
  });

  it('bare terminalShow calls showTerminal() with NO argument', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('', SHOW, deps);
    expect(deps.showTerminal).toHaveBeenCalledTimes(1);
    expect(deps.showTerminal.mock.calls[0]).toEqual([]);
    expect(deps.selectTerminal).not.toHaveBeenCalled();
  });
});
