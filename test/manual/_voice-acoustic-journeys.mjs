/**
 * THE ACOUSTIC JOURNEYS -- the voice feature driven by SOUND, end to end.
 *
 * Until this existed, every voice test in this project started below the
 * microphone: the plan's own phase 5 notes say "no synthetic audio exists in
 * this project and that path has never been driven by any test". It does now.
 * Each journey is a WAV synthesized by the project's OWN kokoro TTS, resampled
 * to the 16 kHz mono the wake detector wants, and handed to Chromium as the
 * microphone. openWakeWord fires on it (measured), the server transcribes it,
 * the head matcher reads the transcript, and the delivery layer acts.
 *
 * WHAT THAT BUYS: the whole chain -- wake word, STT, head match, action,
 * delivery, view, composer, clipboard, spoken cue -- runs exactly as it does
 * for a person. Nothing here re-states a rule the app implements.
 *
 * WHAT IT DOES NOT BUY, and no test here should be read as claiming it:
 * kokoro's voice is not the owner's, so a pass proves the pipeline and not the
 * room. Echo cancellation, barge-in and self-wake need a real speaker pushing
 * air at a real microphone and stay untested.
 *
 * Run against a THROWAWAY data root (it writes voice config, workspaces and
 * agent transcripts):
 *   node test/manual/_voice-acoustic-journeys.mjs --port 3198 --wavs <dir>
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';

export const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : d;
};
const PORT = arg('--port', '3198');
const BASE = `http://127.0.0.1:${PORT}`;
const DEV = 'dev-acoustic-probe';

let failures = 0;
const check = (c, m) => { console.log(`  ${c ? 'PASS ' : 'FAIL '} ${m}`); if (!c) failures += 1; };
const info = (m) => console.log(`  info  ${m}`);
const api = async (p, init) => (await fetch(`${BASE}${p}`, init)).json();

/** What the SERVER recorded for a workspace agent -- its own on-disk record. */
function transcriptOf(dir) {
  const root = path.join(dir, '.exsecai', 'agent');
  if (!fs.existsSync(root)) return [];
  const rows = [];
  for (const chatId of fs.readdirSync(root)) {
    const f = path.join(root, chatId, 'events.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e.type === 'user_message') rows.push(e.text);
      } catch { /* partial tail line */ }
    }
  }
  return rows;
}

/**
 * Speak one WAV at a fresh browser and return everything observable.
 *
 * A FRESH CONTEXT PER JOURNEY, because Chromium's fake capture file is a
 * launch flag: the audio is chosen when the browser starts, so one browser
 * cannot say two different things.
 */
async function speak(wav, { settleMs = 30000, before } = {}) {
  const browser = await chromium.launch({
    args: [
      '--no-sandbox',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
  });
  await ctx.addInitScript((id) => {
    localStorage.setItem('exsecai.capture.deviceId', id);
  }, DEV);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));

  await p.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await p.waitForTimeout(4500);
  let clickCaret = null;
  if (before) {
    await before(p);
    // Where the caret ACTUALLY ended up after whatever `before` did. A journey
    // that drives a real click cannot know the character offset in advance --
    // it depends on the font -- so it asserts against the position the click
    // produced rather than a number someone guessed.
    clickCaret = await p.evaluate(() => {
      const a = document.activeElement;
      return a && 'selectionStart' in a ? a.selectionStart : null;
    });
  }
  // The lease is handed over AFTER load so the arming effect sees a CHANGE.
  await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wake: { listener: DEV } }),
  });
  await p.waitForTimeout(settleMs);

  const state = await p.evaluate(() => {
    const dump = window.voiceLogDump || window.__voiceLog;
    const trace = typeof dump === 'function' ? String(dump()) : '';
    const composers = [...document.querySelectorAll('textarea')]
      .map((t) => t.value).filter(Boolean);
    // WHAT STILL HAS FOCUS when the turn is over. The caret-splice path is gated
    // on the composer having focus, and "hands-free from across the room" is
    // exactly the state where nothing does -- so a journey that means to
    // exercise the splice has to be able to prove focus survived the turn,
    // rather than passing because the append branch happened to agree.
    const active = document.activeElement;
    const focus = active
      ? { tag: active.tagName.toLowerCase(), caret: active.selectionStart ?? null }
      : { tag: null, caret: null };
    return { trace, composers, focus };
  });
  let clipboard = null;
  try { clipboard = await p.evaluate(() => navigator.clipboard.readText()); } catch { clipboard = null; }
  // The WINDOWS clipboard, sampled BEFORE the browser is torn down. Measured:
  // the server path alone never loses a write (0 of 10 direct calls), but a
  // sample taken after `browser.close()` came back empty on 1 run in 3 -- so
  // Chromium's exit, not the feature, is what loses it. Reading here removes the
  // teardown from the measurement entirely.
  const osClip = osClipboard();

  // Hand the lease back so the next journey's browser can take it.
  await api('/api/voice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wake: { listener: null } }),
  });
  await browser.close();
  return { ...state, clipboard, osClip, clickCaret, errors };
}

/** Pull the transcript the STT actually produced, out of the client trace. */
const heardIn = (trace) => {
  const m = [...trace.matchAll(/transcript (?:delivered|stripped|CANCELLED)[^\n]*/g)].map((x) => x[0]);
  return m;
};
const fired = (trace) => (trace.match(/WAKE_FIRED/g) || []).length;

/**
 * What the cue player actually DID for one stage: 'played', 'beeped', 'skipped',
 * or null when the stage never fired at all.
 *
 * This is the only instrument in the project that can tell those apart, and the
 * difference is the whole of the 2026-08-27 defect: `cue fallback beep
 * stage=switched note=null` means rendering was HEALTHY and the stage simply had
 * no lines, so a view, a dictate and a no-address send all made one
 * indistinguishable noise. `note=null` is what rules out a broken renderer, so
 * the note is carried back rather than reduced to a boolean.
 */
const cueFor = (trace, stage) => {
  const line = [...trace.matchAll(/\[voice [^\]]*\] cue [^\n]*/g)]
    .map((x) => x[0])
    .filter((l) => new RegExp(`stage=${stage}(\\s|$)`).test(l))
    .pop();
  if (!line) return null;
  const what = line.includes('cue playing') ? 'played'
    : line.includes('cue fallback beep') ? 'beeped'
      : line.includes('cue SKIPPED') ? 'skipped' : 'unknown';
  return { what, line };
};

/**
 * What the WINDOWS clipboard holds -- the only place worth looking once
 * `routing.systemPaste` is on, because the server writes the OS clipboard and
 * the page's `navigator.clipboard` is then deliberately left alone.
 *
 * Shelling out to PowerShell rather than reading it in the page: that is the
 * whole point of the feature -- it works with the browser in the background,
 * where the page cannot reach a clipboard at all.
 */
const osClipboard = () => {
  try {
    return execSync('powershell -NoProfile -Command "Get-Clipboard -Raw"', { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};

export { speak, transcriptOf, check, info, heardIn, fired, cueFor, osClipboard, api, BASE };
export const done = () => {
  console.log(`\n${failures === 0 ? 'ALL JOURNEYS PASSED' : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures ? 1 : 0);
};
