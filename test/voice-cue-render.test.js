/**
 * Pre-rendered voice cues -- the reconcile that keeps the audio on disk in step
 * with the lines in voice.json.
 *
 * The whole reason this is a RENDER step and not a synth call at play time: a
 * cue must land in about the time a beep does. A synthesis round trip delivers
 * it exactly when the user has already started talking, which is worse than no
 * cue at all. So the hot path only ever reads a file, and everything expensive
 * happens on save and at boot.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  reconcileCues,
  cueFileName,
  CUE_ENGINE_VERSIONS,
  readCueManifest,
  logCueResult,
  renderAgentCues,
  createCueRenderer,
  cueSpeed,
  cueVoice,
  UnknownCueAgentError,
  cueTarget,
} from '../scripts/dashboard/server/lib/voice-cue-render.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cues-'));
}

/** A TTS service stand-in that records what it was asked to say. */
function fakeTts({ available = true } = {}) {
  const calls = [];
  return {
    calls,
    async synthesize(text, opts) {
      calls.push({ text, opts });
      if (!available) throw new Error('TTS not ready');
      return { audio: Buffer.from(`wav:${text}`), sampleRate: 24000, duration_ms: 100 };
    },
  };
}

/**
 * Eager reconcile, then every roster agent on demand -- the full set of files
 * the pre-2026-10-08 eager renderer produced. Used where a test is about the
 * EXPANSION of a templated line rather than about when it happens.
 */
async function renderAll(config, dir, tts) {
  await reconcileCues(config, { cuesDir: dir, ttsService: tts });
  for (const a of config.routing.agents) {
    await renderAgentCues(config, a.phrase, { cuesDir: dir, ttsService: tts });
  }
}

// These cases are about kokoro renders; the engine is stated, not implied by a default.
const CONFIG = {
  output: { enabled: true, backend: 'kokoro', voice: 'af_heart', speed: 1.0 },
  routing: {
    mode: 'multi',
    agents: [
      { phrase: 'agent work', workspaceId: 'fw-work' },
      { phrase: 'agent personal', workspaceId: 'fw-personal' },
    ],
    cues: {
      sent: ['Sent to {agent}.', 'On its way to {agent}.'],
      cancelled: ['No agent named.'],
      replyFinished: [],
    },
  },
};

// --- the cache key ---------------------------------------------------------

test('the file name includes the engine version, so a kokoro upgrade cannot replay stale audio', () => {
  const a = cueFileName('sent', 0, 'Sent to work.', 'af_heart', 1.0, 'v1');
  const b = cueFileName('sent', 0, 'Sent to work.', 'af_heart', 1.0, 'v2');
  assert.notEqual(a, b);
});

test('the file name changes with text, voice and speed', () => {
  const base = cueFileName('sent', 0, 'Sent.', 'af_heart', 1.0, CUE_ENGINE_VERSIONS.kokoro);
  assert.notEqual(base, cueFileName('sent', 0, 'Gone.', 'af_heart', 1.0, CUE_ENGINE_VERSIONS.kokoro));
  assert.notEqual(base, cueFileName('sent', 0, 'Sent.', 'af_sky', 1.0, CUE_ENGINE_VERSIONS.kokoro));
  assert.notEqual(base, cueFileName('sent', 0, 'Sent.', 'af_heart', 1.3, CUE_ENGINE_VERSIONS.kokoro));
});

// --- rendering -------------------------------------------------------------

test('renders one file per line PER AGENT, expanding {agent}, once each agent is asked for', async () => {
  const dir = tmpDir();
  const tts = fakeTts();
  await renderAll(CONFIG, dir, tts);

  // sent has 2 lines x 2 agents = 4; cancelled has 1 line with no placeholder = 1.
  assert.equal(tts.calls.length, 5);
  const spoken = tts.calls.map((c) => c.text).sort();
  assert.ok(spoken.includes('Sent to agent work.'));
  assert.ok(spoken.includes('Sent to agent personal.'));
  assert.ok(spoken.includes('No agent named.'));
  // A line with no placeholder is rendered ONCE, not once per agent -- otherwise
  // every roster change would rebuild audio that cannot differ.
  assert.equal(spoken.filter((t) => t === 'No agent named.').length, 1);
});

test('writes a manifest the client can pick from at random', async () => {
  const dir = tmpDir();
  await renderAll(CONFIG, dir, fakeTts());

  const manifest = readCueManifest(dir);
  assert.equal(manifest.engineVersion, CUE_ENGINE_VERSIONS.kokoro);
  // Keyed by stage, then by agent phrase, so playback for a named agent is a
  // lookup and never a scan.
  assert.equal(manifest.stages.sent['agent work'].length, 2);
  assert.equal(manifest.stages.cancelled['*'].length, 1);
  for (const file of manifest.stages.sent['agent work']) {
    assert.ok(fs.existsSync(path.join(dir, file)), `${file} must exist on disk`);
  }
});

test('is IDEMPOTENT -- a second reconcile synthesizes nothing', async () => {
  const dir = tmpDir();
  await reconcileCues(CONFIG, { cuesDir: dir, ttsService: fakeTts() });
  const second = fakeTts();
  await reconcileCues(CONFIG, { cuesDir: dir, ttsService: second });
  assert.equal(second.calls.length, 0);
});

test('DELETES orphans when a line is removed, and KEEPS rendered agent cues that still match', async () => {
  const dir = tmpDir();
  await renderAll(CONFIG, dir, fakeTts());
  const before = fs.readdirSync(dir).filter((f) => f.endsWith('.wav')).length;

  const trimmed = {
    ...CONFIG,
    routing: { ...CONFIG.routing, cues: { sent: ['Sent to {agent}.'], cancelled: [], replyFinished: [] } },
  };
  await reconcileCues(trimmed, { cuesDir: dir, ttsService: fakeTts() });

  const after = fs.readdirSync(dir).filter((f) => f.endsWith('.wav'));
  assert.ok(after.length < before, 'removed lines must not leave audio behind');
  assert.equal(after.length, 2, 'one line x two agents');
});

// --- the fallback stage ----------------------------------------------------
// An unaddressed turn is now DELIVERED, to whatever chat is displayed, instead
// of cancelling. The one thing that keeps that from being a silent misroute is a
// spoken line that names where the words went and does not sound like an
// addressed send -- so this stage renders on exactly the same terms as `sent`.

test('renders sentFallback lines and expands {agent} per roster row, exactly as sent does', async () => {
  const dir = tmpDir();
  const tts = fakeTts();
  const withFallback = {
    ...CONFIG,
    routing: {
      ...CONFIG.routing,
      cues: { sent: [], sentFallback: ['No address -- sent to {agent}.'], cancelled: [], replyFinished: [] },
    },
  };
  await renderAll(withFallback, dir, tts);

  const spoken = tts.calls.map((c) => c.text).sort();
  assert.equal(spoken.length, 2, 'one line x two agents');
  assert.ok(spoken.includes('No address -- sent to agent work.'));
  assert.ok(spoken.includes('No address -- sent to agent personal.'));
});

test('the manifest carries a sentFallback key the player can look up per agent', async () => {
  const dir = tmpDir();
  const withFallback = {
    ...CONFIG,
    routing: {
      ...CONFIG.routing,
      cues: {
        sent: ['Sent to {agent}.'],
        sentFallback: ['No address -- sent to {agent}.', 'Nobody named -- {agent} has it.'],
        cancelled: [],
        replyFinished: [],
      },
    },
  };
  await renderAll(withFallback, dir, fakeTts());

  const manifest = readCueManifest(dir);
  // Keyed like every other stage: stage, then agent phrase. A fallback play is a
  // lookup on the destination the delivery layer chose, never a scan.
  assert.equal(manifest.stages.sentFallback['agent work'].length, 2);
  assert.equal(manifest.stages.sentFallback['agent personal'].length, 2);
  for (const file of manifest.stages.sentFallback['agent work']) {
    assert.ok(fs.existsSync(path.join(dir, file)), `${file} must exist on disk`);
  }
  // ...and it is a DIFFERENT recording from the addressed one, which is the
  // whole point of the stage: the two must never sound alike.
  assert.ok(!manifest.stages.sentFallback['agent work'].includes(manifest.stages.sent['agent work'][0]));
});

// --- the view and dictate stages -------------------------------------------
// Both actions succeed by NOT sending anything, which sounds identical to a turn
// that died. The spoken line is the whole difference, so these two stages render
// on the same terms as sent -- except that a captured line names no destination.

test('renders switched lines and expands {agent} per roster row, exactly as sent does', async () => {
  const dir = tmpDir();
  const tts = fakeTts();
  const withSwitched = {
    ...CONFIG,
    routing: {
      ...CONFIG.routing,
      cues: { sent: [], switched: ['Switched to {agent}.'], cancelled: [], replyFinished: [] },
    },
  };
  await renderAll(withSwitched, dir, tts);

  const spoken = tts.calls.map((c) => c.text).sort();
  assert.equal(spoken.length, 2, 'one line x two agents');
  assert.ok(spoken.includes('Switched to agent work.'));
  assert.ok(spoken.includes('Switched to agent personal.'));

  const manifest = readCueManifest(dir);
  // Keyed like every other stage: stage, then agent phrase. A view play is a
  // lookup on the row that fired, never a scan.
  assert.equal(manifest.stages.switched['agent work'].length, 1);
  assert.equal(manifest.stages.switched['agent personal'].length, 1);
  for (const file of manifest.stages.switched['agent work']) {
    assert.ok(fs.existsSync(path.join(dir, file)), `${file} must exist on disk`);
  }
});

test('a captured line naming no agent is rendered ONCE, under the agentless key', async () => {
  // A dictate row has no destination, so its default line cannot differ between
  // rows. Rendering it per row would make every roster edit rebuild identical
  // audio, and would give the player N keys where the fired row is not one of
  // them -- a dictate row is not in the manifest under its own phrase.
  const dir = tmpDir();
  const tts = fakeTts();
  const withCaptured = {
    ...CONFIG,
    routing: {
      ...CONFIG.routing,
      cues: { sent: [], captured: ['Captured. On your clipboard.'], cancelled: [], replyFinished: [] },
    },
  };
  await reconcileCues(withCaptured, { cuesDir: dir, ttsService: tts });

  assert.equal(tts.calls.length, 1, 'one line, no per-agent expansion');
  assert.equal(tts.calls[0].text, 'Captured. On your clipboard.');
  const manifest = readCueManifest(dir);
  assert.equal(manifest.stages.captured['*'].length, 1);
  assert.deepEqual(Object.keys(manifest.stages.captured), ['*']);
});

// --- the TTS gate ----------------------------------------------------------

test('renders NOTHING when TTS output is disabled, and says why in the manifest', async () => {
  const dir = tmpDir();
  const tts = fakeTts();
  const off = { ...CONFIG, output: { ...CONFIG.output, enabled: false } };
  await reconcileCues(off, { cuesDir: dir, ttsService: tts });

  assert.equal(tts.calls.length, 0);
  const manifest = readCueManifest(dir);
  // A silent no-op reads as "there are no cues"; the note is what tells the
  // client to fall back to the beep rather than look broken.
  assert.match(manifest.note || '', /disabled/i);
});

test('a synthesis failure does not abort the whole reconcile', async () => {
  const dir = tmpDir();
  const flaky = fakeTts();
  let n = 0;
  const original = flaky.synthesize.bind(flaky);
  flaky.synthesize = async (text, opts) => {
    n += 1;
    if (n === 1) throw new Error('worker died');
    return original(text, opts);
  };
  await renderAll(CONFIG, dir, flaky);

  const manifest = readCueManifest(dir);
  // The four that worked are usable; the one that failed is simply absent and
  // its stage falls back to the beep. Losing every cue because one line failed
  // is the wrong trade for a feedback sound.
  const total = Object.values(manifest.stages)
    .flatMap((byAgent) => Object.values(byAgent))
    .flat().length;
  assert.equal(total, 4);
  // ...but the failure must SAY SO. Before this note, a manifest short one line
  // was indistinguishable from a config short one line.
  assert.match(manifest.note || '', /1 .*failed/i);
});

test('a TOTAL render failure is named in the manifest, not silent', async () => {
  // Reproduced live: every synthesize call threw, rendered/deleted/failed came
  // back 0 0 5, reconcileCues resolved (so no .catch fired anywhere), and the
  // manifest was indistinguishable from "the owner configured no cues".
  const dir = tmpDir();
  const tts = fakeTts({ available: false });
  // Agentless lines, because only those render eagerly since 2026-10-08.
  const agentless = {
    ...CONFIG,
    routing: { ...CONFIG.routing, cues: { sent: ['Sent.', 'Gone.'], cancelled: ['No agent named.'], replyFinished: [] } },
  };
  const result = await reconcileCues(agentless, { cuesDir: dir, ttsService: tts });

  assert.equal(result.rendered, 0);
  assert.equal(result.failed, 3);
  const manifest = readCueManifest(dir);
  assert.match(manifest.note || '', /3 .*failed/i);
  // Enough to act on: which stages lost lines, and what the synthesizer said.
  assert.match(manifest.note, /sent/);
  assert.match(manifest.note, /cancelled/);
  assert.match(manifest.note, /TTS not ready/);
});

test('a clean render carries NO note', async () => {
  // The note is the failure surface; a note on success would train the reader
  // to ignore it.
  const dir = tmpDir();
  await reconcileCues(CONFIG, { cuesDir: dir, ttsService: fakeTts() });
  assert.equal(readCueManifest(dir).note, undefined);
});

// --- the call sites --------------------------------------------------------

test('logCueResult reports a failure count and stays quiet on success', () => {
  const lines = [];
  const log = (msg) => lines.push(msg);

  logCueResult('[Voice] cue reconcile', { rendered: 3, deleted: 0, failed: 0 }, log);
  assert.equal(lines.length, 0);

  logCueResult('[Voice] cue reconcile', {
    rendered: 0, deleted: 0, failed: 5, failedStages: ['sent', 'cancelled'],
  }, log);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /5/);
  assert.match(lines[0], /sent/);
});

test('index.js drives every cue render through ONE renderer, never reconcileCues directly', () => {
  // Two defects pinned at the source. (1) reconcileCues resolves on per-line
  // failures, so a call site's .catch() is deaf to them; the renderer is now the
  // ONE place that routes results through logCueResult. (2) Measured 2026-10-08:
  // each PUT started its own full reconcile and nothing superseded the previous
  // one, so two speeds rendered at once into the shared kokoro worker. A second
  // direct call site is exactly how both come back.
  const src = fs.readFileSync(
    new URL('../scripts/dashboard/server/index.js', import.meta.url), 'utf8',
  );
  assert.equal(src.split('reconcileCues(').length - 1, 0, 'no direct reconcileCues call in index.js');
  assert.equal(src.split('createCueRenderer(').length - 1, 1, 'exactly one renderer');
  assert.match(src, /cueRenderer\.request\(/, 'the onChange hook goes through the renderer');
  assert.match(src, /cueRenderer\.reconcileNow\(/, 'boot goes through the renderer');
});

test('renders nothing and writes an empty manifest when no cue lines are configured', async () => {
  const dir = tmpDir();
  const tts = fakeTts();
  const bare = {
    ...CONFIG,
    routing: {
      ...CONFIG.routing,
      cues: {
        sent: [], sentFallback: [], switched: [], captured: [], cancelled: [], replyFinished: [],
        typed: [], ran: [], stopped: [], terminalSwitched: [], terminalShown: [],
      },
    },
  };
  await reconcileCues(bare, { cuesDir: dir, ttsService: tts });

  assert.equal(tts.calls.length, 0);
  // Every stage gets a key even with no lines, so a player looking one up finds
  // an empty list rather than an absent stage it cannot tell from a typo.
  assert.deepEqual(readCueManifest(dir).stages, {
    sent: {}, sentFallback: {}, switched: {}, captured: {}, cancelled: {}, replyFinished: {},
    typed: {}, ran: {}, stopped: {}, terminalSwitched: {}, terminalShown: {},
  });
});

test('a single-mode config renders the agentless lines only', async () => {
  const dir = tmpDir();
  const tts = fakeTts();
  const single = {
    ...CONFIG,
    routing: { mode: 'single', agents: [], cues: { sent: ['Sent.'], cancelled: ['Dropped.'], replyFinished: [] } },
  };
  await reconcileCues(single, { cuesDir: dir, ttsService: tts });

  assert.equal(tts.calls.length, 2);
  assert.equal(readCueManifest(dir).stages.sent['*'].length, 1);
});

// --- the pool has to be RUNNING ---------------------------------------------

test('STARTS the TTS pool before synthesizing -- it is lazy and cold at boot', async () => {
  // Found by an e2e run: every line failed with "TTS service not ready". The
  // kokoro pool is started lazily (a browser asking for TTS is what warms it),
  // and both reconcile call sites -- boot and the settings onChange -- run
  // against a cold one. The renderer assumed a pool it never asked for, so the
  // whole spoken-cue feature rendered nothing on a fresh server.
  const dir = tmpDir();
  const events = [];
  const lazy = {
    _ready: false,
    async start() { events.push('start'); this._ready = true; },
    async synthesize(text) {
      events.push('synthesize');
      if (!this._ready) throw new Error('TTS service not ready');
      return { audio: Buffer.from(`wav:${text}`), sampleRate: 24000, duration_ms: 100 };
    },
  };
  const result = await reconcileCues(CONFIG, { cuesDir: dir, ttsService: lazy });

  assert.equal(events[0], 'start', 'the pool must be started before the first synthesize');
  assert.equal(result.failed, 0);
  assert.equal(result.rendered, 1, 'only the agentless line renders eagerly');
});

test('does NOT start the pool when there is nothing to render', async () => {
  // Warming kokoro forks a ~723MB worker pool. Paying that to discover every
  // file is already on disk would make an idle restart expensive, and index.js
  // deliberately avoids unconditional warms for exactly this reason.
  const dir = tmpDir();
  await reconcileCues(CONFIG, { cuesDir: dir, ttsService: fakeTts() });

  const events = [];
  const lazy = {
    async start() { events.push('start'); },
    async synthesize() { events.push('synthesize'); throw new Error('should not be called'); },
  };
  await reconcileCues(CONFIG, { cuesDir: dir, ttsService: lazy });
  assert.deepEqual(events, [], 'an idempotent reconcile must not warm the pool');
});

test('a pool that cannot start is reported, not thrown', async () => {
  const dir = tmpDir();
  const dead = {
    async start() { throw new Error('no kokoro model'); },
    async synthesize() { throw new Error('TTS service not ready'); },
  };
  const result = await reconcileCues(CONFIG, { cuesDir: dir, ttsService: dead });
  assert.equal(result.rendered, 0);
  assert.match(readCueManifest(dir).note || '', /no kokoro model|failed/i);
});

// --- the renderer: lazy agent cues, serialized and superseding (2026-10-08) ---
// Measured on the live root: 11 stages x 48 agents = 258 files per render, every
// speed or voice change made all of them "missing", every PUT started another
// full reconcile that nothing superseded, and they all queued on the ONE kokoro
// worker live replies use -- the audible pause in the owner's replies.

/**
 * A fake that honours the TTSService background contract: a job whose signal is
 * already aborted rejects with an AbortError and never "reaches a worker".
 * `holdMs` makes each synthesis wait until released or aborted, so a test can
 * catch a reconcile mid-render.
 */
function contractTts({ holdMs = 0 } = {}) {
  const calls = [];
  return {
    calls,
    async synthesize(text, opts = {}) {
      const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (opts.signal?.aborted) throw abortError();
      calls.push({ text, opts });
      if (holdMs > 0) {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, holdMs);
          opts.signal?.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
        });
      }
      return { audio: Buffer.from(`wav:${text}`), sampleRate: 24000, duration_ms: 100 };
    },
  };
}

function rosterOf(n) {
  return Array.from({ length: n }, (_, i) => ({ phrase: `agent a${i}`, workspaceId: `fw-${i}` }));
}

test('cue speed and voice are each read through ONE function', () => {
  // The owner is deciding separately whether cue speed should stop following
  // the reply speed; that decision must be a one-line change in cueSpeed.
  const cfg = { output: { backend: 'kokoro', voice: 'af_sky', speed: 1.3 } };
  assert.equal(cueSpeed(cfg), 1.3);
  assert.equal(cueVoice(cfg), 'af_sky');
  assert.equal(cueSpeed({ output: {} }), 1.0);
});

test('on pocket a cue is rendered in the pocket voice at 1.0, whatever the kokoro speed says', () => {
  const cfg = { output: { backend: 'pocket', voice: 'af_sky', pocketVoice: 'george', speed: 1.3 }, language: 'en-US' };
  assert.equal(cueVoice(cfg), 'george');
  assert.equal(cueSpeed(cfg), 1);
  assert.notEqual(CUE_ENGINE_VERSIONS.pocket, CUE_ENGINE_VERSIONS.kokoro, 'switching engine re-renders every cue');
});

test('eager reconcile renders ONLY lines without {agent} -- 48 agents cost nothing up front', async () => {
  const { VOICE_DEFAULTS } = await import('../scripts/core/voice-config.js');
  const cues = VOICE_DEFAULTS.routing.cues;
  const all = Object.values(cues).flat();
  const agentless = all.filter((l) => !l.includes('{agent}')).length;
  const templated = all.length - agentless;
  assert.ok(templated > 0, 'the defaults must carry templated lines or this test proves nothing');

  const dir = tmpDir();
  const tts = contractTts();
  const cfg = {
    output: { enabled: true, backend: 'kokoro', voice: 'af_heart', speed: 1.3 },
    routing: { mode: 'multi', agents: rosterOf(48), cues },
  };
  await reconcileCues(cfg, { cuesDir: dir, ttsService: tts });

  assert.equal(tts.calls.length, agentless, `expected ${agentless}, not ${agentless + templated * 48}`);
  assert.ok(tts.calls.every((c) => !c.text.includes('agent a')), 'no per-agent text rendered eagerly');
});

test('ensureAgent renders the agent templated lines once, at background priority, with a signal', async () => {
  const dir = tmpDir();
  const tts = contractTts({ holdMs: 20 });
  const renderer = createCueRenderer({ cuesDir: dir, ttsService: tts, readConfig: () => CONFIG, debounceMs: 10 });

  // Concurrent asks for the same agent are ONE render, not two.
  const [a, b] = await Promise.all([renderer.ensureAgent('agent work'), renderer.ensureAgent('agent work')]);
  const spoken = tts.calls.map((c) => c.text).sort();
  assert.deepEqual(spoken, ['On its way to agent work.', 'Sent to agent work.']);
  for (const c of tts.calls) {
    assert.equal(c.opts.priority, 'background', 'a cue must never delay live speech');
    assert.ok(c.opts.signal instanceof AbortSignal, 'a cue render must be abortable');
    assert.equal(c.opts.speed, CONFIG.output.speed);
    assert.equal(c.opts.voice, CONFIG.output.voice);
  }
  assert.equal(a.stages.sent['agent work'].length, 2);
  assert.deepEqual(a, b);
  assert.deepEqual(readCueManifest(dir), a, 'the returned manifest is the one on disk');

  // Asked again once rendered: nothing to synthesize.
  await renderer.ensureAgent('agent work');
  assert.equal(tts.calls.length, 2);
});

test('ensureAgent refuses a phrase that is not in the roster', async () => {
  const renderer = createCueRenderer({ cuesDir: tmpDir(), ttsService: contractTts(), readConfig: () => CONFIG });
  await assert.rejects(renderer.ensureAgent('agent nobody'), UnknownCueAgentError);
});

test('rendered agent cues SURVIVE an unrelated reconcile and are deleted when the speed changes', async () => {
  const dir = tmpDir();
  const tts = contractTts();
  let cfg = CONFIG;
  const renderer = createCueRenderer({ cuesDir: dir, ttsService: tts, readConfig: () => cfg, debounceMs: 5 });
  await renderer.reconcileNow(cfg);
  await renderer.ensureAgent('agent work');
  const agentFiles = readCueManifest(dir).stages.sent['agent work'];
  assert.equal(agentFiles.length, 2);

  // An unrelated edit: one more agentless line.
  cfg = { ...CONFIG, routing: { ...CONFIG.routing, cues: { ...CONFIG.routing.cues, cancelled: ['No agent named.', 'Dropped.'] } } };
  await renderer.reconcileNow(cfg);
  assert.deepEqual(readCueManifest(dir).stages.sent['agent work'], agentFiles, 'still indexed');
  for (const f of agentFiles) assert.ok(fs.existsSync(path.join(dir, f)), `${f} kept`);
  assert.equal(readCueManifest(dir).stages.sent['agent personal'], undefined, 'never asked for, never rendered');

  // A speed change: the agent files no longer match and go.
  cfg = { ...cfg, output: { ...cfg.output, speed: 1.4 } };
  const before = tts.calls.length;
  await renderer.reconcileNow(cfg);
  for (const f of agentFiles) assert.ok(!fs.existsSync(path.join(dir, f)), `${f} deleted`);
  assert.equal(readCueManifest(dir).stages.sent['agent work'], undefined);
  assert.equal(tts.calls.length - before, 2, 'a speed change re-renders the agentless lines only');
});

test('the debounce coalesces three saves into ONE reconcile, for the last config', async () => {
  const dir = tmpDir();
  const tts = contractTts();
  const renderer = createCueRenderer({ cuesDir: dir, ttsService: tts, readConfig: () => CONFIG, debounceMs: 40 });
  for (const speed of [1.1, 1.2, 1.3]) {
    renderer.request({ ...CONFIG, output: { ...CONFIG.output, speed } });
  }
  await renderer.idle();
  assert.equal(tts.calls.length, 1, 'one agentless line, rendered once');
  assert.equal(tts.calls[0].opts.speed, 1.3);
  assert.equal(tts.calls[0].opts.priority, 'background');
});

test('a newer config ABORTS the running reconcile, which deletes nothing and writes no manifest', async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'stale-orphan.wav'), 'x');
  // Each synthesis takes 300 ms unless aborted, so the first reconcile is
  // caught mid-render.
  const tts = contractTts({ holdMs: 300 });
  const renderer = createCueRenderer({ cuesDir: dir, ttsService: tts, readConfig: () => CONFIG, debounceMs: 100 });

  const first = renderer.reconcileNow({ ...CONFIG, output: { ...CONFIG.output, speed: 1.3 } });
  await new Promise((r) => setTimeout(r, 20));
  renderer.request({ ...CONFIG, output: { ...CONFIG.output, speed: 1.4 } });

  const result = await first;
  assert.equal(result.aborted, true, 'the running reconcile must be superseded');
  assert.ok(fs.existsSync(path.join(dir, 'stale-orphan.wav')), 'an aborted reconcile deletes nothing');
  assert.ok(!fs.existsSync(path.join(dir, 'manifest.json')), 'an aborted reconcile writes no manifest');

  await renderer.idle();
  assert.ok(!fs.existsSync(path.join(dir, 'stale-orphan.wav')), 'the completed reconcile cleans up');
  const files = readCueManifest(dir).stages.cancelled['*'];
  assert.deepEqual(files, [cueFileName('cancelled', 0, 'No agent named.', 'af_heart', 1.4, CUE_ENGINE_VERSIONS.kokoro)]);
});

test('the renderer keeps the TTS-disabled note and routes failures through the log', async () => {
  const dir = tmpDir();
  const lines = [];
  const off = { ...CONFIG, output: { ...CONFIG.output, enabled: false } };
  const renderer = createCueRenderer({
    cuesDir: dir, ttsService: fakeTts({ available: false }), readConfig: () => off, log: (m) => lines.push(m),
  });
  await renderer.reconcileNow(off);
  assert.match(readCueManifest(dir).note, /disabled/i);
  // Enabled with a dead synthesizer: the result must reach the log.
  await renderer.reconcileNow(CONFIG);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /1 cue line/);
});

test('the renderer emits one manifest-written event per manifest write (reconcile and ensureAgent)', async () => {
  // The client caches the manifest forever; this event is what the voice-cues
  // stream topic pushes, so a write that does not announce itself leaves every
  // open page naming files the next reconcile deleted.
  const dir = tmpDir();
  const renderer = createCueRenderer({ cuesDir: dir, ttsService: contractTts(), readConfig: () => CONFIG, debounceMs: 5 });
  let events = 0;
  renderer.events.on('change', () => { events += 1; });

  await renderer.reconcileNow(CONFIG);
  assert.equal(events, 1, 'a reconcile announces its manifest once');

  await renderer.ensureAgent('agent work');
  assert.equal(events, 2, 'an agent render announces its manifest once');

  // The announcement comes AFTER the write: a subscriber recomputing on it sees the new file.
  let seenAtEvent = null;
  renderer.events.once('change', () => { seenAtEvent = readCueManifest(dir).stages.sent['agent personal']; });
  await renderer.ensureAgent('agent personal');
  assert.equal(seenAtEvent?.length, 2);
});

test('an aborted reconcile announces nothing -- it wrote no manifest', async () => {
  const dir = tmpDir();
  const renderer = createCueRenderer({ cuesDir: dir, ttsService: contractTts({ holdMs: 200 }), readConfig: () => CONFIG, debounceMs: 5 });
  let events = 0;
  renderer.events.on('change', () => { events += 1; });
  const first = renderer.reconcileNow(CONFIG);
  await new Promise((r) => setTimeout(r, 20));
  renderer.request({ ...CONFIG, output: { ...CONFIG.output, speed: 1.4 } });
  await first;
  assert.equal(events, 0);
  await renderer.idle();
});

test("language 'auto' renders the English cue lines with the English pocket model, never the last reply's", () => {
  const output = { backend: 'pocket', voice: 'bm_george', pocketVoice: 'george', speed: 1.3 };
  assert.equal(cueTarget({ language: 'auto', output }).language, 'english');
  assert.equal(cueTarget({ language: 'pt-BR', output }).language, 'portuguese', 'a fixed language is still honoured');
});
