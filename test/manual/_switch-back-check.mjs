/**
 * ONE QUESTION: from a workspace agent's view, does a SECOND "switch to ..."
 * still switch?
 *
 * The owner reported that switching works from the main chat to an agent, but
 * not from that agent to anywhere else. Their trace shows "switch to anita"
 * resolving `action=view` and then eight consecutive turns resolving
 * `action=fallback` -- but every one of those eight said a phrase that is NOT
 * in the roster ("Switch to agent chat", "Switch to doctoral agent"), so they
 * cannot answer the question. This drives the same workflow with two phrases
 * that ARE in the table.
 *
 * The chain is ONE WAV because Chromium takes the fake capture file as a launch
 * flag, so one browser cannot say two different things (the journey-6 rule).
 *
 *   node test/manual/_switch-back-check.mjs --port 3198 --wav <dir>/sw.wav \
 *     --ws-dir <workspace dir> --wsid fw-xxxx
 */
import { speak, transcriptOf, check, info, heardIn, fired, done, arg } from './_voice-acoustic-journeys.mjs';

const WAV = arg('--wav', null);
const WS_DIR = arg('--ws-dir', null);
const WSID = arg('--wsid', null);
if (!WAV || !WS_DIR || !WSID) {
  console.error('--wav, --ws-dir and --wsid are all required');
  process.exit(2);
}

console.log('\nSWITCH THERE AND BACK -- "switch to anita" then "switch to main chat"');
const before = transcriptOf(WS_DIR).length;
const r = await speak(WAV, { settleMs: 52000 });
const delivered = heardIn(r.trace);
for (const l of delivered) console.log('  trace: ' + l);
const after = transcriptOf(WS_DIR);
info(`anita rows: ${before} -> ${after.length}`);

const viewLines = delivered.filter((l) => /action=view/.test(l));
const fallbackLines = delivered.filter((l) => /action=fallback/.test(l));

check(fired(r.trace) >= 2, `both utterances woke the app (fired ${fired(r.trace)}x)`);
check(new RegExp(`action=view routedTo=${WSID}`).test(r.trace),
  'turn 1 -- "switch to anita" resolved a VIEW onto the workspace');
check(/action=view routedTo=main-chat/.test(r.trace),
  'turn 2 -- "switch to main chat" FROM the agent view resolved a VIEW back to the main chat');
check(viewLines.length >= 2, `both turns were view actions (saw ${viewLines.length} view, ${fallbackLines.length} fallback)`);
check(after.length === before, 'NOTHING was sent to the agent -- a view row must never send');
check(r.errors.length === 0, 'no page errors');

done();
