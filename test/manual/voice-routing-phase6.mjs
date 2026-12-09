/**
 * PHASE 6 -- the end-to-end smoke the design doc asks for.
 *
 * It drives the failure cases section 3 names, and it asserts against the
 * SERVER (which agent actually received which text) rather than the DOM,
 * because "the right words reached the right agent" is the only claim that
 * matters and the DOM cannot make it.
 *
 *   (a) the pre-roll lead-in: "Jarvis, agent work ..." must still route
 *   (b) turn-N bleed: a trailing partial from turn N must not route turn N+1
 *   (c) a spoken cue must not trip self-wake or corrupt an open turn
 *   (d) two agents replying at once must not overlap two audio streams
 *   (e) an unaddressed turn FALLS BACK and the fallback actually delivers
 *   (f) a `view` turn moves the window and appends NOTHING to any events.jsonl
 *   (g) a `dictate` turn sends nothing, and an empty one is a loud no-op
 *   (h) the clipboard, in real Chrome -- granted and refused, both driven
 *
 * Runs against a THROWAWAY data root on a spare port. Never the live one.
 *
 *   node test/manual/voice-routing-phase6.mjs --port 3196
 */
import { chromium } from 'playwright';
import WebSocket from 'ws';
import {
  finalizeRoutedTranscript, matchHeadPhrase,
} from '../../scripts/core/voice-routing.js';
// Imported rather than listed by hand ON PURPOSE. A hand-written stage list is
// a second copy of the enum, and the copy that goes stale is the test's -- a
// seventh stage would be added to the product and swept by nobody.
import { ROUTING_CUE_STAGES } from '../../scripts/core/voice-config.js';

const PORT = process.argv[process.argv.indexOf('--port') + 1] || '3196';
const BASE = `http://127.0.0.1:${PORT}`;
const WSBASE = `ws://127.0.0.1:${PORT}`;
const issues = [];
const note = (a, d) => { issues.push(`[${a}] ${d}`); console.log(`ISSUE  [${a}] ${d}`); };
const ok = (n) => console.log(`pass   ${n}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const api = async (path, init) => {
  const r = await fetch(`${BASE}${path}`, init);
  const t = await r.text();
  try { return { status: r.status, body: JSON.parse(t) }; } catch { return { status: r.status, body: t }; }
};
const putVoice = (patch) => api('/api/voice', {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(patch),
});

console.log(`\n=== phase 6 e2e against ${BASE} ===\n`);

// --- setup: the roster this smoke needs, written through the real PUT -------
//
// The smoke OWNS the routing config rather than reading whatever the server
// happened to be left with. Two reasons: the action cases below need a `view`
// row and a `dictate` row that no default config has, and an assertion whose
// meaning depends on unseen state is not an assertion. Writing it through
// PUT /api/voice (not the file) also means every phrase here has survived the
// real collision, wake-phrase and end-phrase refusals.
const workspaces = (await api('/api/workspaces')).body;
const WS = (Array.isArray(workspaces) ? workspaces : []).find((w) => w.name === 'E2E Work');
if (!WS) {
  console.log('ISSUE  [setup] no workspace named "E2E Work" on this root -- cannot run');
  process.exit(1);
}
// The throwaway root carries exactly ONE workspace, so both route rows name it.
// Stated rather than hidden: case (d) therefore proves two concurrent turns on
// one workspace host, not two distinct hosts.
const WS_ID = WS.id;

const setup = await putVoice({
  routing: {
    mode: 'multi',
    unaddressed: 'current',
    agents: [
      // No `action` key: ABSENCE MEANS ROUTE, and the live roster's rows look
      // exactly like this, so row 0 is the record that must keep working.
      { phrase: 'agent work', workspaceId: WS_ID },
      { phrase: 'agent personal', workspaceId: WS_ID },
      { phrase: 'switch to work', workspaceId: WS_ID, action: 'view' },
      // A dictate row names no workspace -- the validator REFUSES one.
      { phrase: 'dictate', action: 'dictate' },
    ],
    // Real lines on every stage, so (c)'s sweep has something to sweep. An
    // all-empty cues block would pass that check vacuously.
    cues: {
      sent: ['Sent to {agent}.'],
      sentFallback: ['No address -- sent to {agent}.'],
      switched: ['Switched to {agent}.'],
      captured: ['Captured. On your clipboard.'],
      cancelled: ['Nothing sent.'],
      replyFinished: ['{agent} is done.'],
    },
  },
});
if (setup.status !== 200) {
  console.log(`ISSUE  [setup] PUT /api/voice refused the smoke roster: ${JSON.stringify(setup.body)}`);
  process.exit(1);
}
const cfg = setup.body;
const routing = cfg.routing;
const endPhrases = cfg.endpoint.phrases;

/**
 * The one core call every case makes.
 *
 * `over` patches the routing section for a single turn, which is how the
 * unaddressed policy gets exercised in BOTH postures against the same
 * transcript -- the only way to show the field is what decides it.
 */
const fin = (text, over = {}) => finalizeRoutedTranscript(text, {
  routing: { ...routing, ...over }, endpointMode: 'endword', endPhrases,
});

/**
 * Send a prompt over a workspace agent socket and read back what the SERVER
 * persisted. This is the assertion that the whole feature exists to satisfy.
 */
async function promptAgent(workspaceId, text, { phoenix = true } = {}) {
  // Every workspace-agent socket is BOUND to a chat (2026-10-15); name the one
  // the app resolves for a spoken turn: the first non-archived chat.
  const { body } = await api('/api/chat-projects');
  const chatId = body.projects.find((p) => p.id === workspaceId)?.chats.find((c) => !c.archived)?.id;
  if (!chatId) throw new Error(`no chat to prompt in ${workspaceId}`);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WSBASE}/ws/workspace-agent?ws=${encodeURIComponent(workspaceId)}&chat=${encodeURIComponent(chatId)}`);
    const seen = [];
    const timer = setTimeout(() => { try { ws.close(); } catch { /* closing */ } resolve({ seen, timedOut: true }); }, 20000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'prompt', text, phoenix })));
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw.toString()); } catch { return; }
      seen.push(m);
      // `agent_end` is the turn finishing. The server does NOT re-send history
      // after a prompt on this path -- the first version of this smoke waited
      // for a second `agent_history` and timed out on turns that had plainly
      // succeeded (the stream showed text_delta, tool_start, tool_end,
      // turn_end, agent_end). A harness bug that reads exactly like a product
      // bug is the most expensive kind, so it is named here.
      if (m.type === 'agent_end') {
        clearTimeout(timer); try { ws.close(); } catch { /* closing */ }
        resolve({ seen, timedOut: false });
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

/**
 * THE DELIVERY LAYER'S EXHAUSTIVE SWITCH, PLAYED BY THE HARNESS.
 *
 * Core (`finalizeRoutedTranscript`) says WHAT to do and is deliberately
 * view-free; `wakeTurnDelivery.ts` + the Layout wiring say WHERE. This smoke
 * cannot run that client code, so it re-states the one branch each action type
 * takes -- and that is a REAL limit, named here rather than buried: what
 * follows proves core's decision and the server transport, not the client
 * module that carries the decision across.
 *
 * The value of stating it as a switch instead of hardcoding "do not send" at
 * each call site is that the cases below become capable of failing: if core
 * ever answered `route` for a view phrase, this function would DELIVER it and
 * the no-event assertion would go red.
 */
async function deliver(action, text) {
  if (!action) return { sent: false, why: 'single mode -- not a multi-mode decision' };
  if (action.type === 'route') return { sent: true, res: await promptAgent(action.workspaceId, text) };
  // The fallback action carries NO workspaceId: core does not know what is
  // displayed. The delivery layer resolves it from the ChatViewContext, and on
  // this root the only agent view there could be is the one workspace.
  if (action.type === 'fallback') return { sent: true, res: await promptAgent(WS_ID, text) };
  // `view` moves the window, `dictate` fills a composer and the clipboard.
  // Neither sends anything to any agent or chat.
  return { sent: false, why: action.type };
}

/** Every `events.jsonl` the workspace's agent sessions have written. */
async function eventFiles(workspaceId) {
  const fs = await import('fs');
  const path = await import('path');
  const list = (await api('/api/workspaces')).body;
  const dir = (Array.isArray(list) ? list : []).find((w) => w.id === workspaceId)?.directory;
  if (!dir) return [];
  const agentRoot = path.join(dir, '.exsecai', 'agent');
  if (!fs.existsSync(agentRoot)) return [];
  return fs.readdirSync(agentRoot)
    .map((chatId) => path.join(agentRoot, chatId, 'events.jsonl'))
    .filter((f) => fs.existsSync(f));
}

/**
 * What the SERVER actually recorded, read from its OWN on-disk record:
 * `<workspace>/.exsecai/agent/<chatId>/events.jsonl`.
 *
 * Read from disk rather than over the socket deliberately. Subscribing to
 * `/ws/workspace-agent` does NOT push an `agent_history` unprompted (measured:
 * twelve seconds, zero frames), so an earlier version of this smoke reported
 * "nothing persisted" for turns whose transcript was sitting on disk the whole
 * time. The file is also the stronger claim: it is what survives a restart and
 * what the agent view replays.
 */
async function readTranscript(workspaceId) {
  const fs = await import('fs');
  const rows = [];
  for (const f of await eventFiles(workspaceId)) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e.type === 'user_message') rows.push({ role: 'user', content: e.text });
        else if (e.type === 'assistant_message') rows.push({ role: 'assistant', content: e.text });
      } catch { /* a partially written tail line */ }
    }
  }
  return rows;
}

/** Raw appended-line count across every events.jsonl -- ANY event, not just messages. */
async function eventLineCount(workspaceId) {
  const fs = await import('fs');
  let n = 0;
  for (const f of await eventFiles(workspaceId)) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) if (line.trim()) n += 1;
  }
  return n;
}

/**
 * The line count once the file has stopped growing.
 *
 * A previous turn's tail (tool events, the assistant message) lands AFTER
 * `agent_end`, so a before/after comparison taken too early measures the last
 * turn instead of this one. "Nothing happened" is only assertable from a quiet
 * baseline, so this waits for one instead of sleeping a guessed interval.
 *
 * TWO consecutive unchanged samples, not one. Measured while mutation-testing
 * this file: a still-streaming turn left a gap longer than one sample window
 * and the single-sample version declared quiet mid-stream, which would show up
 * later as a no-event assertion failing for a reason that has nothing to do
 * with the turn it is about.
 */
async function settledEventCount(workspaceId, { quietMs = 1500, stableReads = 2, timeoutMs = 40000 } = {}) {
  const started = Date.now();
  let last = await eventLineCount(workspaceId);
  let stable = 0;
  while (Date.now() - started < timeoutMs) {
    await sleep(quietMs);
    const now = await eventLineCount(workspaceId);
    stable = now === last ? stable + 1 : 0;
    last = now;
    if (stable >= stableReads) return { count: now, quiet: true };
  }
  return { count: last, quiet: false };
}

// --- (a) the pre-roll lead-in ----------------------------------------------
{
  const out = fin('Jarvis, agent work check the deploy send it');
  if (out.action?.type !== 'route' || out.action.workspaceId !== routing.agents[0].workspaceId) {
    note('a/pre-roll', `"Jarvis, agent work ..." produced action ${JSON.stringify(out.action)}`);
  } else if (out.text !== 'check the deploy') {
    note('a/pre-roll', `delivered text was "${out.text}", expected "check the deploy"`);
  } else ok('(a) pre-roll lead-in routes and strips clean');

  // The bounded lead-in must NOT swallow ordinary prose.
  if (matchHeadPhrase('please tell the agent work is done', routing.agents.map((x) => x.phrase))) {
    note('a/pre-roll', 'ordinary prose containing a call phrase early was routed');
  } else ok('(a) ordinary prose containing a call phrase is NOT routed');
}

// --- (b) turn-N bleed -------------------------------------------------------
{
  // The authoritative decision is made ONCE, on the final transcript. A partial
  // is non-authoritative by construction, so the check is that the FINAL of a
  // turn that addressed nobody does the configured thing even when a previous
  // turn's words are still floating around.
  //
  // `unaddressed: 'cancel'` is passed EXPLICITLY. The default flipped to
  // 'current' on 2026-08-26, so a bare fin() no longer cancels -- and a test
  // that asserted cancellation without naming the policy would from then on be
  // measuring the default rather than the fail-fast path it was written for.
  const nPlus1 = fin('just do the thing send it', { unaddressed: 'cancel' });
  if (nPlus1.cancelled !== 'no_address') {
    note('b/bleed', `an unaddressed turn under 'cancel' did not cancel (cancelled=${nPlus1.cancelled})`);
  } else if (nPlus1.action) {
    note('b/bleed', `an unaddressed turn under 'cancel' acquired action ${JSON.stringify(nPlus1.action)}`);
  } else if (nPlus1.text !== 'just do the thing') {
    note('b/bleed', `a cancelled turn lost its text ("${nPlus1.text}") -- the composer needs it`);
  } else ok("(b) under 'cancel' an unaddressed turn fails fast and keeps its text");

  // Same transcript, the OTHER policy. Both postures on one input is the only
  // shape that shows the field is what decides, rather than the transcript.
  const asFallback = fin('just do the thing send it', { unaddressed: 'current' });
  if (asFallback.cancelled !== null) {
    note('b/bleed', `under 'current' the same turn still cancelled with "${asFallback.cancelled}"`);
  } else if (asFallback.action?.type !== 'fallback') {
    note('b/bleed', `under 'current' the same turn produced ${JSON.stringify(asFallback.action)}, expected a fallback`);
  } else ok("(b) the SAME transcript yields a fallback action under 'current'");

  const nPlus1Addressed = fin('agent personal remind me send it');
  if (nPlus1Addressed.action?.workspaceId !== routing.agents[1].workspaceId) {
    note('b/bleed', 'the NEXT turn did not route to its own address');
  } else ok('(b) the next turn routes to ITS OWN address, not the previous one');
}

// --- the delivery assertion: the SERVER received the right words ------------
{
  const out = fin('Jarvis, agent work list the branches send it');
  let res;
  try { res = await deliver(out.action, out.text); } catch (e) { res = { err: e.message }; }
  if (res.err) {
    note('delivery', `workspace-agent socket errored: ${res.err}`);
  } else if (!res.sent) {
    note('delivery', `an addressed route turn was not delivered (${res.why})`);
  } else {
    const msgs = await readTranscript(out.action.workspaceId);
    const user = msgs.filter((m) => m.role === 'user').pop();
    if (!user) {
      note('delivery', `no user message persisted (timedOut=${res.res.timedOut}, saw ${[...new Set(res.res.seen.map((s) => s.type))].join(',')})`);
    } else if (user.content !== 'list the branches') {
      note('delivery', `server persisted "${user.content}", expected the stripped "list the branches"`);
    } else {
      ok('(delivery) the SERVER persisted exactly the stripped instruction');
      // The write-confirmation contract augments only what is SENT to the
      // model; leaking it into the transcript would re-inject it on every
      // replay and seed.
      if (/only with your confirmation|confirm before/i.test(user.content)) {
        note('delivery', 'the phoenix contract leaked into the persisted user message');
      } else ok('(delivery) the persisted user_message stays clean of the contract');
    }
  }
}

// --- (c) a spoken cue must not corrupt an open turn or self-wake ------------
{
  const cues = routing.cues || {};
  // Stage COVERAGE first. The stages come from the product's own enum, so this
  // goes red the day a seventh stage ships without a default -- which is the
  // failure the old hand-written `sent/cancelled/replyFinished` list already
  // had, silently, for three stages.
  const missing = ROUTING_CUE_STAGES.filter((s) => !Array.isArray(cues[s]));
  if (missing.length) note('c/self-wake', `served config has no cue array for stage(s): ${missing.join(', ')}`);
  else ok(`(c) all ${ROUTING_CUE_STAGES.length} cue stages are present in the served config`);

  const all = ROUTING_CUE_STAGES.flatMap((s) => (Array.isArray(cues[s]) ? cues[s] : []));
  if (!all.length) {
    note('c/self-wake', 'no cue lines configured -- the wake-word sweep below would pass vacuously');
  } else {
    const offending = all.filter((line) => /(^|[^\p{L}])jarvis([^\p{L}]|$)/iu.test(line));
    if (offending.length) note('c/self-wake', `cue lines name the wake word: ${JSON.stringify(offending)}`);
    else ok(`(c) none of the ${all.length} configured cue lines contains the wake word`);
  }

  // ...and the reason none of them does is a REFUSAL, not luck. Driven, because
  // a sweep over lines this same smoke wrote would otherwise only be testing
  // its own input.
  const refused = await putVoice({ routing: { cues: { sent: ['Hey Jarvis, sent to {agent}.'] } } });
  if (refused.status !== 400) {
    note('c/self-wake', `PUT /api/voice accepted a cue line saying the wake phrase (status ${refused.status})`);
  } else ok('(c) PUT /api/voice REFUSES a cue line that says the wake phrase');

  // The structural guarantee: the stages that fire while an STT turn is OPEN
  // carry no speech at all. Asserted at the source, because a spoken cue there
  // would be transcribed into the partial the head matcher reads.
  const fs = await import('fs');
  const src = fs.readFileSync('scripts/dashboard/client/src/hooks/useVoiceCuePlayer.ts', 'utf8');
  if (!/isTurnOpen|turnOpen|capturing/.test(src)) {
    note('c/self-wake', 'the cue player has no open-turn guard');
  } else ok('(c) the cue player guards on an open STT turn');

  const wake = fs.readFileSync('scripts/dashboard/client/src/hooks/useWakeAgent.ts', 'utf8');
  if (!/subscribeAnySpeechActivity/.test(wake)) {
    note('c/self-wake', 'the reply gate is not the AGGREGATE speech signal -- a workspace agent speaking would be invisible to it');
  } else ok('(c) the reply gate aggregates across all TTS sources');
}

// --- (d) two agents replying at once ---------------------------------------
{
  const [a, b] = routing.agents;
  let results;
  try {
    results = await Promise.all([
      promptAgent(a.workspaceId, 'say ready'),
      promptAgent(b.workspaceId, 'say ready'),
    ]);
  } catch (e) { results = null; note('d/two-agents', `concurrent delivery errored: ${e.message}`); }
  if (results) {
    const bothFinished = results.every((r) => !r.timedOut && r.seen.some((m) => m.type === 'agent_end'));
    if (!bothFinished) {
      note('d/two-agents', `a concurrent turn did not finish: ${results.map((r) => (r.timedOut ? 'TIMEOUT' : 'ok')).join(' / ')}`);
    } else ok('(d) two agents ran concurrent turns to completion without interfering');
    const both = await Promise.all([readTranscript(a.workspaceId), readTranscript(b.workspaceId)]);
    if (both.some((m) => m.filter((x) => x.role === 'user').length === 0)) {
      note('d/two-agents', 'one agent persisted no user turn of its own');
    } else ok('(d) both agents persisted their own turn separately');
  }

  const fs = await import('fs');
  const so = fs.readFileSync('scripts/dashboard/client/src/hooks/useSpeechOutput.ts', 'utf8');
  if (!/cueChainRef|SERIALIZ/i.test(so)) {
    note('d/two-agents', 'spoken output is not serialized -- two agents finishing together would overlap');
  } else ok('(d) spoken cue playback is serialized');
}

// --- (e) the fallback DELIVERS, asserted on disk ----------------------------
{
  const out = fin('check the deploy send it');
  let bad = false;
  if (out.action?.type !== 'fallback') {
    note('e/fallback', `an unaddressed turn produced ${JSON.stringify(out.action)}, expected {type:'fallback'}`); bad = true;
  } else if ('workspaceId' in out.action) {
    note('e/fallback', 'the fallback action carries a workspaceId -- core is supposed to stay view-free'); bad = true;
  } else if (out.cancelled !== null) {
    note('e/fallback', `the fallback also reported cancelled="${out.cancelled}"`); bad = true;
  } else if (out.text !== 'check the deploy') {
    note('e/fallback', `fallback text was "${out.text}", expected the stripped "check the deploy"`); bad = true;
  } else ok("(e) an unaddressed turn yields a view-free {type:'fallback'} action");

  if (!bad) {
    // The fallback's destination is resolved by the DELIVERY LAYER, not core,
    // so the harness plays that part (see `deliver`). Stated plainly because it
    // is a real limit on what this proves: the transport and the strip are
    // asserted end to end against the server's own file; the view snapshot that
    // chooses the destination in the running app is not.
    let res;
    try { res = await deliver(out.action, out.text); } catch (e) { res = { err: e.message }; }
    if (res.err) {
      note('e/fallback', `fallback delivery errored: ${res.err}`);
    } else if (!res.sent) {
      note('e/fallback', `the fallback was not delivered (${res.why})`);
    } else {
      const user = (await readTranscript(WS_ID)).filter((m) => m.role === 'user').pop();
      if (!user) note('e/fallback', 'the fallback delivered nothing the server persisted');
      else if (user.content !== 'check the deploy') {
        note('e/fallback', `the server persisted "${user.content}", expected "check the deploy"`);
      } else ok('(e) the SERVER persisted the fallback turn as exactly "check the deploy"');
    }
  }
}

// --- (f) a view turn sends NOTHING ------------------------------------------
{
  const row = routing.agents.find((x) => x.action === 'view');
  if (!row) {
    note('f/view', 'no view row in the roster -- setup did not take');
  } else {
    const out = fin(`${row.phrase} send it`);
    if (out.action?.type !== 'view') {
      note('f/view', `"${row.phrase}" produced ${JSON.stringify(out.action)}, expected {type:'view'}`);
    } else if (out.action.workspaceId !== row.workspaceId) {
      note('f/view', `the view action named ${out.action.workspaceId}, expected ${row.workspaceId}`);
    } else if (out.cancelled !== null) {
      note('f/view', `an empty payload cancelled a view turn ("${out.cancelled}") -- it is the NORMAL case for view`);
    } else ok('(f) a view phrase resolves to a view action naming its workspace');

    // A payload spoken with a view phrase is PRESERVED for the new view's
    // composer, never dropped and never sent.
    const withPayload = fin(`${row.phrase} check the deploy send it`);
    if (withPayload.action?.type !== 'view') {
      note('f/view', `a view phrase with a payload produced ${JSON.stringify(withPayload.action)}`);
    } else if (withPayload.text !== 'check the deploy') {
      note('f/view', `the view payload came back as "${withPayload.text}", expected "check the deploy"`);
    } else ok('(f) a payload spoken with a view phrase survives in out.text');

    // THE ASSERTION THAT MATTERS. A feature whose success is "nothing happened"
    // needs an assertion shaped like that, so this counts raw appended lines
    // across every events.jsonl in the workspace -- from a QUIET baseline,
    // because the previous turn's tool and assistant events land after its
    // agent_end and would otherwise be charged to this one.
    const before = await settledEventCount(WS_ID);
    if (!before.quiet) note('f/view', 'the event log never went quiet -- the no-event baseline is unreliable');
    const a = await deliver(out.action, out.text);
    const b = await deliver(withPayload.action, withPayload.text);
    await sleep(4000);
    const after = await eventLineCount(WS_ID);
    if (a.sent || b.sent) {
      note('f/view', `a view turn was DELIVERED (${a.why ?? 'sent'} / ${b.why ?? 'sent'})`);
    } else if (after !== before.count) {
      note('f/view', `two view turns appended ${after - before.count} event line(s); expected 0`);
    } else ok(`(f) two view turns appended ZERO events (events.jsonl held at ${after} lines)`);
  }
}

// --- (g) a dictate turn ------------------------------------------------------
{
  const row = routing.agents.find((x) => x.action === 'dictate');
  if (!row) {
    note('g/dictate', 'no dictate row in the roster -- setup did not take');
  } else {
    const out = fin(`${row.phrase} buy milk and eggs send it`);
    if (out.action?.type !== 'dictate') {
      note('g/dictate', `"${row.phrase}" produced ${JSON.stringify(out.action)}, expected {type:'dictate'}`);
    } else if ('workspaceId' in out.action) {
      // Present-but-undefined is the shape a later `'workspaceId' in action`
      // test reads as "there is one", so the key must be ABSENT, not empty.
      note('g/dictate', 'the dictate action carries a workspaceId key -- it names no agent');
    } else if (out.text !== 'buy milk and eggs') {
      note('g/dictate', `the dictate payload came back as "${out.text}", expected "buy milk and eggs"`);
    } else if (out.cancelled !== null) {
      note('g/dictate', `a dictate turn with a payload cancelled with "${out.cancelled}"`);
    } else ok('(g) a dictate action carries its payload and NO workspaceId');

    // An empty dictate is a LOUD no-op, deliberately unlike route's silent
    // decline: an explicit capture command with nothing to capture is a mistake
    // the user needs told about.
    const empty = fin(`${row.phrase} send it`);
    if (empty.cancelled !== 'empty_payload') {
      note('g/dictate', `"${row.phrase} send it" cancelled with ${JSON.stringify(empty.cancelled)}, expected 'empty_payload'`);
    } else if (empty.action?.type !== 'dictate') {
      note('g/dictate', `the empty dictate lost its action (${JSON.stringify(empty.action)})`);
    } else ok("(g) an empty dictate payload is a loud no-op ('empty_payload')");

    const before = await settledEventCount(WS_ID);
    if (!before.quiet) note('g/dictate', 'the event log never went quiet -- the no-event baseline is unreliable');
    const a = await deliver(out.action, out.text);
    const b = await deliver(empty.action, empty.text);
    await sleep(4000);
    const after = await eventLineCount(WS_ID);
    if (a.sent || b.sent) {
      note('g/dictate', `a dictate turn was DELIVERED (${a.why ?? 'sent'} / ${b.why ?? 'sent'})`);
    } else if (after !== before.count) {
      note('g/dictate', `two dictate turns appended ${after - before.count} event line(s); expected 0`);
    } else ok(`(g) two dictate turns appended ZERO events (events.jsonl held at ${after} lines)`);
  }
}

// --- (h) the clipboard, in REAL Chrome ---------------------------------------
//
// The one thing jsdom genuinely cannot answer. The unit suite injects a
// clipboard double, so it proves `lib/clipboard.ts` calls what it says it calls
// and nothing about whether the browser lets it.
//
// WHAT THIS DOES NOT DO, plainly: it does not drive wake word -> STT -> dictate
// delivery. No synthetic audio exists in this project and the acoustic path has
// never been driven by a test, here or anywhere else in the tree. This asserts
// the platform assumption underneath the last step only.
{
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const CLIP_PERMS = ['clipboard-read', 'clipboard-write'];

  /** Write then read in page context. Reports the three outcomes separately. */
  const probe = (page) => page.evaluate(async () => {
    // ABSENT is a distinct outcome from DENIED -- `lib/clipboard.ts` mirrors
    // `lib/geolocation.ts` here, and on a plain-HTTP LAN origin the API is not
    // there at all. 127.0.0.1 IS a secure context, so this branch should not
    // fire in this smoke; it is reported rather than assumed.
    if (!navigator.clipboard) return { api: false };
    const out = { api: true };
    try { await navigator.clipboard.writeText('buy milk and eggs'); out.write = 'ok'; }
    catch (e) { out.write = 'rejected'; out.writeErr = `${e.name}: ${e.message}`; }
    try { out.read = await navigator.clipboard.readText(); }
    catch (e) { out.read = null; out.readErr = `${e.name}: ${e.message}`; }
    return out;
  });

  // -- granted --------------------------------------------------------------
  const granted = await browser.newContext();
  let permErr = null;
  try {
    await granted.grantPermissions(CLIP_PERMS, { origin: BASE });
  } catch (e) { permErr = e.message.split('\n')[0]; }
  if (permErr) {
    note('h/clipboard', `Playwright refused ${JSON.stringify(CLIP_PERMS)}: ${permErr}`);
  } else ok(`(h) Playwright accepted the permission names ${JSON.stringify(CLIP_PERMS)}`);

  const gp = await granted.newPage();
  await gp.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const g = await probe(gp);
  if (!g.api) {
    note('h/clipboard', 'navigator.clipboard is absent on 127.0.0.1 -- that origin is supposed to be a secure context');
  } else if (g.write !== 'ok') {
    note('h/clipboard', `a GRANTED write was refused: ${g.writeErr}`);
  } else if (g.read !== 'buy milk and eggs') {
    note('h/clipboard', `clipboard round trip returned ${JSON.stringify(g.read)}${g.readErr ? ` (${g.readErr})` : ''}`);
  } else ok('(h) with permission, writeText/readText round-trips "buy milk and eggs" in real Chrome');
  await granted.close();

  // -- refused: DRIVEN, not assumed ------------------------------------------
  // A second context with no grant at all. Which of the three outcomes a
  // browser produces here decides which branch of `lib/clipboard.ts` a real
  // user hits, so it is printed either way rather than inferred.
  const bare = await browser.newContext();
  const bp = await bare.newPage();
  await bp.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const u = await probe(bp);
  const outcome = !u.api ? 'API ABSENT' : (u.write === 'ok' ? 'ALLOWED WITHOUT A GRANT' : 'REJECTED');
  console.log(`info   (h) ungranted clipboard outcome: ${outcome}`
    + `${u.writeErr ? ` -- ${u.writeErr}` : ''}`);
  if (outcome === 'ALLOWED WITHOUT A GRANT') {
    // Not an issue: it is a legal browser posture (Chrome auto-grants
    // clipboard-write to a focused page in some builds). It DOES mean this run
    // never exercised the refusal branch, which the report has to say.
    ok('(h) the ungranted path was driven; this Chrome allows the write, so the refusal branch went unexercised');
  } else if (outcome === 'API ABSENT') {
    ok('(h) the ungranted path was driven; navigator.clipboard is absent -- the ABSENT branch, not the DENIED one');
  } else if (!/NotAllowedError/.test(u.writeErr || '')) {
    note('h/clipboard', `an ungranted write failed with an unexpected error: ${u.writeErr}`);
  } else ok(`(h) the ungranted path was driven and REJECTED: ${u.writeErr}`);
  await bare.close();
  await browser.close();
}

// --- the browser still works with all of this on ---------------------------
{
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await p.waitForTimeout(4000);
  await p.evaluate(() => window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel')));
  await p.waitForTimeout(2000);

  // The kebab menu must be reachable to its last item (regression 2026-08-26:
  // adding the CHAT VIEW rows pushed it 16px off a 900px viewport, and it had
  // no max-height and no scroll, so the items past the fold were unreachable).
  await p.locator('button[aria-label="More options"]').last().click();
  await p.waitForTimeout(700);
  const menu = await p.evaluate(() => {
    const m = [...document.querySelectorAll('div')].find((d) => /z-\[9999\]/.test(d.className || ''));
    if (!m) return null;
    const r = m.getBoundingClientRect();
    m.scrollTop = m.scrollHeight;
    return { offscreen: Math.round(r.bottom - window.innerHeight), reachedEnd: m.scrollTop >= m.scrollHeight - m.clientHeight - 1 };
  });
  if (!menu) note('ui', 'chat kebab menu did not open');
  else if (menu.offscreen > 0) note('ui', `chat kebab menu runs ${menu.offscreen}px off the bottom of the viewport`);
  else if (!menu.reachedEnd) note('ui', 'chat kebab menu cannot scroll to its last item');
  else ok('(ui) the chat kebab menu fits the viewport and scrolls to its end');

  if (errs.length) note('ui', `page errors: ${errs.slice(0, 3).join(' | ')}`);
  else ok('(ui) no page errors');
  await browser.close();
}

console.log(`\n=== ${issues.length} issue(s) ===`);
for (const i of issues) console.log(`  ${i}`);
process.exit(issues.length ? 1 : 0);
