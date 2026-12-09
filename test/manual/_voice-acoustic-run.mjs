/**
 * THE ACOUSTIC JOURNEYS (ten of them) -- the voice feature driven by SOUND.
 *
 * Each journey is a WAV the project's OWN kokoro TTS synthesized, resampled to
 * the 16 kHz mono the wake detector wants, and handed to Chromium as the
 * microphone. openWakeWord fires on it, the server transcribes it, the head
 * matcher reads the transcript and the delivery layer acts -- so the whole
 * chain runs as it does for a person. See `_voice-acoustic-journeys.mjs` for
 * what this does and does not prove.
 *
 * SETUP (all of it against a THROWAWAY data root):
 *   1. start a server, e.g.
 *      PORT=3198 EXSECAI_DATA_DIR=<tmp> node scripts/dashboard/server/index.js
 *   2. enable TTS:  PUT /api/voice {"output":{"enabled":true,"backend":"kokoro"}}
 *   3. create a workspace, and PUT a routing table with `"mode": "multi"` AND
 *      a route row ("agent anita"), a MAIN-CHAT route row ("agent chat" ->
 *      the `main-chat` sentinel), a view row ("switch to anita") and a
 *      "dictate" row.
 *      `mode: "multi"` IS A SETUP STEP, NOT A GIVEN: the field defaults to
 *      'single', in which the head matcher NEVER RUNS -- every turn resolves
 *      `action=null routedTo=null`, no composer, no clipboard, no action cue,
 *      and journeys 3/4/5 fail in a way that reads exactly like the product
 *      being broken (a second operator lost a full run to this on
 *      2026-08-27). The main-chat row is NOT decoration either: journey 2's
 *      `sentFallback` cue resolves `{agent}` against the DISPLAYED workspace's
 *      first roster row, and with nothing naming the main chat the lookup
 *      yields '' and the cue can only beep -- a seed defect that reads exactly
 *      like the 2026-08-27 silent-stage product defect.
 *   4. bash test/manual/_voice-acoustic-synth.sh <port> <outdir>
 *   5. node test/manual/_voice-acoustic-run.mjs --port 3198 --wavs <outdir> \
 *        --ws-dir <the workspace's directory> [--only 3]
 *
 * THREE HARNESS RULES LEARNED THE HARD WAY, recorded because each produced a
 * failure that read exactly like a product bug:
 *
 *  - ROUTING MODE DEFAULTS TO 'single' AND THE SUITE IS VACUOUS WITHOUT
 *    'multi'. A seed that PUTs roster rows but not `routing.mode` leaves the
 *    head matcher switched off entirely: journeys 3, 4 and 5 fail with
 *    `action=null routedTo=null`, no composer, no clipboard, cues never
 *    firing. Check the trace for `action=` before suspecting the product.
 *
 *  - CHROMIUM LOOPS THE FAKE CAPTURE FILE. With a short tail silence the
 *    utterance repeats inside the settle window, and journey 3 "failed"
 *    because pass 1 moved the view to anita and pass 2's mis-transcription
 *    then fell back to anita -- correct behaviour, wrong test. Every
 *    single-turn journey carries ~45 s of tail silence so exactly one pass
 *    lands, and the settle window is shorter than the file.
 *  - ASR FIDELITY IS A DIFFERENT AXIS FROM ROUTING. Parakeet heard "Click the
 *    deploy" for "Check the deploy". Assertions here test WHERE a turn went
 *    and WHETHER anything was sent; pinning an exact transcription would make
 *    them fail for a reason they are not measuring.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  speak, transcriptOf, check, info, heardIn, fired, cueFor, api, done, arg,
} from './_voice-acoustic-journeys.mjs';

/**
 * A stage that SPOKE, asserted acoustically because the owner's report was
 * "I don't hear any of the prerecorded response phrases".
 *
 * The three stages this feature added shipped with `[]` defaults, so every view,
 * dictate and no-address send beeped -- one sound for three outcomes, on a root
 * whose 112 other cue WAVs rendered fine. `cue fallback beep ... note=null` in
 * the trace is that defect exactly, and it is one line away from the healthy
 * case, so the check names which it saw rather than just failing.
 */
const spoke = (trace, stage) => {
  const c = cueFor(trace, stage);
  info(`cue[${stage}]: ${c ? c.line : 'the stage never fired'}`);
  check(c?.what === 'played', `the ${stage} cue SPOKE, rather than beeping`);
};

const WAVS = arg('--wavs', join(dirname(fileURLToPath(import.meta.url)), '_artifacts', 'voice-wavs'));
const WS_DIR = arg('--ws-dir', null);
const ONLY = arg('--only', null);

if (!WS_DIR) {
  console.error('--ws-dir <the rostered workspace directory> is required: the strongest');
  console.error("assertion here is what the SERVER wrote to that workspace's events.jsonl.");
  process.exit(2);
}

const rows = () => transcriptOf(WS_DIR);
const setPolicy = (v) => api('/api/voice', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ routing: { unaddressed: v } }),
});

async function J(n, title, fn) {
  if (ONLY && ONLY !== String(n)) return;
  console.log(`\nJOURNEY ${n} -- ${title}`);
  await fn();
}

// 1 -- the ordinary case: name an agent and it gets the words, stripped.
await J(1, 'address an agent by name', async () => {
  const before = rows().length;
  const r = await speak(`${WAVS}/j1.wav`, { settleMs: 25000 });
  for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
  const after = rows();
  check(fired(r.trace) > 0, 'the wake word fired on synthesized speech');
  check(after.length > before, 'the addressed agent RECEIVED a turn');
  check(after.slice(before).some((t) => /deploy/i.test(t)), 'it received the instruction');
  check(!after.slice(before).some((t) => /agent anita/i.test(t)),
    'the call phrase was STRIPPED before the model saw it');
  check(r.errors.length === 0, 'no page errors');
});

// 2 -- the reversal this feature shipped: an unaddressed turn is DELIVERED.
await J(2, 'forgot the name -> falls back to the chat on screen', async () => {
  const before = rows().length;
  const r = await speak(`${WAVS}/j2.wav`, { settleMs: 25000 });
  for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
  check(fired(r.trace) > 0, 'wake fired');
  check(/action=fallback|sentFallback/.test(r.trace), 'the turn resolved as a FALLBACK, not an address');
  check(rows().length === before,
    `the rostered agent got NOTHING (${before} rows, unchanged) -- the displayed chat is main`);
  // A fallback send is the one delivery the user did not ask for by name, so it
  // is the stage that must never be a bare beep.
  spoke(r.trace, 'sentFallback');
  check(r.errors.length === 0, 'no page errors');
});

// 3 -- the send that does not happen IS the feature. This is also the exact
// case that shipped broken (a bare view phrase strips to '' and was dropped by
// the capture hook's own guard); `chars=0 action=view` in the trace is the fix.
await J(3, 'switch to anita -> view moves, nothing sent', async () => {
  const before = rows().length;
  const r = await speak(`${WAVS}/j3.wav`, { settleMs: 25000 });
  for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
  check(fired(r.trace) > 0, 'wake fired');
  check(/action=view/.test(r.trace), 'the turn resolved to a VIEW action');
  check(rows().length === before,
    `NOTHING was sent (${before} rows, unchanged) -- the send that does not happen IS the feature`);
  // ...and a feature whose success is "nothing was sent" is indistinguishable
  // from a dead turn unless it SAYS so.
  spoke(r.trace, 'switched');
  check(r.errors.length === 0, 'no page errors');
});

// 4 -- the one jsdom genuinely cannot answer: a REAL system clipboard.
await J(4, 'dictate -> composer and the real clipboard', async () => {
  const before = rows().length;
  const r = await speak(`${WAVS}/j4.wav`, { settleMs: 25000 });
  for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
  check(fired(r.trace) > 0, 'wake fired');
  check(/action=dictate/.test(r.trace), 'the turn resolved to a DICTATE action');
  check(rows().length === before, 'nothing was sent to any agent');
  info(`composers: ${JSON.stringify(r.composers)}`);
  info(`clipboard: ${JSON.stringify(r.clipboard)}`);
  check(r.composers.some((c) => /milk/i.test(c)), 'the payload landed in a composer');
  // WHICH clipboard depends on routing.systemPaste, and asserting the wrong one
  // reads as a product failure when it is a configuration difference. 'off' (the
  // default) keeps the payload in the BROWSER clipboard; anything else routes it
  // to the server, which writes the WINDOWS clipboard instead -- so the in-page
  // read is correctly empty then, and the OS is the only place worth looking.
  const paste = (await api('/api/voice'))?.routing?.systemPaste ?? 'off';
  if (paste === 'off') {
    check(!!r.clipboard && /milk/i.test(r.clipboard), 'the payload reached the REAL system clipboard');
  } else {
    const os = r.osClip ?? '';
    info(`systemPaste=${paste}, so reading the WINDOWS clipboard: ${JSON.stringify(os)}`);
    check(/milk/i.test(os), 'the payload reached the WINDOWS clipboard via the server');
    check(!r.clipboard, 'and the browser clipboard was deliberately NOT written');
  }
  spoke(r.trace, 'captured');
});

// 5 -- the hazard the fallback default buys, driven rather than argued about.
await J(5, 'MISHEARD view phrase -> what actually happens', async () => {
  const before = rows().length;
  const r = await speak(`${WAVS}/j5.wav`, { settleMs: 25000 });
  for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
  const after = rows();
  info(`agent rows: ${before} -> ${after.length}`);
  const fb = /action=fallback|sentFallback/.test(r.trace);
  const vw = /action=view/.test(r.trace);
  check(fired(r.trace) > 0, 'wake fired');
  info(fb
    ? 'the mishearing REPRODUCED: resolved as a fallback, i.e. a SEND the user meant as a look'
    : vw ? 'the ASR corrected it back to the view phrase, so the hazard did not fire this run'
      : 'neither -- read the trace');
  check(fb || vw, 'the turn was resolved one way or the other, never silently dropped');
});

// 6 -- the chain, and the whole point of the view-as-fallback-destination
// design: voice moves the view, and the NEXT unaddressed turn follows it.
await J(6, 'the CHAIN: switch to anita, then an unaddressed turn follows the view', async () => {
  const before = rows().length;
  const r = await speak(`${WAVS}/j6.wav`, { settleMs: 52000 });
  for (const l of heardIn(r.trace)) console.log('  trace: ' + l);
  const after = rows();
  info(`agent rows: ${before} -> ${after.length}`);
  check(fired(r.trace) >= 2, `both utterances woke the app (fired ${fired(r.trace)}x)`);
  check(/action=view/.test(r.trace), 'the first turn moved the view');
  check(after.length > before, 'the SECOND, unaddressed turn was delivered');
  // `rows()` reads ANITA's transcript and nothing else, so a new row there IS
  // the claim. The content check is deliberately loose -- see the header.
  check(after.slice(before).some((t) => /deploy/i.test(t)),
    'and it landed on ANITA -- the fallback followed the view that voice moved');
  info(`ASR fidelity (separate axis): heard ${JSON.stringify(after[after.length - 1])}`);
});

// 7 -- the one-field way back to fail-fast.
await J(7, "policy 'cancel' -> nothing delivered, text preserved", async () => {
  await setPolicy('cancel');
  try {
    const before = rows().length;
    const r = await speak(`${WAVS}/j7.wav`, { settleMs: 25000 });
    for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
    check(fired(r.trace) > 0, 'wake fired');
    check(/CANCELLED -- no agent addressed/.test(r.trace), 'the turn was CANCELLED, not delivered');
    check(rows().length === before, 'nothing reached any agent');
    info(`composers after cancel: ${JSON.stringify(r.composers)}`);
    check(r.composers.some((c) => /time/i.test(c)), 'the discarded text was preserved into the composer');
  } finally {
    // Restore the shipped default even if an assertion threw, or every later
    // run of this file starts from a policy it did not choose.
    await setPolicy('current');
  }
});

// 8 -- dictating into the MIDDLE of what you already typed. Reuses j4's audio:
// the utterance is the same, only the composer's starting state differs.
//
// THIS IS THE JOURNEY THAT DECIDES WHETHER THE FEATURE EXISTS AT ALL. The splice
// is gated on the composer having focus, and a wake turn takes ~25 s during which
// a re-render, a cue, or the panel could plausibly take focus away -- in which
// case every real dictation would quietly take the append branch and the caret
// work would be dead code. Unit tests cannot answer that: they focus the element
// and call the appender in the same tick.
await J(8, 'dictate splices at the caret rather than appending', async () => {
  const rowsBefore = rows().length;
  const SEED = 'shopping list: and bread';
  const r = await speak(`${WAVS}/j4.wav`, {
    settleMs: 25000,
    before: async (p) => {
      // The app's OWN open-chat event, the one the workspace header fires, so
      // the panel opens and focuses its composer exactly as it does for a user.
      await p.evaluate((seed) => {
        window.dispatchEvent(new CustomEvent('exsecai:open-chat-panel', { detail: { seed } }));
      }, SEED);
      await p.waitForTimeout(1500);
      // A REAL MOUSE CLICK, not setSelectionRange. That distinction is the whole
      // point of this journey: the owner reports "insert where it is CLICKED",
      // and a programmatic caret proves the splice arithmetic while proving
      // nothing about whether a click leaves the composer focused with the caret
      // the user aimed at. Clicked a third of the way along the text.
      const box = await p.evaluate((seed) => {
        const ta = [...document.querySelectorAll('textarea')].find((t) => t.value === seed);
        if (!ta) throw new Error('the seeded composer was not found');
        const r = ta.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      }, SEED);
      await p.mouse.click(box.x + box.w * 0.28, box.y + box.h * 0.5);
      await p.waitForTimeout(400);
    },
  });
  for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
  info(`caret after the CLICK: ${r.clickCaret}`);
  info(`focus at end of turn: ${JSON.stringify(r.focus)}`);
  info(`composers: ${JSON.stringify(r.composers)}`);
  info(`clipboard: ${JSON.stringify(r.clipboard)}`);
  check(fired(r.trace) > 0, 'wake fired');
  check(/action=dictate/.test(r.trace), 'the turn resolved to a DICTATE action');
  check(rows().length === rowsBefore, 'nothing was sent to any agent');
  // FOCUS SURVIVED THE TURN. If this fails the splice is unreachable in the real
  // product however green the unit suite is, and that is the finding, not a flake.
  check(r.focus?.tag === 'textarea', `the composer still had focus (${r.focus?.tag})`);
  // Found by CONTENT, not by prefix: a real click can land mid-word (it landed at
  // 11, inside "list"), so the composer no longer starts with the seed's first
  // words. An earlier version of this assertion looked for that prefix and
  // reported four failures against a product that had behaved correctly.
  const composed = r.composers.find((c) => /milk/i.test(c)) ?? '';
  const head = SEED.slice(0, r.clickCaret);
  const tail = SEED.slice(r.clickCaret);
  // Structural, never an exact transcription: parakeet hears "by milk" for "buy
  // milk", and that is a different axis from where the words landed.
  check(/milk/i.test(composed), `the dictation reached the composer (${JSON.stringify(composed)})`);
  check(!/milk\s*$/i.test(composed),
    'it did NOT land at the end -- an append would finish with the dictation');
  // THE CARET, which is the half no jsdom test can see. A first version restored
  // it in a requestAnimationFrame; the text was right and the caret came back 41
  // of 41 instead of 31, because this path is not a React event so the frame
  // callback beat the commit. Whatever the ASR heard, the caret must sit at the
  // END OF THE DICTATED WORDS -- not at the end of the field, which is where a
  // broken restore leaves it, and not at 15, which is where no restore leaves it.
  // Derived from what the splice actually produced, so the ASR's exact wording
  // never decides the outcome: everything between the preserved head and the
  // preserved tail is what got inserted, and the caret must sit at its end.
  const mid = composed.slice(head.length, composed.length - tail.length);
  const inserted = mid.trim();
  const wantCaret = head.length + (mid.length - mid.trimStart().length) + inserted.length;
  info(`caret ${r.focus?.caret}, want ${wantCaret} (end of field is ${composed.length})`);
  check(/milk/i.test(inserted), `the dictation is what landed at the click point (${JSON.stringify(inserted)})`);
  check(r.focus?.caret === wantCaret,
    'the caret sits after the dictated words, so typing continues the phrase');
  // BOTH HALVES, because the owner's ask is "insert at cursor AND copy to the
  // clipboard" -- journey 4 proves the clipboard from an EMPTY composer, and
  // nothing proved it still happens on the splice path.
  check(!!r.clipboard && /milk/i.test(r.clipboard),
    `the same words also reached the REAL system clipboard (${JSON.stringify(r.clipboard)})`);
  // And the splice landed exactly where the CLICK put the caret, not merely
  // "somewhere in the middle".
  check(composed.startsWith(head), `text before the click point is intact (${JSON.stringify(head)})`);
  check(composed.endsWith(tail), `text after the click point is intact (${JSON.stringify(tail)})`);
});

// 9 -- a VIEW phrase spoken WITH a payload (owner case D, 2026-08-27). The
// switch runs first and the seed second, and the entering surface has NOT
// rendered at seed time -- so the payload rides ChatViewContext's pending seed
// and lands when that view's composer registers. THIS IS THE ONLY GATE THAT CAN
// PROVE IT: jsdom flushes synchronously, so any unit test that switches and
// seeds in one tick passes with and without the fix (the caret bug's shape,
// repeated). Measured live before the fix: `chars=19` delivered, kind=switched,
// correct cue, and the 19 characters reached NO composer.
await J(9, 'switch WITH a payload -> the ENTERED composer holds it, nothing sent', async () => {
  const before = rows().length;
  const r = await speak(`${WAVS}/j9.wav`, { settleMs: 25000 });
  for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
  check(fired(r.trace) > 0, 'wake fired');
  check(/action=view/.test(r.trace), 'the turn resolved to a VIEW action');
  check(rows().length === before,
    `NOTHING was sent (${before} rows, unchanged) -- a view row must never send`);
  info(`composers: ${JSON.stringify(r.composers)}`);
  // Loose on wording (parakeet hears "Click the deploy" for "Check the
  // deploy") and strict on the property: the payload is IN a composer -- the
  // displayed one belongs to the view just entered, since the app renders one
  // composer at a time (measured: querySelectorAll('textarea').length === 1).
  check(r.composers.some((c) => /deploy/i.test(c)),
    'the payload landed in the ENTERED view\'s composer rather than vanishing');
  spoke(r.trace, 'switched');
  check(r.errors.length === 0, 'no page errors');
});

// 10 -- THE CEILING PRESERVES, NEVER DELIVERS (the affirmative-close rule,
// owner decision 2026-08-27). The room leak this inverts: a wake turn held
// open by real room speech ran its full five-minute ceiling and the ceiling
// DELIVERED -- five minutes of a private conversation into the displayed
// chat, `kind=sentFallback`, no undo. Only a user-affirmative close (an end
// phrase, a verdict, an explicit stop) may deliver; the watchdog closes hand
// the words to the composer and send nothing. This journey shrinks the
// ceiling to 60 s -- THE VALIDATOR'S FLOOR (`endpoint.maxTurnMs` refuses
// anything under 60000; a first version asked for 12 s, the PUT 400'd, the
// turn ran in vad mode and every assertion measured the wrong machine) -- and
// restores the config afterwards. The SEED IS ASSERTED before the browser
// launches, the action-table gate's own lesson.
// SEED CHANGED 2026-08-28, and it had to be: `endpoint.mode` NO LONGER REACHES
// THE WAKE AGENT. `wake.endpoint` is its own field now, defaulting to 'vad', so
// this journey's original seed left the woken turn closing on its first pause --
// no MAX_TURN, no watchdog close, nothing to measure. It would have gone RED
// while the rule it guards was perfectly intact, which is the "unvalidated
// instrument accuses working code" trap this file's own header warns about.
// `maxTurnMs` is seeded too and is now DEAD WEIGHT on this path -- a wake turn
// takes ABSOLUTE_MAX_TURN_MS (120 s) whatever it says -- so the settle window
// below has to clear 120 s, not 60.
await J(10, 'the CEILING preserves to the composer -- nothing is delivered', async () => {
  await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: { mode: 'endword', maxTurnMs: 60000 },
      wake: { endpoint: 'endword' },
    }),
  });
  const seeded = await api('/api/voice');
  check(seeded?.endpoint?.mode === 'endword' && seeded?.endpoint?.maxTurnMs === 60000,
    'the endword ceiling seed was ACCEPTED (a refused PUT tests the wrong machine)');
  check(seeded?.wake?.endpoint === 'endword',
    'and the WAKE agent is on endword -- without this the turn closes on a pause '
    + 'and there is no ceiling to observe');
  try {
    const before = rows().length;
    // 140 s, not 80: a wake turn is bounded by ABSOLUTE_MAX_TURN_MS (120 s) and
    // no longer by the 60 s seeded above, so the old window ended before the
    // ceiling could fire.
    const r = await speak(`${WAVS}/j10.wav`, { settleMs: 140000 });
    for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
    check(fired(r.trace) > 0, 'wake fired');
    check(/MAX_TURN/.test(r.trace), 'the ceiling fired (MAX_TURN in the trace)');
    check(/turn PRESERVED -- watchdog close/.test(r.trace),
      'the close was classified a WATCHDOG and preserved');
    check(!/wake turn delivered/.test(r.trace),
      'NOTHING was delivered anywhere -- no sent, no sentFallback');
    check(rows().length === before, 'the rostered agent got nothing');
    info(`composers: ${JSON.stringify(r.composers)}`);
    check(r.composers.some((c) => /plan|draft|tomorrow/i.test(c)),
      'the words were preserved into the composer');
  } finally {
    await api('/api/voice', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: { mode: 'vad', maxTurnMs: 300000 },
        wake: { endpoint: 'vad' },
      }),
    });
  }
});

// 11 -- THE WAKE AGENT KEEPS ITS OWN END OF TURN (2026-08-28).
//
// The owner's report: "hey Phoenix loads the mic, works a few rounds, then
// loses it until I refresh". Cause: `endpoint.mode` was ONE field for every
// surface and theirs was `endword`, in which nothing closes a turn but a spoken
// phrase -- while `WAKE_FIRED` disarms the detector for the whole open turn, so
// a missed phrase left the microphone deaf until the ceiling, and the ceiling
// close then delivered nothing. Measured in their live trace: 20 wake turns at
// exactly 300.0 s.
//
// This is journey 10's MIRROR, and the pair is the point -- same audio, same
// server, one field apart. J10 seeds `wake.endpoint: endword` and asserts the
// turn hangs to the ceiling; this seeds the shipped default and asserts the same
// words close on their own pause and DELIVER, with the composer still on
// `endword`. A single-arm version of this would pass against the broken build.
//
// It reuses j10's WAV deliberately: that utterance says NO end phrase, which is
// exactly the case the owner hit.
await J(11, 'a woken turn closes on its pause even while the COMPOSER is on endword', async () => {
  await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      endpoint: { mode: 'endword', maxTurnMs: 60000 },
      wake: { endpoint: 'vad' },
    }),
  });
  const seeded = await api('/api/voice');
  check(seeded?.endpoint?.mode === 'endword' && seeded?.wake?.endpoint === 'vad',
    'seeded the split: composer on endword, wake agent on the silence timer');
  try {
    // 90 s, and the reason is the RE-ARM check at the bottom rather than the
    // endpoint checks above, which are settled by ~7 s. The turn closes, the
    // agent generates (measured 27 s on a throwaway root) and the answer is then
    // read aloud; the reply gate correctly holds the detector off for all of it.
    // A 45 s window ended mid-reply and reported "went deaf" for a machine that
    // was behaving exactly as designed.
    const r = await speak(`${WAVS}/j10.wav`, { settleMs: 90000 });
    for (const l of heardIn(r.trace).slice(0, 2)) console.log('  trace: ' + l);
    check(fired(r.trace) > 0, 'wake fired');
    check(/SPEECH_END from=capturing\/none to=stopping/.test(r.trace),
      'the pause CLOSED the turn -- the composer\'s endword did not reach this surface');
    check(!/MAX_TURN/.test(r.trace), 'no ceiling: the turn ended on its own');
    check(!/turn PRESERVED -- watchdog close/.test(r.trace),
      'and it was NOT discarded as a watchdog close');
    // The property the owner actually lost: it must come BACK, unattended.
    check(/COOLDOWN_ELAPSED/.test(r.trace) && (r.trace.match(/wake\.armed/g) || []).length >= 2,
      're-armed after the turn rather than going deaf');
  } finally {
    await api('/api/voice', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: { mode: 'vad', maxTurnMs: 300000 },
        wake: { endpoint: 'vad' },
      }),
    });
  }
});

// NOT A JOURNEY, AND HERE IS WHY -- the VAD-miss path (2026-08-27).
//
// The defect that discarded the owner's dictation needs one condition: the STT
// transcribes words while Silero never reports SpeechRealStart. That is
// REPRODUCIBLE IN THE REDUCER (voiceSessionMachine.wake.test.ts, "does NOT
// discard a turn whose words already reached the screen") and, as far as six
// attempts could establish, NOT reproducible acoustically with synthetic audio:
//
//   vadSensitivity 0 (threshold 0.9), normal level     -> VAD confirmed
//   the same at volume 0.15 / 0.07 / 0.03 (-30 dB)     -> VAD confirmed
//   bandpass 400-1300 Hz + quiet                       -> VAD confirmed
//   the same plus injected white noise                 -> VAD confirmed
//   150 ms bursts / 100 ms gaps (under minSpeechMs)    -> broke the WAKE WORD
//
// Silero is a neural detector, not an energy one, so attenuating or band-
// limiting clean kokoro speech does not move it below threshold. The THRESHOLD
// is tunable and was tuned (vadSensitivity 0 = 0.9, its strictest) -- what has no
// config route is DISABLING the VAD, since `wireVadMode` hardcodes 'auto' for
// wake mode, so `SPEECH_START` cannot be suppressed by configuration.
//
// WHAT WAS NEVER SYNTHESIZED, and is the likeliest real cause: the listening
// device playing its OWN TTS reply, with echoCancellation + noiseSuppression +
// autoGainControl all on. Double-talk suppression and post-playback gain
// recovery attenuate exactly the near-end speech that follows a reply, and both
// detectors read the same post-processed stream -- but the ASR is robust to
// attenuation and Silero at 0.86 is not. Driving that needs a real speaker and a
// real microphone, which nothing in this project has.
// A journey that only passes when the VAD behaves is a vacuous gate, which this
// project has shipped three times already, so none is written here. What the
// eight journeys above DO prove about this change is that the healthy paths --
// where SPEECH_START does fire -- still deliver.

done();
