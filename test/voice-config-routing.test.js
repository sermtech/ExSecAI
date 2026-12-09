/**
 * The `routing` section of CONFIG/voice.json -- agent addressing mode + roster.
 *
 * routing.mode is NOT a fourth endpoint.mode value. `endpoint.mode` answers
 * "how does a turn end"; `routing.mode` answers "where does it go". They
 * compose freely, and this repo has explicit scar tissue about collapsing
 * independent dimensions (see useVoiceSession's mode/sink pair).
 *
 * ABSENCE MEANS SINGLE: a stored file with no routing section reads back as
 * today's behavior byte for byte.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  readVoiceConfig,
  writeVoiceConfig,
  ROUTING_MODES,
  ROUTING_CUE_STAGES,
  ACTION_TYPES,
  UNADDRESSED_MODES,
  SYSTEM_PASTE_MODES,
  VOICE_DEFAULTS,
} from '../scripts/core/voice-config.js';
// The refused wake vocabulary is DERIVED from the config (voice-wake-set.js);
// these tests run on the default one, which still says jarvis.
import { wakePhrasesOf } from '../scripts/core/voice-wake-set.js';
import { MAIN_CHAT_WORKSPACE_ID } from '../scripts/core/voice-routing.js';
// The ONE definition of why a cue line is refused. Asked directly so the shipped
// defaults are held to exactly the rule a line the owner types is held to.
import { cueLineError } from '../scripts/core/voice-cue-lint.js';

function tmpConfig() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-routing-'));
}

const WORK = { phrase: 'agent work', workspaceId: 'fw-work' };
const PERSONAL = { phrase: 'agent personal', workspaceId: 'fw-personal' };

// --- defaults / absence ----------------------------------------------------

test('an absent routing section reads back as single with an empty roster', () => {
  const dir = tmpConfig();
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.routing.mode, 'single');
  assert.deepEqual(cfg.routing.agents, []);
});

test('ROUTING_MODES is exactly single and multi, in that order', () => {
  assert.deepEqual([...ROUTING_MODES], ['single', 'multi']);
});

// --- mode ------------------------------------------------------------------

test('rejects an unknown routing mode', () => {
  const dir = tmpConfig();
  assert.throws(() => writeVoiceConfig(dir, { routing: { mode: 'dual' } }), /mode/);
});

test('multi mode with an empty roster is refused', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [] } }),
    /at least one agent/i,
  );
});

test('accepts multi mode with a roster', () => {
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK, PERSONAL] } });
  assert.equal(cfg.routing.mode, 'multi');
  assert.equal(cfg.routing.agents.length, 2);
});

// --- roster shape ----------------------------------------------------------

test('rejects an agent with an empty phrase', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ phrase: '  ', workspaceId: 'fw-a' }] } }),
    /phrase/,
  );
});

test('rejects an agent with no workspaceId', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ phrase: 'agent work' }] } }),
    /workspaceId/,
  );
});

test('stores phrases lowercased and trimmed -- the form the matcher matches', () => {
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [{ phrase: '  Agent Work  ', workspaceId: 'fw-work' }] },
  });
  assert.equal(cfg.routing.agents[0].phrase, 'agent work');
});

test('a roster entry may target the main-chat sentinel', () => {
  // The sentinel is the ONE legal non-workspace id: it routes a spoken turn to
  // the shared chat panel, which multi mode otherwise makes unreachable (every
  // unaddressed turn cancels by design -- 61 died that way in the owner's log).
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [{ phrase: 'agent chat', workspaceId: MAIN_CHAT_WORKSPACE_ID }] },
  });
  assert.equal(cfg.routing.agents[0].workspaceId, MAIN_CHAT_WORKSPACE_ID);
});

// --- cross-section guards --------------------------------------------------

test('rejects two agents sharing a phrase', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK, { phrase: 'agent work', workspaceId: 'fw-other' }] },
    }),
    /duplicate/i,
  );
});

test('rejects one phrase that prefixes another', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK, { phrase: 'agent', workspaceId: 'fw-other' }] },
    }),
    /prefix/i,
  );
});

test('rejects a call phrase containing an end phrase', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      endpoint: { phrases: ['send it'] },
      routing: { mode: 'multi', agents: [{ phrase: 'agent send it', workspaceId: 'fw-a' }] },
    }),
    /end phrase/i,
  );
});

test('the end-phrase collision is caught when the two arrive in SEPARATE writes', () => {
  // The cross-section pass must run on the MERGED config, not on the patch:
  // either side of the collision can be introduced by a later patch alone.
  const dir = tmpConfig();
  writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ phrase: 'agent wrap up', workspaceId: 'fw-a' }] } });
  assert.throws(
    () => writeVoiceConfig(dir, { endpoint: { phrases: ['wrap up'] } }),
    /end phrase/i,
  );
});

test('the end-phrase collision is caught against the DEFAULT end phrases on a fresh install', () => {
  // Coherence must validate the EFFECTIVE config, not the raw stored object. A
  // fresh root stores only { language, routing }, so `next.endpoint` is absent
  // -- but the matcher runs against VOICE_DEFAULTS.endpoint.phrases at run
  // time, and 'send it' is one of them. Reading absence as "no end phrases"
  // made this guard dead on every install that never wrote the section.
  assert.ok(VOICE_DEFAULTS.endpoint.phrases.includes('send it'));
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'agent send it', workspaceId: 'fw-a' }] },
    }),
    /end phrase/i,
  );
});

// --- cues ------------------------------------------------------------------

test('accepts cue lines with the {agent} placeholder', () => {
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: {
      mode: 'multi',
      agents: [WORK],
      cues: { sent: ['Sent to {agent}.', 'On its way to {agent}.'], cancelled: ['Dropped that.'], replyFinished: [] },
    },
  });
  assert.equal(cfg.routing.cues.sent.length, 2);
});

test('rejects an unknown placeholder in a cue line', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK], cues: { sent: ['Sent to {agnt}.'] } } }),
    /placeholder/i,
  );
});

test('rejects a cue line containing the wake phrase -- it would wake the app', () => {
  const dir = tmpConfig();
  assert.ok(wakePhrasesOf(readVoiceConfig(dir)).includes('jarvis'));
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK], cues: { sent: ['Hey Jarvis has it.'] } } }),
    /wake/i,
  );
});

test('rejects a cue line saying the wake phrase across punctuation', () => {
  // A writer punctuates; the detector does not. "Hey, Jarvis!" is the same
  // utterance as "hey jarvis" and must be refused the same way.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK], cues: { sent: ['Hey, Jarvis! Done.'] } } }),
    /wake/i,
  );
});

test('rejects a cue line saying the name alone -- "Jarvis" without "hey" still wakes', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK], cues: { sent: ['Jarvis is done.'] } } }),
    /wake/i,
  );
});

test('accepts a cue line opening with a bare "hey" -- an ordinary English word', () => {
  // Only the full wake phrase (and the distinctive name alone) is a self-wake
  // risk. Refusing every "hey" made a natural spoken opener a 400.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [WORK], cues: { sent: ['Hey, it is on its way.'] } },
  });
  assert.equal(cfg.routing.cues.sent[0], 'Hey, it is on its way.');
});

test('rejects an empty string as a cue line', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK], cues: { sent: ['  '] } } }),
    /cue/i,
  );
});

// --- the sentFallback cue stage --------------------------------------------
// A fallback delivery must never SOUND like an addressed one. That is the whole
// answer to the hazard the 'current' default buys: a misheard phrase now sends
// the turn to whoever was displayed, and the only thing standing between that
// and a silent misroute is a cue the owner can tell apart within seconds.

test('ROUTING_CUE_STAGES pins the spoken stages, in order', () => {
  // ORDER, not just membership, exactly as ROUTING_MODES and ACTION_TYPES are
  // pinned: this list drives the render loop and the manifest keys, and a silent
  // reorder is how a rendered stage and the stage a player looks up drift apart.
  assert.deepEqual(
    [...ROUTING_CUE_STAGES],
    ['sent', 'typed', 'ran', 'stopped', 'terminalSwitched', 'terminalShown',
      'sentFallback', 'switched', 'captured', 'cancelled', 'replyFinished'],
  );
});

// --- what an UNWRITTEN cue stage means -------------------------------------
// Decided 2026-08-27, after the three stages this feature added shipped with []
// and every view, dictate and fallback turn therefore BEEPED -- indistinguishable
// from every other beep, on a root where 112 other cue WAVs rendered fine.
//
// "An empty stage plays the beep" is UNCHANGED as a runtime rule. What changed is
// what an ABSENT KEY means. Absent now means "the owner has not chosen" and gets
// a line; an explicitly stored [] means "the owner chose silence" and keeps it.
// Those two were indistinguishable while the default was also [], which is why
// both halves are pinned here and neither is safe to delete alone.

test('the three action stages SPEAK by default -- an unwritten stage is not a silent one', () => {
  const dir = tmpConfig();
  const cues = readVoiceConfig(dir).routing.cues;
  assert.deepEqual(cues.sentFallback, ['No address. Sent to {agent}.']);
  assert.deepEqual(cues.switched, ['Switched.']);
  assert.deepEqual(cues.captured, ['Captured. On your clipboard.']);
});

test('a stage the owner deliberately EMPTIED stays empty -- the default does not come back', () => {
  // The other half, and the reason seeding defaults takes no capability away.
  // The cue editor sends ONE stage's list whole, so removing the last line PUTs
  // [] for that stage, and a stored [] beats the default on every later read.
  const dir = tmpConfig();
  writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [WORK], cues: { switched: [] } },
  });
  const cues = readVoiceConfig(dir).routing.cues;
  assert.deepEqual(cues.switched, []);
  // ...and the stage beside it is untouched by that save.
  assert.deepEqual(cues.captured, ['Captured. On your clipboard.']);
});

test('every default cue line survives the lint a TYPED line has to pass', () => {
  // A default the owner cannot re-type after deleting it is a trap: the editor
  // would refuse the very line the config shipped with. `cueLineError` is the one
  // definition of that refusal (server PUT and the cue editor both ask it), so
  // ask it directly rather than restating the rules.
  for (const [stage, lines] of Object.entries(VOICE_DEFAULTS.routing.cues)) {
    for (const line of lines) {
      assert.equal(
        cueLineError(line, wakePhrasesOf(readVoiceConfig(tmpConfig()))), null,
        `default ${stage} line "${line}" would be refused by the cue lint`,
      );
    }
  }
});

test('the switched and captured defaults name no agent, because {agent} is the ROW PHRASE', () => {
  // MEASURED through reconcileCues, not assumed: voice-cue-render.js#plan expands
  // {agent} to `a.phrase` for every roster row, and the manifest key is that same
  // phrase. A view row's phrase already BEGINS "switch to", so "Switched to
  // {agent}." renders as "Switched to switch to anita." -- and that garbled file
  // is exactly the one a view row's lookup selects. A row carries no agent NAME,
  // and deriving one means stripping a prefix, which is the superseded two-slot
  // grammar returning. So the honest default is agentless; the window that just
  // moved is what says where.
  //
  // `sentFallback` is the opposite case and DOES name the agent: its target is
  // the DISPLAYED workspace, resolved to that workspace's FIRST roster row, which
  // is the "agent X" route row. Naming it is the only defence against a silent
  // misroute, so a line without {agent} there would defeat the stage's purpose.
  assert.ok(!VOICE_DEFAULTS.routing.cues.switched.some((l) => l.includes('{agent}')));
  assert.ok(!VOICE_DEFAULTS.routing.cues.captured.some((l) => l.includes('{agent}')));
  assert.ok(VOICE_DEFAULTS.routing.cues.sentFallback.every((l) => l.includes('{agent}')));
});

test('accepts sentFallback cue lines with the {agent} placeholder', () => {
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: {
      mode: 'multi',
      agents: [WORK],
      cues: { sentFallback: ['No address -- sent to {agent}.'] },
    },
  });
  assert.equal(cfg.routing.cues.sentFallback[0], 'No address -- sent to {agent}.');
});

test('the sentFallback stage gets the SAME cue lint as every other stage', () => {
  // One lint, one definition site (voice-cue-lint.js). A new stage that skipped
  // it would be the one place an owner could type a line that wakes the app --
  // and this stage speaks on the path where the owner is least sure what just
  // happened, which is the worst place to lose the check.
  const dir = tmpConfig();
  assert.ok(wakePhrasesOf(readVoiceConfig(dir)).includes('jarvis'));
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK], cues: { sentFallback: ['Hey Jarvis took it.'] } },
    }),
    /wake/i,
  );
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK], cues: { sentFallback: ['No address -- sent to {agnt}.'] } },
    }),
    /placeholder/i,
  );
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK], cues: { sentFallback: ['  '] } },
    }),
    /cue/i,
  );
});

test('"fallback" is not a row action -- its only owner-facing surface is the cue', () => {
  // Core mints `{type: 'fallback'}` so the delivery layer can tell an unmatched
  // multi-mode turn from a single-mode one; nobody can SPEAK a phrase into it,
  // so it is deliberately outside the vocabulary a row draws from. What the
  // owner does get to configure is how it sounds.
  const dir = tmpConfig();
  assert.ok(!ACTION_TYPES.includes('fallback'));
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'agent work', action: 'fallback', workspaceId: 'fw-work' }] },
    }),
    /action/,
  );
  assert.ok(ROUTING_CUE_STAGES.includes('sentFallback'));
});

// --- the switched and captured cue stages ----------------------------------
// The two non-sending actions each get a stage of their own. A `view` row moves
// the chat window and sends nothing, and a `dictate` row puts the payload in the
// composer and the clipboard -- so for both of them SUCCESS LOOKS EXACTLY LIKE A
// DEAD TURN, and the spoken line is the only thing that tells the two apart.

test('every stage the render loop walks has a list, written or not', () => {
  // A list, never undefined: reconcileCues walks ROUTING_CUE_STAGES and an
  // undefined entry there is the shape that reads as "this stage does not exist"
  // rather than "this stage has no lines". What each list CONTAINS by default is
  // pinned above.
  const cues = readVoiceConfig(tmpConfig()).routing.cues;
  for (const stage of ROUTING_CUE_STAGES) {
    assert.ok(Array.isArray(cues[stage]), `${stage} must read back as an array`);
  }
});

test('accepts and round-trips switched and captured cue lines', () => {
  // `switched` names the view it moved to, so it takes {agent}. `captured`
  // names nobody -- a dictate row has no destination at all -- so its default
  // line is agentless, and the renderer speaks it once rather than per row.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: {
      mode: 'multi',
      agents: [WORK],
      cues: {
        switched: ['Switched to {agent}.'],
        captured: ['Captured. On your clipboard.'],
      },
    },
  });
  assert.deepEqual(cfg.routing.cues.switched, ['Switched to {agent}.']);
  assert.deepEqual(cfg.routing.cues.captured, ['Captured. On your clipboard.']);
});

test('the switched stage gets the SAME cue lint as every other stage', () => {
  // One lint, one definition site (voice-cue-lint.js). A stage that skipped it
  // would be the one place an owner could type a line that wakes the app, and a
  // new stage is exactly where that omission goes unnoticed.
  const dir = tmpConfig();
  assert.ok(wakePhrasesOf(readVoiceConfig(dir)).includes('jarvis'));
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK], cues: { switched: ['Hey Jarvis is looking at it.'] } },
    }),
    /wake/i,
  );
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK], cues: { switched: ['Switched to {agnt}.'] } },
    }),
    /placeholder/i,
  );
});

test('the captured stage gets the SAME cue lint as every other stage', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK], cues: { captured: ['Captured for {clipboard}.'] } },
    }),
    /placeholder/i,
  );
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [WORK], cues: { captured: ['Hey Jarvis has it written down.'] } },
    }),
    /wake/i,
  );
});

test('a captured line carrying {agent} is accepted -- the lint knows placeholders, not meaning', () => {
  // The lint is a per-line rule and has no view of which stage speaks when, so
  // it cannot refuse a placeholder that merely says nothing useful here. Pinned
  // so nobody adds a per-stage refusal believing this test asked for one.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [WORK], cues: { captured: ['Captured for {agent}.'] } },
  });
  assert.equal(cfg.routing.cues.captured[0], 'Captured for {agent}.');
});

// --- forward compatibility -------------------------------------------------

test('a stored routing section survives a patch to another section', () => {
  const dir = tmpConfig();
  writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK] } });
  const cfg = writeVoiceConfig(dir, { output: { volume: 55 } });
  assert.equal(cfg.routing.mode, 'multi');
  assert.equal(cfg.routing.agents[0].workspaceId, 'fw-work');
  assert.equal(cfg.output.volume, 55);
});

// --- action types and the unaddressed policy -------------------------------

const VIEW_ANITA = { phrase: 'switch to anita', action: 'view', workspaceId: 'fw-anita' };
const DICTATE = { phrase: 'dictate', action: 'dictate' };

test('ACTION_TYPES pins the widened vocabulary, in that order', () => {
  // ORDER, not just membership: the client mirrors this list and a drift test
  // compares the two element by element, exactly as it already does for
  // ROUTING_MODES. A silent reorder is how the mirror and the source start
  // disagreeing about which action a stored row means.
  assert.deepEqual([...ACTION_TYPES], [
    'route', 'view', 'dictate',
    'terminal', 'terminalRun', 'terminalStop', 'terminalRead', 'terminalSelect',
    'terminalShow', 'stopAll', 'bind',
  ]);
});

test('UNADDRESSED_MODES is exactly current and cancel, in that order', () => {
  assert.deepEqual([...UNADDRESSED_MODES], ['current', 'cancel']);
});

test('an absent routing section reads back unaddressed "current"', () => {
  // Absence has ONE stated meaning and this is it: an unaddressed multi-mode
  // turn goes to the displayed chat. The default flips here in the same change
  // that wires the fallback delivery, so it never names a destination no code
  // reads. It DELIBERATELY changes behavior on every stored multi-mode root,
  // the live one included; 'cancel' is the one-field way back.
  const dir = tmpConfig();
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.routing.unaddressed, 'current');
  assert.equal(VOICE_DEFAULTS.routing.unaddressed, 'current');
});

test('rejects an unknown unaddressed policy', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { unaddressed: 'guess' } }),
    /unaddressed/,
  );
});

// --- the system clipboard / paste escalation -------------------------------
// `routing.systemPaste` says how far dictated text is allowed to travel off the
// page: nowhere ('off'), onto the WINDOWS clipboard ('clipboard'), or onto the
// clipboard AND into whatever window has focus via a synthetic Ctrl+V ('paste').
// The three values are an ESCALATION, and the list is ordered as one.

test('SYSTEM_PASTE_MODES is exactly off, clipboard and paste, in that order', () => {
  // ORDER, not just membership, for the same reason ACTION_TYPES and
  // UNADDRESSED_MODES are pinned in order: the list is an escalation of
  // capability, the first entry is the shipped default, and a picker rendered
  // from it reads top-down as least-to-most invasive. The client reaches this
  // list by RE-EXPORT rather than by mirroring it (lib/voiceRouting.ts), so a
  // reorder cannot silently change what a stored value means -- but a reorder
  // would still move the safe end of the list, which is what this pins.
  assert.deepEqual([...SYSTEM_PASTE_MODES], ['off', 'clipboard', 'paste']);
});

test('an absent routing section reads back systemPaste "off"', () => {
  // ABSENCE MEANS OFF, decided explicitly, and it is the one default in this
  // section chosen for safety rather than for continuity: 'paste' makes the
  // server press Ctrl+V into whatever window happens to have focus -- a
  // terminal, a chat box, a code editor -- and synthetic keystrokes into
  // arbitrary windows are not a capability that may arrive because someone
  // upgraded. Every stored root predates the field, so absence is precisely
  // the case that must stay inert.
  const dir = tmpConfig();
  const cfg = readVoiceConfig(dir);
  assert.equal(cfg.routing.systemPaste, 'off');
  assert.equal(VOICE_DEFAULTS.routing.systemPaste, 'off');
});

test('every systemPaste value survives a write/read round trip', () => {
  // Each of the three, not just the interesting one: a value the validator
  // accepts and the writer drops would look saved in the panel and do nothing,
  // which is this codebase's most-repeated defect (a built capability behind a
  // control that does not reach it).
  for (const mode of SYSTEM_PASTE_MODES) {
    const dir = tmpConfig();
    const cfg = writeVoiceConfig(dir, { routing: { systemPaste: mode } });
    assert.equal(cfg.routing.systemPaste, mode, `${mode} must round-trip`);
  }
});

test('rejects an unknown systemPaste mode', () => {
  // Fail fast, never coerce. A typo'd value silently read as 'off' would be a
  // dictation feature that quietly does nothing; silently read as anything
  // else would be a keystroke injector nobody asked for. Both are worse than
  // a 400 at save time.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { systemPaste: 'type' } }),
    /systemPaste/,
  );
});

test('systemPaste survives a patch that touches another routing field', () => {
  // The section spread merges stored under the patch, so saving the roster
  // must not reset the escalation the owner chose -- and, in the other
  // direction, must not silently RAISE it either.
  const dir = tmpConfig();
  writeVoiceConfig(dir, { routing: { systemPaste: 'clipboard' } });
  const cfg = writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK] } });
  assert.equal(cfg.routing.systemPaste, 'clipboard');
});

// --- entry action shape ----------------------------------------------------

test('an entry with no action does not grow one on a write/read round trip', () => {
  // Absence means 'route', and it must STAY absence on disk. The 13 live
  // entries carry no action field, and a validator that normalized them on save
  // would rewrite all 13 the first time any unrelated voice setting is stored
  // -- a config migration nobody asked for, hidden inside an ordinary PUT. The
  // table mixes a bare row with an action row because that is the live shape
  // the moment the first dictate row is added.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [WORK, DICTATE] } });
  assert.deepEqual(cfg.routing.agents[0], { phrase: 'agent work', workspaceId: 'fw-work' });
  assert.ok(!('action' in cfg.routing.agents[0]));
});

test('an entry keeps its action through a write/read round trip', () => {
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [WORK, VIEW_ANITA, DICTATE] },
  });
  assert.equal(cfg.routing.agents[1].action, 'view');
  assert.equal(cfg.routing.agents[2].action, 'dictate');
});

test('rejects an entry action outside ACTION_TYPES', () => {
  // An action the delivery switch has no branch for would be a row that looks
  // configured in the editor and does nothing at all when spoken.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'agent work', action: 'delete', workspaceId: 'fw-work' }] },
    }),
    /action/,
  );
});

test('rejects an explicit route entry with no workspaceId', () => {
  // Spelling the default out loud must not buy a weaker check than leaving it
  // absent does -- a route row is the one that SENDS, so it needs a target.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'agent work', action: 'route' }] },
    }),
    /workspaceId/,
  );
});

test('rejects a view entry with an empty workspaceId', () => {
  // A view row's entire job is naming where to look; without a target it is a
  // phrase that switches to nothing and reads as a dead turn.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'switch to anita', action: 'view', workspaceId: '  ' }] },
    }),
    /workspaceId/,
  );
});

test('rejects a dictate entry that carries a workspaceId', () => {
  // Refused, not ignored. A dictate row sends nothing anywhere, so a
  // workspaceId on one means its author expected a delivery that will never
  // happen; dropping the field silently hides that until a spoken turn goes
  // missing and nobody can say where it went.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'dictate', action: 'dictate', workspaceId: 'fw-work' }] },
    }),
    /dictate/i,
  );
});

test('multi mode with a roster of only a dictate row is legal', () => {
  // The "at least one agent" rule counts ROWS, not deliverable agents: a table
  // that only captures dictation is a working configuration, and refusing it
  // would quietly turn a non-empty-roster check into a has-a-send-target check
  // that nobody wrote down.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [DICTATE] } });
  assert.equal(cfg.routing.agents.length, 1);
  assert.equal(cfg.routing.agents[0].action, 'dictate');
});

// --- whole-table collisions across action types ----------------------------

test('rejects a duplicate phrase when one row is a view and the other a route', () => {
  // The collision rules are properties of the TABLE, not of agent rows. One
  // spoken phrase that could mean either "look at Anita" or "send this to
  // Anita" is unresolvable by the speaker, and the failure is a silent send.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'anita', action: 'view', workspaceId: 'fw-anita' }, { phrase: 'anita', workspaceId: 'fw-other' }] },
    }),
    /duplicate/i,
  );
});

test('rejects a view phrase that is a head-prefix of another view phrase', () => {
  // Naming the pair is the point: the user has to know WHICH two rows to edit,
  // and this is the refusal that forbids reserving a bare "switch to" stem once
  // any "switch to <name>" row exists.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: {
        mode: 'multi',
        agents: [
          { phrase: 'switch to', action: 'view', workspaceId: 'fw-a' },
          { phrase: 'switch to anita', action: 'view', workspaceId: 'fw-a' },
        ],
      },
    }),
    (err) => /prefix/i.test(err.message)
      && err.message.includes('"switch to"')
      && err.message.includes('"switch to anita"'),
  );
});

test('accepts "agent anita" beside "switch to anita" -- neither heads the other', () => {
  // The guard must not be over-broad. Both phrases contain "anita", but the
  // matcher is head-anchored, so containment in the MIDDLE of a phrase can
  // never steal a match; refusing this pair would make one view row per agent
  // -- the whole design -- impossible to express.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [{ phrase: 'agent anita', workspaceId: 'fw-anita' }, VIEW_ANITA] },
  });
  assert.equal(cfg.routing.agents.length, 2);
});

test('accepts "dictate" beside "command dictate" -- an alias, not a prefix', () => {
  // "command" is an ordinary word inside a phrase, not a prefix mechanism.
  // Head-anchored matching means "command dictate" does not start with
  // "dictate", so the longer alias is reachable and the pair is unambiguous.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [DICTATE, { phrase: 'command dictate', action: 'dictate' }] },
  });
  assert.equal(cfg.routing.agents.length, 2);
});

test('rejects a phrase containing an end phrase whatever its action type', () => {
  // Same reason as for a route row: the turn would end while the user is still
  // saying the phrase. The rule belongs to the phrase, so the action type it
  // carries cannot exempt it.
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'dictate send it', action: 'dictate' }] },
    }),
    /end phrase/i,
  );
});

test('rejects a phrase containing a wake phrase -- the app would wake itself', () => {
  // Saying the row's phrase re-triggers the acoustic wake path mid-turn, so the
  // phrase can never be spoken as intended. Same rule and same word list as the
  // cue lint already enforces on spoken lines.
  const dir = tmpConfig();
  assert.ok(wakePhrasesOf(readVoiceConfig(dir)).includes('jarvis'));
  assert.throws(
    () => writeVoiceConfig(dir, {
      routing: { mode: 'multi', agents: [{ phrase: 'jarvis notes', action: 'dictate' }] },
    }),
    /wake/i,
  );
});

test('accepts a phrase merely containing "hey" -- an ordinary English word', () => {
  // Only the full wake phrase (and the distinctive name alone) is a self-wake
  // risk. Refusing every "hey" is a documented past bug on the cue lint, and
  // repeating it here would turn a natural phrase into a 400.
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, {
    routing: { mode: 'multi', agents: [{ phrase: 'hey notes', action: 'dictate' }] },
  });
  assert.equal(cfg.routing.agents[0].phrase, 'hey notes');
});

// --- Aliases (2026-10-15) ----------------------------------------------------

test('aliases are stored lowercased and trimmed, like phrases', () => {
  const dir = tmpConfig();
  const cfg = writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ ...WORK, aliases: ['  Agent Werk '] }] } });
  assert.deepEqual(cfg.routing.agents[0].aliases, ['agent werk']);
});

test('aliases must be an array of non-empty strings', () => {
  const dir = tmpConfig();
  for (const aliases of ['agent werk', [''], [42]]) {
    assert.throws(
      () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ ...WORK, aliases }] } }),
      /alias/,
      JSON.stringify(aliases),
    );
  }
});

test('an alias that duplicates or prefixes another phrase is refused', () => {
  const dir = tmpConfig();
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ ...WORK, aliases: ['agent personal'] }, PERSONAL] } }),
    /duplicate call phrase "agent personal"/,
  );
  assert.throws(
    () => writeVoiceConfig(dir, { routing: { mode: 'multi', agents: [{ ...WORK, aliases: ['agent'] }, PERSONAL] } }),
    /prefix/,
  );
});
