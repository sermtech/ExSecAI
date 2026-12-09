/**
 * The `bind` branch of the delivery fork (docs/plans/2026-10-25-rebindable-wake-words.md,
 * done-when 8): "bind <word> to <target>" re-points a wake word through the SAME
 * config save Settings uses, and says so out loud -- without ever saying a wake
 * phrase, which would wake the app on its own voice. A refused change (an
 * unknown word or target, or the server's 400 for the last general word) is
 * spoken, shown, and its words go to the composer, like empty_payload.
 */
import { describe, it, expect, vi } from 'vitest';
import { deliverRoutedTurn, type RoutedTurnDeps } from './wakeTurnDelivery';
import { BUILTIN_WAKE_HEADS } from '../lib/voiceWakeSet';

const BIND = { type: 'bind', phrase: 'bind' } as const;
const CATALOG = [
  ...BUILTIN_WAKE_HEADS,
  { id: 'hey_phoenix', phrase: 'hey phoenix', names: [], url: '/api/voice/wake-heads/hey_phoenix.onnx' },
];
const AGENTS = [
  { phrase: 'agent church', workspaceId: 'ws-church' },
  { phrase: 'agent work', workspaceId: 'ws-work' },
  { phrase: 'bind', action: 'bind' as const },
];

function makeDeps(overrides: Partial<RoutedTurnDeps> = {}) {
  return {
    sendToChat: vi.fn(() => true),
    deliverToAgent: vi.fn(async () => true),
    speakText: vi.fn(),
    rebindWakeWord: vi.fn(async () => {}),
    wakeBind: { catalog: CATALOG, words: { hey_jarvis: 'general' as const }, agents: AGENTS },
    onCancelled: vi.fn(),
    onDelivered: vi.fn(),
    ...overrides,
  };
}

/** Every spoken line, so a test can assert no wake phrase was ever said. */
const spoken = (deps: ReturnType<typeof makeDeps>) =>
  vi.mocked(deps.speakText as (text: string) => void).mock.calls.map((c) => String(c[0]));
const sayNoWakePhrase = (deps: ReturnType<typeof makeDeps>) => {
  for (const line of spoken(deps)) expect(line.toLowerCase()).not.toMatch(/phoenix|jarvis/);
};

describe('deliverRoutedTurn -- bind', () => {
  it('binds a word to a route row through the injected save, and confirms naming the target', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('phoenix to agent church', BIND, deps);
    expect(deps.rebindWakeWord).toHaveBeenCalledWith('hey_phoenix', { workspaceId: 'ws-church' });
    expect(spoken(deps)).toEqual(['Done. That wake word now goes to agent church.']);
    expect(deps.onCancelled).not.toHaveBeenCalled();
    expect(deps.sendToChat).not.toHaveBeenCalled();
    expect(deps.deliverToAgent).not.toHaveBeenCalled();
    // No cue kind: the spoken confirmation IS the feedback.
    expect(deps.onDelivered).not.toHaveBeenCalled();
    sayNoWakePhrase(deps);
  });

  it('"to general" makes the word general', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('hey phoenix to general', BIND, deps);
    expect(deps.rebindWakeWord).toHaveBeenCalledWith('hey_phoenix', 'general');
    expect(spoken(deps)).toEqual(['Done. That wake word is general now.']);
    sayNoWakePhrase(deps);
  });

  it('a bare "bind <word>" turns it off (role null)', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('phoenix', BIND, deps);
    expect(deps.rebindWakeWord).toHaveBeenCalledWith('hey_phoenix', null);
    expect(spoken(deps)).toEqual(['Done. That wake word is off.']);
    sayNoWakePhrase(deps);
  });

  it('"to main chat" binds the main chat', async () => {
    const deps = makeDeps();
    await deliverRoutedTurn('jarvis to main chat', BIND, deps);
    expect(deps.rebindWakeWord).toHaveBeenCalledWith('hey_jarvis', { workspaceId: 'main-chat' });
    expect(spoken(deps)).toEqual(['Done. That wake word now opens the main chat.']);
    sayNoWakePhrase(deps);
  });

  it('a refused save (the last general word) is spoken, shown with the server reason, and the text kept', async () => {
    const deps = makeDeps({
      rebindWakeWord: vi.fn(async () => {
        throw new Error('wake.words: at least one wake word must be "general"');
      }),
    });
    await deliverRoutedTurn('jarvis to agent work', BIND, deps);
    expect(deps.rebindWakeWord).toHaveBeenCalledWith('hey_jarvis', { workspaceId: 'ws-work' });
    expect(spoken(deps)).toEqual(['That change was refused.']);
    expect(deps.onCancelled).toHaveBeenCalledWith(
      'jarvis to agent work', 'bind_refused', { workspaceId: '', phrase: 'bind' },
      'The wake word was not changed: wake.words: at least one wake word must be "general"',
    );
    sayNoWakePhrase(deps);
  });

  it.each([
    ['nemo to agent work', 'unknown_wake_word', 'I do not know that wake word.'],
    ['phoenix to agent nobody', 'unknown_target', 'There is no agent by that name.'],
  ])('a parse error (%s) is spoken and shown, nothing saved, text kept', async (payload, _error, line) => {
    const deps = makeDeps();
    await deliverRoutedTurn(payload, BIND, deps);
    expect(deps.rebindWakeWord).not.toHaveBeenCalled();
    expect(spoken(deps)).toEqual([line]);
    expect(deps.onCancelled).toHaveBeenCalledWith(payload, 'bind_refused', { workspaceId: '', phrase: 'bind' }, line);
  });

  it('no catalog yet is a loud refusal, never a guessed one', async () => {
    const deps = makeDeps({ wakeBind: { catalog: null, words: { hey_jarvis: 'general' }, agents: AGENTS } });
    await deliverRoutedTurn('phoenix to agent work', BIND, deps);
    expect(deps.rebindWakeWord).not.toHaveBeenCalled();
    expect(deps.onCancelled).toHaveBeenCalledWith(
      'phoenix to agent work', 'bind_refused', { workspaceId: '', phrase: 'bind' },
      'The wake word list has not loaded yet.',
    );
  });

  it('a missing seam cancels as no_host, saving nothing', async () => {
    for (const missing of ['rebindWakeWord', 'speakText', 'wakeBind'] as const) {
      const deps = makeDeps({ [missing]: undefined });
      await deliverRoutedTurn('phoenix to agent work', BIND, deps);
      expect(deps.onCancelled).toHaveBeenCalledWith('phoenix to agent work', 'no_host', { workspaceId: '', phrase: 'bind' });
      if (missing !== 'rebindWakeWord') expect(deps.rebindWakeWord).not.toHaveBeenCalled();
    }
  });
});
