/**
 * The server half of desk dictation: lifecycle of the Python helper and the
 * clip -> transcript -> result round trip. No real process, hook or microphone:
 * the helper is a fake child speaking the JSON-lines protocol of
 * docs/plans/2026-10-16-desk-dictation.md.
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createDeskDictation, transcribeClip, HELPER_SCRIPT } from '../scripts/dashboard/server/lib/desk-dictation-service.js';

const DESK = {
  enabled: true, hotkey: 'numpad_multiply', cues: 'marimba', prerollMs: 400, maxSeconds: 120,
  stop: 'hold', output: 'paste', headsetEnabled: false, headsetStop: 'toggle', headsetOutput: 'paste', silenceMs: 1500,
};
/** The full voice config the service reconciles against (readVoiceConfig's shape, trimmed). */
const cfg = (desk) => ({ input: { silenceAfterSpeechMs: 600 }, desk });
const quiet = { log() {}, warn() {} };
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function fakeChild() {
  const c = new EventEmitter();
  c.stdin = new PassThrough();
  c.stdout = new PassThrough();
  c.stderr = new PassThrough();
  c.pid = 4242;
  c.received = [];
  let buf = '';
  c.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { c.received.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
  });
  c.stdin.on('finish', () => { c.ended = true; });
  c.kill = () => { c.killed = true; };
  c.say = (obj) => c.stdout.write(`${JSON.stringify(obj)}\n`);
  return c;
}

function harness(overrides = {}) {
  const spawned = [];
  const transcribed = [];
  const svc = createDeskDictation({
    platform: 'win32',
    findPython: async () => 'python',
    findConflict: async () => null,
    sttService: { transcribe: async (pcm) => { transcribed.push(pcm.length); return { text: 'hello\nworld' }; } },
    spawnFn: (cmd, args) => { const c = fakeChild(); c.cmd = cmd; c.args = args; spawned.push(c); return c; },
    restartDelayMs: 5,
    conflictRecheckMs: 5,
    logger: quiet,
    ...overrides,
  });
  return { svc, spawned, transcribed };
}

test('disabled: nothing is spawned and the status says off', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg({ ...DESK, enabled: false }));
  assert.equal(spawned.length, 0);
  assert.equal(svc.status().state, 'off');
});

test('enabled: spawns the helper unbuffered and sends it the resolved VK and mask', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg({ ...DESK, hotkey: 'ctrl+space' }));
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ['-X', 'utf8', '-u', HELPER_SCRIPT]);
  await tick();
  assert.deepEqual(spawned[0].received, [{
    type: 'config', dictation: true,
    bindings: [{ id: 'dictate', vk: 0x20, mods: 1, action: 'dictate', mode: 'hold', output: 'paste' }],
    cues: 'marimba', prerollMs: 400, maxSeconds: 120, silenceMs: 1500, pauseMs: 600,
  }]);
  assert.equal(svc.status().pid, 4242);
});

// -- terminal shortcuts (docs/plans/2026-10-16-desk-terminal-shortcuts.md) --

const ROW = { id: 'ds-abc12345', label: 'ExSecAI', path: 'E:/PROJECTS/exsecai', agent: 'claude', chord: 'ctrl+alt+1' };

function shortcutHarness(overrides = {}) {
  const opened = [];
  const h = harness({
    openTerminal: async (argv, cwd) => { opened.push({ argv, cwd }); },
    isDirectory: async () => true,
    ...overrides,
  });
  return { ...h, opened };
}

test('shortcuts alone start the helper with dictation off and only terminal bindings', async () => {
  const { svc, spawned } = shortcutHarness();
  await svc.reconcile(cfg({ ...DESK, enabled: false }));
  assert.equal(spawned.length, 0);
  await svc.reconcileShortcuts({ enabled: true, rows: [ROW] });
  assert.equal(spawned.length, 1);
  await tick();
  assert.deepEqual(spawned[0].received[0].bindings, [{ id: 'ds-abc12345', vk: 0x31, mods: 3, action: 'terminal' }]);
  assert.equal(spawned[0].received[0].dictation, false);
  assert.equal(svc.status().shortcuts, 1);
  assert.equal(svc.status().hotkey, null);
});

test('disabled shortcuts and dictation off: the helper stops', async () => {
  const { svc, spawned } = shortcutHarness();
  await svc.reconcile(cfg({ ...DESK, enabled: false }));
  await svc.reconcileShortcuts({ enabled: true, rows: [ROW] });
  await svc.reconcileShortcuts({ enabled: false, rows: [ROW] });
  await tick();
  assert.equal(spawned[0].ended, true, 'stdin EOF is the helper shutdown signal');
  assert.equal(svc.status().state, 'off');
});

test('a pressed shortcut opens wt.exe with the row argv and reports ok', async () => {
  const { svc, spawned, opened } = shortcutHarness();
  await svc.reconcile(cfg(DESK));
  await svc.reconcileShortcuts({ enabled: true, rows: [ROW] });
  spawned[0].say({ type: 'shortcut', id: 'ds-abc12345' });
  await tick(30);
  assert.deepEqual(opened, [{
    argv: ['-d', 'E:/PROJECTS/exsecai', 'cmd', '/k', 'claude', '--dangerously-skip-permissions'],
    cwd: 'E:/PROJECTS/exsecai',
  }]);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'shortcut_result', id: 'ds-abc12345', ok: true });
});

test('a vanished directory opens nothing and reports a failure', async () => {
  const { svc, spawned, opened } = shortcutHarness({
    isDirectory: async () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); },
  });
  await svc.reconcile(cfg(DESK));
  await svc.reconcileShortcuts({ enabled: true, rows: [ROW] });
  spawned[0].say({ type: 'shortcut', id: 'ds-abc12345' });
  await tick(30);
  assert.deepEqual(opened, []);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'shortcut_result', id: 'ds-abc12345', ok: false });
});

test('an unknown id or a failed launch reports a failure', async () => {
  const { svc, spawned } = shortcutHarness({ openTerminal: async () => { throw new Error('spawn wt.exe ENOENT'); } });
  await svc.reconcile(cfg(DESK));
  await svc.reconcileShortcuts({ enabled: true, rows: [ROW] });
  spawned[0].say({ type: 'shortcut', id: 'ds-nothere0' });
  spawned[0].say({ type: 'shortcut', id: 'ds-abc12345' });
  await tick(30);
  const results = spawned[0].received.filter((m) => m.type === 'shortcut_result');
  assert.deepEqual(results.map((m) => m.ok), [false, false]);
});

test('a row on the dictation chord is not armed (a hand edit reached it)', async () => {
  const { svc, spawned } = shortcutHarness();
  await svc.reconcile(cfg(DESK));
  await svc.reconcileShortcuts({ enabled: true, rows: [{ ...ROW, chord: 'numpad_multiply' }] });
  await tick();
  assert.deepEqual(spawned[0].received.at(-1).bindings.map((b) => b.action), ['dictate']);
});

test('nothing starts before the voice config has been seen', async () => {
  const { svc, spawned } = shortcutHarness();
  await svc.reconcileShortcuts({ enabled: true, rows: [ROW] });
  assert.equal(spawned.length, 0);
});

test('not Windows: refused with a reason, nothing spawned', async () => {
  const { svc, spawned } = harness({ platform: 'linux' });
  await svc.reconcile(cfg(DESK));
  assert.equal(spawned.length, 0);
  assert.equal(svc.status().state, 'unsupported');
});

test("Butler's helper running: refuses, says why, and arms once it is gone", async () => {
  let butler = { pid: 77 };
  const { svc, spawned } = harness({ findConflict: async () => butler });
  await svc.reconcile(cfg(DESK));
  assert.equal(spawned.length, 0);
  assert.equal(svc.status().state, 'conflict');
  assert.match(svc.status().detail, /pid 77/);
  butler = null;
  await tick(40);
  assert.equal(spawned.length, 1, 'the recheck started the helper');
  svc.stop();
});

test('a later save pushes a config only when it changed, without respawning', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg(DESK));
  await svc.reconcile(cfg(DESK));
  await svc.reconcile(cfg({ ...DESK, cues: 'beeps' }));
  await tick();
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].received.map((m) => m.cues), ['marimba', 'beeps']);
});

test('a clip is transcribed and answered with sanitised text (no newline reaches a terminal)', async () => {
  const { svc, spawned, transcribed } = harness();
  await svc.reconcile(cfg(DESK));
  spawned[0].say({ type: 'clip', id: 3, pcm: Buffer.alloc(3200).toString('base64'), seconds: 0.1, overflowed: false });
  await tick(30);
  assert.deepEqual(transcribed, [3200]);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'result', id: 3, text: 'hello world', deliver: 'paste' });
});

test('an empty transcript or a recognizer failure is an error result, never empty text', async () => {
  const empty = harness({ sttService: { transcribe: async () => ({ text: '  ' }) } });
  await empty.svc.reconcile(cfg(DESK));
  empty.spawned[0].say({ type: 'clip', id: 1, pcm: Buffer.alloc(320).toString('base64') });
  await tick(30);
  assert.match(empty.spawned[0].received.at(-1).error, /nothing was recognised/);

  const broken = harness({ sttService: { transcribe: async () => { throw new Error('worker gone'); } } });
  await broken.svc.reconcile(cfg(DESK));
  broken.spawned[0].say({ type: 'clip', id: 2, pcm: Buffer.alloc(320).toString('base64') });
  await tick(30);
  assert.match(broken.spawned[0].received.at(-1).error, /worker gone/);
});

test('long clips are decoded in 30 s windows so one request never trips the worker watchdog', async () => {
  const calls = [];
  const text = await transcribeClip({ transcribe: async (pcm) => { calls.push(pcm.length); return { text: `w${calls.length}` }; } },
    Buffer.alloc(70 * 16000 * 2));
  assert.deepEqual(calls, [960000, 960000, 320000]);
  assert.equal(text, 'w1 w2 w3');
});

test('status lines from the helper become the status the page reads', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg(DESK));
  spawned[0].say({ type: 'status', state: 'armed', detail: '', mic: "'Remote Audio' via MME at 16000 Hz" });
  await tick();
  assert.equal(svc.status().state, 'armed');
  assert.equal(svc.status().mic, "'Remote Audio' via MME at 16000 Hz");
  assert.equal(svc.status().hotkey, 'numpad_multiply');
});

test('every status change is announced on `events`, so the dashboard can push it to the browser', async () => {
  // The browser is where the agent's reply plays, and the key-down that starts
  // a dictation happens in some other Windows app. Polling the status every 3 s
  // (the settings panel) cannot stop speech at the key-down; a pushed `recording`
  // can (2026-10-18, the stream topic registered in server/index.js).
  const { svc, spawned } = harness();
  const seen = [];
  svc.events.on('change', () => seen.push(svc.status().state));
  await svc.reconcile(cfg(DESK));
  spawned[0].say({ type: 'status', state: 'armed' });
  spawned[0].say({ type: 'status', state: 'recording' });
  await tick();
  assert.ok(seen.includes('starting'), `the spawn announced itself, got ${seen}`);
  assert.deepEqual(seen.slice(-2), ['armed', 'recording']);
});

test('turning it off closes the helper stdin (its shutdown signal)', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg(DESK));
  await svc.reconcile(cfg({ ...DESK, enabled: false }));
  await tick();
  assert.equal(spawned[0].ended, true);
  assert.equal(svc.status().state, 'off');
});

test('an unexpected exit restarts; three in a minute stops restarting and says so', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg(DESK));
  spawned[0].emit('exit', 1);
  await tick(40);
  assert.equal(spawned.length, 2, 'restarted once');
  spawned[1].emit('exit', 1);
  await tick(40);
  spawned[2].emit('exit', 1);
  await tick(40);
  assert.equal(spawned.length, 3);
  assert.equal(svc.status().state, 'error');
  assert.match(svc.status().detail, /3 times in a minute/);
});

// -- headset button, stop modes and outputs (docs/plans/2026-10-21-headset-button.md) --

const pcm = (ms) => Buffer.alloc(ms * 32).toString('base64');

test('each dictate binding carries its stop mode and output; the headset row exists only while enabled', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg({ ...DESK, stop: 'toggle', output: 'composer' }));
  await tick();
  assert.deepEqual(spawned[0].received.at(-1).bindings,
    [{ id: 'dictate', vk: 0x6A, mods: 0, action: 'dictate', mode: 'toggle', output: 'composer', stream: true }]);
  assert.equal(svc.status().headset, null);
  await svc.reconcile(cfg({ ...DESK, headsetEnabled: true, headsetStop: 'silence', headsetOutput: 'paste_enter' }));
  await tick();
  const last = spawned[0].received.at(-1);
  assert.deepEqual(last.bindings.map((b) => [b.id, b.vk, b.mode, b.output]),
    [['dictate', 0x6A, 'hold', 'paste'], ['headset', 0xB3, 'silence', 'paste_enter']]);
  assert.equal(svc.status().headset, 'media_play_pause');
});

test('the headset alone opens the microphone: dictation is on and only the headset binding is armed', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg({ ...DESK, enabled: false, headsetEnabled: true }));
  await tick();
  assert.equal(spawned.length, 1);
  const msg = spawned[0].received.at(-1);
  assert.equal(msg.dictation, true);
  assert.deepEqual(msg.bindings.map((b) => b.id), ['headset']);
  assert.equal(svc.status().enabled, true);
  assert.equal(svc.status().hotkey, null, 'the Numpad * binding is off');
  assert.equal(svc.status().shortcuts, 0);
});

test('a terminal row on the headset key is not armed while the headset is on', async () => {
  const { svc, spawned } = shortcutHarness();
  await svc.reconcile(cfg({ ...DESK, headsetEnabled: true }));
  await svc.reconcileShortcuts({ enabled: true, rows: [{ ...ROW, chord: 'media_play_pause' }] });
  await tick();
  assert.deepEqual(spawned[0].received.at(-1).bindings.map((b) => b.id), ['dictate', 'headset']);
});

test('paste_enter is handed to the helper as the delivery', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg({ ...DESK, output: 'paste_enter' }));
  spawned[0].say({ type: 'clip', id: 4, binding: 'dictate', mode: 'hold', pcm: pcm(100) });
  await tick(30);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'result', id: 4, text: 'hello world', deliver: 'paste_enter' });
});

function composerHarness(overrides = {}) {
  const h = harness({ deliveryUnclaimedMs: 40, ...overrides });
  const deliveryChanges = [];
  h.svc.events.on('delivery', () => deliveryChanges.push(h.svc.deliveries().pending.length));
  return { ...h, deliveryChanges };
}

test('a composer output answers deliver none and registers a delivery for the dashboard tabs', async () => {
  const { svc, spawned, deliveryChanges } = composerHarness();
  await svc.reconcile(cfg({ ...DESK, headsetEnabled: true, headsetOutput: 'composer_send' }));
  spawned[0].say({ type: 'clip', id: 7, binding: 'headset', mode: 'toggle', pcm: pcm(100) });
  await tick(20);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'result', id: 7, text: 'hello world', deliver: 'none' });
  const { pending } = svc.deliveries();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].text, 'hello world');
  assert.equal(pending[0].output, 'composer_send');
  assert.equal(typeof pending[0].id, 'string');
  assert.equal(typeof pending[0].createdAt, 'number');
  assert.deepEqual(deliveryChanges, [1], 'the delivery topic was told');
  svc.stop();
});

test('claim: the first tab wins, a second gets claimed, an unknown id is unknown; settle closes it', async () => {
  const { svc, spawned } = composerHarness({ deliveryUnclaimedMs: 10_000 });
  await svc.reconcile(cfg({ ...DESK, output: 'composer' }));
  spawned[0].say({ type: 'clip', id: 1, binding: 'dictate', mode: 'hold', pcm: pcm(100) });
  await tick(20);
  const [{ id }] = svc.deliveries().pending;
  assert.deepEqual(svc.claim(id, 'tab-a'), { status: 'ok', delivery: { id, text: 'hello world', output: 'composer' } });
  assert.deepEqual(svc.claim(id, 'tab-b'), { status: 'claimed' });
  assert.deepEqual(svc.claim('dd-nope', 'tab-a'), { status: 'unknown' });
  assert.deepEqual(svc.deliveries().pending, [], 'a claimed delivery is no longer offered');
  assert.equal(svc.settle(id, 'seeded'), true);
  assert.equal(svc.settle(id, 'seeded'), false, 'settled once');
  assert.ok(!spawned[0].received.some((m) => m.type === 'clipboard'), 'a claimed delivery never falls back');
  svc.stop();
});

test('unclaimed after the window: the text goes to the clipboard with the fail cue', async () => {
  const { svc, spawned } = composerHarness();
  await svc.reconcile(cfg({ ...DESK, output: 'composer' }));
  spawned[0].say({ type: 'clip', id: 2, binding: 'dictate', mode: 'hold', pcm: pcm(100) });
  await tick(100);
  assert.deepEqual(spawned[0].received.slice(-2), [{ type: 'clipboard', text: 'hello world' }, { type: 'cue', which: 'fail' }]);
  assert.deepEqual(svc.deliveries().pending, []);
});

test('a tab that settles failed hands the text to the clipboard too, never silently', async () => {
  const { svc, spawned } = composerHarness({ deliveryUnclaimedMs: 10_000 });
  await svc.reconcile(cfg({ ...DESK, output: 'composer_send' }));
  spawned[0].say({ type: 'clip', id: 3, binding: 'dictate', mode: 'hold', pcm: pcm(100) });
  await tick(20);
  const [{ id }] = svc.deliveries().pending;
  svc.claim(id, 'tab-a');
  assert.equal(svc.settle(id, 'failed', 'no chat on screen'), true);
  await tick();
  assert.deepEqual(spawned[0].received.slice(-2), [{ type: 'clipboard', text: 'hello world' }, { type: 'cue', which: 'fail' }]);
  svc.stop();
});

test('endword: a pause whose tail ends on the phrase stops the capture, and the phrase is stripped', async () => {
  const heard = [];
  const { svc, spawned } = harness({
    sttService: { transcribe: async (b) => { heard.push(b.length); return { text: 'please run the tests, over to you.' }; } },
    readEndpoint: () => ({ phrases: ['over to you'], threshold: 0.5 }),
  });
  await svc.reconcile(cfg({ ...DESK, stop: 'endword' }));
  spawned[0].say({ type: 'status', state: 'recording' });
  spawned[0].say({ type: 'audio', id: 5, pcm: pcm(500), ms: 500 });
  spawned[0].say({ type: 'audio', id: 5, pcm: pcm(500), ms: 500 });
  spawned[0].say({ type: 'pause', id: 5, silentMs: 600, speechMs: 900 });
  await tick(30);
  assert.deepEqual(heard, [32000], 'the pause decoded the whole tail once');
  assert.deepEqual(spawned[0].received.at(-1), { type: 'stop', id: 5 });
  spawned[0].say({ type: 'clip', id: 5, binding: 'dictate', mode: 'endword', pcm: pcm(1000) });
  await tick(30);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'result', id: 5, text: 'please run the tests', deliver: 'paste' });
});

test('endword: a pause without the phrase keeps listening', async () => {
  const { svc, spawned } = harness({
    sttService: { transcribe: async () => ({ text: 'send it back to the previous version' }) },
    readEndpoint: () => ({ phrases: ['over to you'], threshold: 0.5 }),
  });
  await svc.reconcile(cfg({ ...DESK, stop: 'endword' }));
  spawned[0].say({ type: 'status', state: 'recording' });
  spawned[0].say({ type: 'audio', id: 6, pcm: pcm(500), ms: 500 });
  spawned[0].say({ type: 'pause', id: 6, silentMs: 600, speechMs: 500 });
  await tick(30);
  assert.ok(!spawned[0].received.some((m) => m.type === 'stop'));
});

test('smartturn: the tail is scored, and a score at or over the threshold stops the capture', async () => {
  const scored = [];
  let p = 0.2;
  const { svc, spawned } = harness({
    turnService: { score: async (b) => { scored.push(b.length); return { p }; } },
    readEndpoint: () => ({ phrases: [], threshold: 0.5 }),
  });
  await svc.reconcile(cfg({ ...DESK, headsetEnabled: true, headsetStop: 'smartturn' }));
  spawned[0].say({ type: 'status', state: 'recording' });
  spawned[0].say({ type: 'audio', id: 8, pcm: pcm(500), ms: 500 });
  spawned[0].say({ type: 'pause', id: 8, silentMs: 600, speechMs: 500 });
  await tick(30);
  assert.ok(!spawned[0].received.some((m) => m.type === 'stop'), 'p 0.2 keeps listening');
  p = 0.5;
  spawned[0].say({ type: 'pause', id: 8, silentMs: 900, speechMs: 500 });
  await tick(30);
  assert.deepEqual(scored, [16000, 16000]);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'stop', id: 8 });
});

test('the tail keeps only the last 8 s, and is dropped when the capture ends', async () => {
  const scored = [];
  const { svc, spawned } = harness({
    turnService: { score: async (b) => { scored.push(b.length); return { p: 0 }; } },
    readEndpoint: () => ({ phrases: [], threshold: 0.5 }),
  });
  await svc.reconcile(cfg({ ...DESK, stop: 'smartturn' }));
  spawned[0].say({ type: 'status', state: 'recording' });
  for (let i = 0; i < 10; i += 1) spawned[0].say({ type: 'audio', id: 9, pcm: pcm(1000), ms: 1000 });
  spawned[0].say({ type: 'pause', id: 9, silentMs: 600, speechMs: 500 });
  await tick(30);
  assert.deepEqual(scored, [8000 * 32]);
  spawned[0].say({ type: 'status', state: 'armed' });
  spawned[0].say({ type: 'pause', id: 9, silentMs: 600, speechMs: 500 });
  await tick(30);
  assert.equal(scored.length, 1, 'no tail after the capture ended, nothing scored');
});

test('GET /api/voice/desk-dictation serves the live status, the key table and the sound themes', async () => {
  const { default: express } = await import('express');
  const { default: voiceRouter } = await import('../scripts/dashboard/server/routes/content/voice.js');
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-route-'));
  const app = express();
  app.use('/with', voiceRouter(dir, { deskDictation: { status: () => ({ state: 'armed', hotkey: 'numpad_multiply' }) } }));
  app.use('/without', voiceRouter(dir, {}));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ok = await fetch(`${base}/with/desk-dictation`);
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.status.state, 'armed');
    assert.deepEqual(body.cues, ['marimba', 'pop', 'beeps', 'off']);
    assert.deepEqual(body.modifiers, ['ctrl', 'alt', 'shift', 'win']);
    assert.deepEqual(body.keys[0], { name: 'numpad_multiply', label: 'Numpad *', bareSafe: true });
    assert.equal((await fetch(`${base}/without/desk-dictation`)).status, 503);
  } finally {
    server.close();
  }
});

// -- desk chat: a third dictate binding and the 'agent' output -------------
// (re-fitted onto the per-binding model of 2026-10-21-headset-button.md)

const CHAT_DESK = { ...DESK, chatEnabled: true, chatHotkey: 'ctrl+numpad_multiply', chatStop: 'hold', chatOutput: 'agent', chatTarget: 'general', chatConversation: 'continue' };

function chatHarness({ sendFails = null, ...overrides } = {}) {
  const sent = [];
  let silenced = 0;
  let h;
  const chat = {
    send: async (text) => {
      // What the helper had been told when the turn left: the result must come first.
      sent.push({ text, before: h.spawned[0].received.at(-1) });
      if (sendFails) throw new Error(sendFails);
    },
    silence: () => { silenced += 1; },
  };
  h = harness({ chat, ...overrides });
  return { ...h, sent, silenced: () => silenced };
}

test('chat: a third dictate binding carries chatStop / chatOutput, and status names its chord', async () => {
  const { svc, spawned } = chatHarness();
  await svc.reconcile(cfg({ ...CHAT_DESK, chatStop: 'toggle' }));
  await tick();
  const last = spawned[0].received.at(-1);
  assert.deepEqual(last.bindings.map((b) => [b.id, b.vk, b.mods, b.action, b.mode, b.output]),
    [['dictate', 0x6A, 0, 'dictate', 'hold', 'paste'], ['chat', 0x6A, 1, 'dictate', 'toggle', 'agent']]);
  assert.equal(svc.status().chatHotkey, 'ctrl+numpad_multiply');
});

test('chat: not armed while off, without a wired chat, or on a chord already taken', async () => {
  const off = chatHarness();
  await off.svc.reconcile(cfg({ ...CHAT_DESK, chatEnabled: false }));
  await tick();
  assert.deepEqual(off.spawned[0].received.at(-1).bindings.map((b) => b.id), ['dictate']);
  assert.equal(off.svc.status().chatHotkey, null);

  const unwired = harness();
  await unwired.svc.reconcile(cfg(CHAT_DESK));
  await tick();
  assert.deepEqual(unwired.spawned[0].received.at(-1).bindings.map((b) => b.id), ['dictate']);
  assert.equal(unwired.svc.status().chatHotkey, null);

  const warned = [];
  const taken = chatHarness({ logger: { log() {}, warn: (m) => warned.push(m) } });
  await taken.svc.reconcile(cfg({ ...CHAT_DESK, chatHotkey: 'numpad_multiply' }));
  await tick();
  assert.deepEqual(taken.spawned[0].received.at(-1).bindings.map((b) => b.id), ['dictate']);
  assert.equal(taken.svc.status().chatHotkey, null);
  assert.ok(warned.some((m) => /chat/.test(m) && /numpad_multiply/.test(m)), warned.join('\n'));
});

test('chat alone opens the microphone', async () => {
  const { svc, spawned } = chatHarness();
  await svc.reconcile(cfg({ ...CHAT_DESK, enabled: false }));
  await tick();
  assert.equal(spawned.length, 1);
  const msg = spawned[0].received.at(-1);
  assert.equal(msg.dictation, true);
  assert.deepEqual(msg.bindings.map((b) => b.id), ['chat']);
  assert.equal(svc.status().enabled, true);
  assert.equal(svc.status().hotkey, null);
});

test("agent output on the Numpad * binding: the helper is answered deliver none, THEN the turn is sent", async () => {
  const { svc, spawned, sent } = chatHarness();
  await svc.reconcile(cfg({ ...CHAT_DESK, chatEnabled: false, output: 'agent' }));
  spawned[0].say({ type: 'clip', id: 4, binding: 'dictate', mode: 'hold', pcm: pcm(100) });
  await tick(30);
  assert.deepEqual(sent, [{ text: 'hello world', before: { type: 'result', id: 4, text: 'hello world', deliver: 'none' } }]);
  assert.ok(!spawned[0].received.some((m) => m.type === 'cue' || m.type === 'clipboard'));
});

test('agent output on the chat binding is read from chatOutput', async () => {
  const { svc, spawned, sent } = chatHarness();
  await svc.reconcile(cfg(CHAT_DESK));
  spawned[0].say({ type: 'clip', id: 5, binding: 'chat', mode: 'hold', pcm: pcm(100) });
  await tick(30);
  assert.deepEqual(sent.map((s) => s.text), ['hello world']);
  assert.deepEqual(spawned[0].received.find((m) => m.type === 'result'), { type: 'result', id: 5, text: 'hello world', deliver: 'none' });
});

test('a send that rejects: fail cue and the text on the clipboard, never dropped', async () => {
  const warned = [];
  const { svc, spawned } = chatHarness({ sendFails: 'Unknown workspace: fw-gone', logger: { log() {}, warn: (m) => warned.push(m) } });
  await svc.reconcile(cfg(CHAT_DESK));
  spawned[0].say({ type: 'clip', id: 6, binding: 'chat', mode: 'hold', pcm: pcm(100) });
  await tick(30);
  assert.deepEqual(spawned[0].received.slice(-3), [
    { type: 'result', id: 6, text: 'hello world', deliver: 'none' },
    { type: 'clipboard', text: 'hello world' },
    { type: 'cue', which: 'fail' },
  ]);
  assert.ok(warned.some((m) => /fw-gone/.test(m)), warned.join('\n'));
});

test("agent output with no chat wired fails loudly the same way", async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg({ ...DESK, output: 'agent' }));
  spawned[0].say({ type: 'clip', id: 7, binding: 'dictate', mode: 'hold', pcm: pcm(100) });
  await tick(30);
  assert.deepEqual(spawned[0].received.slice(-2), [{ type: 'clipboard', text: 'hello world' }, { type: 'cue', which: 'fail' }]);
});

test('speak / stopSpeaking go to the helper; its speech_stopped silences the chat', async () => {
  const { svc, spawned, silenced } = chatHarness();
  await svc.reconcile(cfg(CHAT_DESK));
  const audio = Buffer.from([1, 2, 3, 4]);
  svc.speak(audio, 24000);
  svc.stopSpeaking();
  await tick();
  assert.deepEqual(spawned[0].received.slice(-2), [
    { type: 'speak', pcm: audio.toString('base64'), rate: 24000 },
    { type: 'speak_stop' },
  ]);
  spawned[0].say({ type: 'speech_stopped', reason: 'hotkey' });
  await tick();
  assert.equal(silenced(), 1);
});

test('a chat binding in endword mode decides its own pause', async () => {
  const { svc, spawned } = chatHarness({
    sttService: { transcribe: async () => ({ text: 'ask the agent, over to you.' }) },
    readEndpoint: () => ({ phrases: ['over to you'], threshold: 0.5 }),
  });
  await svc.reconcile(cfg({ ...CHAT_DESK, enabled: false, chatStop: 'endword' }));
  spawned[0].say({ type: 'status', state: 'recording' });
  spawned[0].say({ type: 'audio', id: 9, pcm: pcm(500), ms: 500 });
  spawned[0].say({ type: 'pause', id: 9, silentMs: 600, speechMs: 500 });
  await tick(30);
  assert.deepEqual(spawned[0].received.at(-1), { type: 'stop', id: 9 });
});

// -- live preview: a composer capture streams through the worker's live stream --
// (docs/plans/2026-10-29-live-preview-everywhere.md, Part 2, option R1)

/** An STTService stand-in with the live-stream surface, mirroring its owner rules. */
function streamingStt({ owner = null, canStream = true, transcribe } = {}) {
  const s = {
    canStream,
    owner,
    fed: [],
    resets: [],
    registered: [],
    unregistered: [],
    handlers: new Map(),
    transcribe: transcribe || (async () => ({ text: 'hello\nworld' })),
    liveStreamOwner: () => s.owner,
    registerStream: (id, h) => { s.handlers.set(id, h); s.registered.push(id); },
    unregisterStream: (id) => { s.handlers.delete(id); s.unregistered.push(id); if (s.owner === id) s.owner = null; },
    streamFeed: async (id, buf, n) => { s.fed.push({ id, bytes: buf.length, n }); s.owner = id; },
    streamReset: (id) => { s.resets.push(id); if (s.owner === id) s.owner = null; },
    streamFinalize: () => { throw new Error('desk dictation must never finalize the live stream'); },
    /** The worker sends a partial for the stream it holds. */
    partial: (committed, tentative) => { const h = s.handlers.get(s.owner); if (h) h.onPartial({ id: s.owner, type: 'partial', committed, tentative }); },
  };
  return s;
}

async function liveHarness(desk, sttOpts = {}) {
  const stt = streamingStt(sttOpts);
  const h = harness({ sttService: stt, deliveryUnclaimedMs: 10_000 });
  await h.svc.reconcile(cfg(desk));
  const child = h.spawned[0];
  child.say({ type: 'status', state: 'recording' });
  return { ...h, stt, child };
}

const audioMsg = (id, binding = 'dictate', mode = 'hold') => ({ type: 'audio', id, binding, mode, pcm: pcm(200), ms: 200 });

test('live: a composer binding is armed with stream true; a paste one carries no stream flag', async () => {
  const { svc, spawned } = harness();
  await svc.reconcile(cfg({ ...DESK, output: 'composer_send', headsetEnabled: true, headsetOutput: 'paste' }));
  await tick();
  assert.deepEqual(spawned[0].received.at(-1).bindings.map((b) => [b.id, b.stream]), [['dictate', true], ['headset', undefined]]);
});

test('live: a held composer capture is fed to the live stream and its words become status.partial', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' });
  assert.equal(svc.status().partial, null, 'nothing before the first words');
  child.say(audioMsg(1));
  await tick();
  assert.equal(stt.fed.length, 1);
  assert.equal(stt.fed[0].bytes, 200 * 32);
  assert.equal(stt.fed[0].n, 200 * 16);
  assert.deepEqual(stt.registered, [stt.fed[0].id]);
  assert.equal(svc.status().partial, null, 'fed, but no words yet');
  const pushes = [];
  svc.events.on('change', () => pushes.push(svc.status().partial));
  // The engine's pieces carry their own spacing: concatenated, the one rule the
  // composer mic's partials use too (stt-service#partialText).
  stt.partial('hello', ' wor');
  assert.deepEqual(svc.status().partial, { text: 'hello wor', sends: false });
  assert.deepEqual(pushes, [{ text: 'hello wor', sends: false }], 'pushed on the existing status topic');
  stt.partial('hel', 'lo');
  assert.deepEqual(svc.status().partial, { text: 'hello', sends: false }, 'a word split mid-token is not broken apart');
  stt.partial('', '  ');
  assert.equal(svc.status().partial, null, 'blank words are no preview');
  child.say(audioMsg(1));
  await tick();
  assert.equal(stt.fed.length, 2);
  assert.equal(stt.fed[1].id, stt.fed[0].id, 'one stream id for the whole capture');
  svc.stop();
});

test('live: composer_send previews with sends true', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer_send' });
  child.say(audioMsg(1));
  await tick();
  stt.partial('send this', '');
  assert.deepEqual(svc.status().partial, { text: 'send this', sends: true });
  svc.stop();
});

test('live: paste and agent outputs never touch the live stream', async () => {
  for (const output of ['paste', 'paste_enter', 'agent']) {
    const { svc, stt, child } = await liveHarness({ ...DESK, output });
    child.say(audioMsg(1));
    await tick();
    assert.deepEqual([stt.fed, stt.registered, stt.resets], [[], [], []], output);
    assert.equal(svc.status().partial, null, output);
    svc.stop();
  }
});

test('live: a worker without a streaming model gets no feed', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' }, { canStream: false });
  child.say(audioMsg(1));
  await tick();
  assert.deepEqual([stt.fed, stt.registered], [[], []]);
  svc.stop();
});

test('live: never taken while another session holds the stream, and not later in the same capture', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' }, { owner: 'conn-voice' });
  child.say(audioMsg(1));
  await tick();
  stt.owner = null; // the voice chat finalized mid-capture
  child.say(audioMsg(1));
  await tick();
  assert.deepEqual([stt.fed, stt.registered, stt.resets], [[], [], []]);
  assert.equal(svc.status().partial, null);
  svc.stop();
});

test('live: preempted mid-capture -> stop feeding for good, clear the partial, never reset the new owner', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' });
  child.say(audioMsg(1));
  await tick();
  const deskId = stt.fed[0].id;
  stt.partial('hello', '');
  assert.equal(svc.status().partial.text, 'hello');
  stt.owner = 'conn-voice'; // a voice chat fed: the worker gave it the stream
  child.say(audioMsg(1));
  await tick();
  assert.equal(stt.fed.length, 1, 'no feed after the preemption');
  assert.equal(svc.status().partial, null);
  assert.deepEqual(stt.resets, [], "the voice chat's stream is not reset");
  assert.ok(stt.unregistered.includes(deskId));
  stt.owner = null;
  child.say(audioMsg(1));
  await tick();
  assert.equal(stt.fed.length, 1, 'no re-take in the same capture');
  child.say({ type: 'status', state: 'armed' });
  await tick();
  assert.deepEqual(stt.resets, [], 'the capture end resets nothing it no longer owns');
  svc.stop();
});

test('live: an error from an EARLIER capture stream does not stop the next capture preview', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' });
  child.say(audioMsg(1));
  await tick();
  const firstId = stt.fed[0].id;
  const stale = stt.handlers.get(firstId);
  child.say({ type: 'clip', id: 1, binding: 'dictate', mode: 'hold', pcm: pcm(400) });
  child.say({ type: 'status', state: 'processing' });
  await tick();
  child.say(audioMsg(2));
  await tick();
  const secondId = stt.fed.at(-1).id;
  assert.notEqual(secondId, firstId, 'a new capture takes a new stream id');
  stt.partial('next', ' words');
  assert.deepEqual(svc.status().partial, { text: 'next words', sends: false });
  stale.onError(new Error('late worker error for the old stream'));
  assert.deepEqual(svc.status().partial, { text: 'next words', sends: false }, 'the live capture keeps its preview');
  assert.ok(!stt.resets.includes(secondId), 'and its stream');
  svc.stop();
});

test('live: the partial survives the release and clears no later than the delivery is published', async () => {
  let finish;
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' }, {
    transcribe: () => new Promise((r) => { finish = r; }),
  });
  child.say(audioMsg(1));
  await tick();
  const deskId = stt.fed[0].id;
  const late = stt.handlers.get(deskId);
  stt.partial('hello', ' world');
  let partialAtDelivery = 'unset';
  svc.events.on('delivery', () => { partialAtDelivery = svc.status().partial; });
  child.say({ type: 'clip', id: 1, binding: 'dictate', mode: 'hold', pcm: pcm(400) });
  child.say({ type: 'status', state: 'processing' });
  await tick();
  assert.deepEqual(stt.resets, [deskId], 'the stream is released at the release, still owned');
  assert.ok(stt.unregistered.includes(deskId));
  assert.deepEqual(svc.status().partial, { text: 'hello world', sends: false }, 'visible while the final decodes');
  late.onPartial({ id: deskId, type: 'partial', committed: 'late', tentative: '' });
  assert.equal(svc.status().partial.text, 'hello world', 'a partial arriving after the release is ignored');
  finish({ text: 'hello world' });
  await tick();
  assert.equal(partialAtDelivery, null);
  assert.equal(svc.status().partial, null);
  assert.deepEqual(svc.deliveries().pending.map((d) => d.text), ['hello world'], 'the final is still the batch decode');
  svc.stop();
});

test('live: a failed decode clears the partial before the error result', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' }, { transcribe: async () => ({ text: ' ' }) });
  child.say(audioMsg(1));
  await tick();
  stt.partial('hello', '');
  let partialAtResult = 'unset';
  const origWrite = child.stdin.write.bind(child.stdin);
  child.stdin.write = (line, ...rest) => { if (String(line).includes('"result"')) partialAtResult = svc.status().partial; return origWrite(line, ...rest); };
  child.say({ type: 'clip', id: 1, binding: 'dictate', mode: 'hold', pcm: pcm(400) });
  await tick(30);
  assert.equal(partialAtResult, null);
  assert.match(child.received.at(-1).error, /nothing was recognised/);
  svc.stop();
});

test('live: a cancelled capture (mistouch, no clip) clears the partial and releases the stream', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' });
  child.say(audioMsg(1));
  await tick();
  const deskId = stt.fed[0].id;
  stt.partial('hel', '');
  child.say({ type: 'status', state: 'armed' });
  await tick();
  assert.equal(svc.status().partial, null);
  assert.deepEqual(stt.resets, [deskId]);
  assert.ok(stt.unregistered.includes(deskId));
  svc.stop();
});

test('live: the helper exiting mid-capture clears the partial and releases the stream', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' });
  child.say(audioMsg(1));
  await tick();
  const deskId = stt.fed[0].id;
  stt.partial('hel', '');
  child.emit('exit', 1);
  await tick();
  assert.equal(svc.status().partial, null);
  assert.deepEqual(stt.resets, [deskId]);
  svc.stop();
});

test('live: each capture takes a fresh stream id', async () => {
  const { svc, stt, child } = await liveHarness({ ...DESK, output: 'composer' });
  child.say(audioMsg(1));
  await tick();
  child.say({ type: 'status', state: 'armed' });
  child.say({ type: 'status', state: 'recording' });
  child.say(audioMsg(2));
  await tick();
  assert.equal(stt.fed.length, 2);
  assert.notEqual(stt.fed[0].id, stt.fed[1].id);
  svc.stop();
});
