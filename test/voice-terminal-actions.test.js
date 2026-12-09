import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  ACTION_TYPES,
  TERMINAL_ACTION_TYPES,
  actionNamesWorkspace,
  resolveAddress,
  finalizeRoutedTranscript,
  hasDeliverableTurn,
} from '../scripts/core/voice-routing.js';
import { readVoiceConfig, writeVoiceConfig } from '../scripts/core/voice-config.js';

/**
 * Terminal voice actions, core half
 * (docs/plans/2026-08-28-voice-terminal-control-design.md, phase 3).
 *
 * Five new rows in the ONE flat table. The distinguishing property per type is
 * what an EMPTY PAYLOAD means, because that is where the types genuinely
 * differ:
 *   terminal       -- type the payload; empty = abandoned press, silence.
 *   terminalRun    -- type the payload and press Enter; empty = BARE ENTER,
 *                     the deliberate two-step ("terminal ...", eyeball, "run it").
 *   terminalStop   -- Ctrl+C; the payload is irrelevant either way.
 *   terminalRead   -- read the tail aloud; payload irrelevant.
 *   terminalSelect -- point voice at a named terminal; empty = a command with
 *                     no name, the dictate-shaped LOUD no-op.
 */

const ROUTING = {
  mode: 'multi',
  agents: [
    { phrase: 'agent work', workspaceId: 'fw-work' },
    { phrase: 'terminal', action: 'terminal' },
    { phrase: 'run it', action: 'terminalRun' },
    { phrase: 'stop it', action: 'terminalStop' },
    { phrase: 'read it', action: 'terminalRead' },
    { phrase: 'switch terminal', action: 'terminalSelect' },
    { phrase: 'show terminal', action: 'terminalShow' },
  ],
};

const OPTS = {
  routing: ROUTING,
  endpointMode: 'endword',
  endPhrases: ['send it', 'over'],
};

test('ACTION_TYPES pins the terminal types; membership and order pinned', () => {
  assert.deepStrictEqual([...ACTION_TYPES], [
    'route', 'view', 'dictate',
    'terminal', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalSelect',
    'terminalShow', 'stopAll', 'bind',
  ]);
  assert.deepStrictEqual([...TERMINAL_ACTION_TYPES], [
    'terminal', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalSelect',
    'terminalShow',
  ]);
});

test('stopAll: workspace-less, deliverable bare, payload irrelevant', () => {
  assert.strictEqual(actionNamesWorkspace('stopAll'), false);
  const routing = { mode: 'multi', agents: [{ phrase: 'stop', action: 'stopAll' }] };
  const opts = { routing, endpointMode: 'endword', endPhrases: ['send it'] };
  const bare = finalizeRoutedTranscript('stop send it', opts);
  assert.deepStrictEqual(bare.action, { type: 'stopAll', phrase: 'stop' });
  assert.strictEqual(bare.cancelled, null);
  assert.strictEqual(hasDeliverableTurn(bare), true);
  const noisy = finalizeRoutedTranscript('stop everything now send it', opts);
  assert.strictEqual(hasDeliverableTurn(noisy), true);
});

test('actionNamesWorkspace: route/view do, dictate and every terminal type does not', () => {
  assert.strictEqual(actionNamesWorkspace('route'), true);
  assert.strictEqual(actionNamesWorkspace('view'), true);
  assert.strictEqual(actionNamesWorkspace('dictate'), false);
  for (const t of TERMINAL_ACTION_TYPES) {
    assert.strictEqual(actionNamesWorkspace(t), false, t);
  }
});

test('resolveAddress: a terminal row resolves with NO workspaceId key at all', () => {
  const row = resolveAddress('terminal git status', ROUTING);
  assert.deepStrictEqual(row, { phrase: 'terminal', action: 'terminal' });
  assert.strictEqual('workspaceId' in row, false);
});

test('terminal: payload is typed text; empty payload is silence (abandoned press)', () => {
  const full = finalizeRoutedTranscript('terminal git status send it', OPTS);
  assert.strictEqual(full.text, 'git status');
  assert.deepStrictEqual(full.action, { type: 'terminal', phrase: 'terminal' });
  assert.strictEqual(full.cancelled, null);
  assert.strictEqual(hasDeliverableTurn(full), true);

  const empty = finalizeRoutedTranscript('terminal send it', OPTS);
  assert.strictEqual(empty.cancelled, null);
  assert.strictEqual(hasDeliverableTurn(empty), false);
});

test('terminalRun: empty payload is a BARE ENTER and still deliverable', () => {
  const bare = finalizeRoutedTranscript('run it send it', OPTS);
  assert.strictEqual(bare.text, '');
  assert.deepStrictEqual(bare.action, { type: 'terminalRun', phrase: 'run it' });
  assert.strictEqual(bare.cancelled, null);
  assert.strictEqual(hasDeliverableTurn(bare), true);

  const withText = finalizeRoutedTranscript('run it git status send it', OPTS);
  assert.strictEqual(withText.text, 'git status');
  assert.strictEqual(hasDeliverableTurn(withText), true);
});

test('terminalStop and terminalRead are deliverable with or without a payload', () => {
  for (const [phrase, type] of [['stop it', 'terminalStop'], ['read it', 'terminalRead']]) {
    const bare = finalizeRoutedTranscript(`${phrase} send it`, OPTS);
    assert.strictEqual(bare.action.type, type);
    assert.strictEqual(bare.cancelled, null);
    assert.strictEqual(hasDeliverableTurn(bare), true, `${type} bare`);

    const noisy = finalizeRoutedTranscript(`${phrase} right now send it`, OPTS);
    assert.strictEqual(noisy.action.type, type);
    assert.strictEqual(hasDeliverableTurn(noisy), true, `${type} noisy`);
  }
});

test('terminalShow: empty payload is the NORMAL case (just show); a payload is a name', () => {
  // The view-action shape: the whole effect of the bare phrase is the window
  // opening, so an empty payload must be deliverable, not an abandoned press.
  const bare = finalizeRoutedTranscript('show terminal send it', OPTS);
  assert.deepStrictEqual(bare.action, { type: 'terminalShow', phrase: 'show terminal' });
  assert.strictEqual(bare.text, '');
  assert.strictEqual(bare.cancelled, null);
  assert.strictEqual(hasDeliverableTurn(bare), true);

  const named = finalizeRoutedTranscript('show terminal build send it', OPTS);
  assert.strictEqual(named.text, 'build');
  assert.strictEqual(hasDeliverableTurn(named), true);
});

test('the terminalShown cue stage exists with a non-empty default line', () => {
  const cfg = readVoiceConfig(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-term-')));
  assert.ok(Array.isArray(cfg.routing.cues.terminalShown));
  assert.ok(cfg.routing.cues.terminalShown.length > 0);
});

test('terminalSelect: the payload IS the name; empty is the loud empty_payload no-op', () => {
  const named = finalizeRoutedTranscript('switch terminal build send it', OPTS);
  assert.strictEqual(named.text, 'build');
  assert.deepStrictEqual(named.action, { type: 'terminalSelect', phrase: 'switch terminal' });
  assert.strictEqual(named.cancelled, null);

  const empty = finalizeRoutedTranscript('switch terminal send it', OPTS);
  assert.strictEqual(empty.cancelled, 'empty_payload');
  assert.strictEqual(hasDeliverableTurn(empty), false);
});

// ---------- config half ----------

function tmpConfigDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-term-'));
}

test('a terminal-action row carrying a workspaceId is refused at save', () => {
  const dir = tmpConfigDir();
  for (const action of TERMINAL_ACTION_TYPES) {
    assert.throws(
      () => writeVoiceConfig(dir, {
        routing: { mode: 'multi', agents: [{ phrase: 'zap', action, workspaceId: 'fw-x' }] },
      }),
      /workspaceId/,
      action,
    );
  }
});

test('a terminal-action row without a workspaceId saves and reads back', () => {
  const dir = tmpConfigDir();
  writeVoiceConfig(dir, {
    routing: {
      mode: 'multi',
      agents: [
        { phrase: 'terminal', action: 'terminal' },
        { phrase: 'run it', action: 'terminalRun' },
      ],
    },
  });
  const cfg = readVoiceConfig(dir);
  assert.deepStrictEqual(cfg.routing.agents, [
    { phrase: 'terminal', action: 'terminal' },
    { phrase: 'run it', action: 'terminalRun' },
  ]);
});

test('the terminal section defaults are present on a bare read', () => {
  const cfg = readVoiceConfig(tmpConfigDir());
  assert.deepStrictEqual(cfg.terminal, {
    earlyStop: true,
    speakCommand: true,
    readLines: 15,
    readMaxChars: 1500,
  });
});

test('terminal section fields are validated: range and boolean refusals', () => {
  const dir = tmpConfigDir();
  assert.throws(() => writeVoiceConfig(dir, { terminal: { readLines: 0 } }), /readLines/);
  assert.throws(() => writeVoiceConfig(dir, { terminal: { readMaxChars: 50 } }), /readMaxChars/);
  assert.throws(() => writeVoiceConfig(dir, { terminal: { earlyStop: 'yes' } }), /earlyStop/);
  writeVoiceConfig(dir, { terminal: { readLines: 30, speakCommand: false } });
  const cfg = readVoiceConfig(dir);
  assert.strictEqual(cfg.terminal.readLines, 30);
  assert.strictEqual(cfg.terminal.speakCommand, false);
  assert.strictEqual(cfg.terminal.earlyStop, true);
});

test('the four terminal cue stages exist with non-empty default lines', () => {
  const cfg = readVoiceConfig(tmpConfigDir());
  for (const stage of ['typed', 'ran', 'stopped', 'terminalSwitched']) {
    assert.ok(Array.isArray(cfg.routing.cues[stage]), stage);
    assert.ok(cfg.routing.cues[stage].length > 0, `${stage} has a default line`);
  }
  // A stage the owner blanked stays blanked (the 2026-08-27 absent-vs-empty rule).
  const dir = tmpConfigDir();
  writeVoiceConfig(dir, { routing: { cues: { typed: [] } } });
  assert.deepStrictEqual(readVoiceConfig(dir).routing.cues.typed, []);
});

test('existing route/view refusals are untouched by the widened enum', () => {
  const dir = tmpConfigDir();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { agents: [{ phrase: 'x', action: 'view' }] } }),
    /workspaceId/,
  );
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { agents: [{ phrase: 'x', action: 'nonsense' }] } }),
    /action must be one of/,
  );
});
