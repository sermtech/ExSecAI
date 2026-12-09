/**
 * Does a plain "agent anita" still ROUTE once a longer "switch to agent
 * anita" row exists?
 *
 * matchHeadPhrase tries phrases LONGEST FIRST, so the concern is the reverse of
 * a prefix clash: the long view phrase winning a turn that only said the short
 * call phrase. It cannot, because the match is HEAD-anchored -- but that is an
 * argument, and this is the measurement.
 *
 *   node test/manual/_send-still-works-check.mjs --port 3198 --wav <dir>/send.wav \
 *     --ws-dir <workspace dir> --wsid fw-xxxx
 */
import { speak, transcriptOf, check, info, heardIn, fired, done, arg } from './_voice-acoustic-journeys.mjs';

const WAV = arg('--wav', null);
const WS_DIR = arg('--ws-dir', null);
const WSID = arg('--wsid', null);
if (!WAV || !WS_DIR || !WSID) { console.error('--wav, --ws-dir and --wsid required'); process.exit(2); }

console.log('\nSEND STILL WORKS -- plain "agent anita" with the long view row present');
const before = transcriptOf(WS_DIR).length;
const r = await speak(WAV, { settleMs: 25000 });
for (const l of heardIn(r.trace)) console.log('  trace: ' + l);
const after = transcriptOf(WS_DIR);
info(`agent rows: ${before} -> ${after.length}`);
info(`heard: ${JSON.stringify(after[after.length - 1] ?? null)}`);

check(fired(r.trace) > 0, 'wake fired');
check(new RegExp(`action=route routedTo=${WSID}`).test(r.trace),
  'the turn resolved a ROUTE (not the longer view phrase) onto the workspace');
check(after.length > before, 'the agent RECEIVED the turn');
check(!after.slice(before).some((t) => /switch to/i.test(t)),
  'no "switch to" leaked into what the model saw');
check(r.errors.length === 0, 'no page errors');

done();
