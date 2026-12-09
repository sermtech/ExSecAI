/**
 * WHICH SHARE TARGETS ACTUALLY CARRY AUDIO -- the matrix behind the system lane.
 *
 * `lib/captureSources.ts` encodes three facts and the advice it gives a user
 * when a share arrives with no audio. Two of those facts were verified; the
 * THIRD -- which target yields audio on Windows Chrome -- was reconstructed from
 * documentation and has never been observed. The system lane has never recorded
 * a byte.
 *
 * WHAT THIS CAN AND CANNOT SETTLE. Chrome can be told which source to pick
 * (`--auto-select-desktop-capture-source`, `--auto-select-tab-capture-source-by-title`)
 * but there is NO flag for the picker's "Also share system audio" checkbox, so
 * the cell that matters most -- Entire Screen WITH the box ticked -- cannot be
 * automated and still needs a human at a keyboard. What this does settle is
 * every cell where the answer should be "no audio", which is where the advice
 * text is actually used.
 *
 * READ THE RESULT NARROWLY. `describeShareResult` keys on ONE thing, whether the
 * stream carried an audio track, and is correct whatever this matrix says. A
 * surprise here changes the WORDS a user is shown, not the decision.
 *
 *   node test/manual/capture-share-audio-matrix.mjs [baseUrl]
 */
import { chromium } from 'playwright';

const BASE = process.argv[2] || 'http://127.0.0.1:3995';

/**
 * Ask for a display stream exactly the way the app does and report what came
 * back. Runs inside a click handler because getDisplayMedia needs a gesture.
 */
const PROBE = async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    const video = stream.getVideoTracks()[0];
    const out = {
      audioTracks: stream.getAudioTracks().length,
      displaySurface: video?.getSettings?.().displaySurface ?? null,
      audioLabels: stream.getAudioTracks().map((t) => t.label),
    };
    for (const t of stream.getTracks()) t.stop();
    return out;
  } catch (err) {
    return { error: `${err.name}: ${err.message}` };
  }
};

/**
 * NO FAKE MEDIA FLAGS HERE, and that is the whole reason this probe can be
 * believed at all.
 *
 * The first version of this file passed `--use-fake-device-for-media-stream`
 * out of habit, copied from the other capture smokes where it stands in for a
 * microphone. It also substitutes a fake track for DISPLAY capture: every cell
 * came back with exactly one audio track labelled "Fake audio", including the
 * cells that are supposed to yield none, and the tab row reported
 * `displaySurface: "monitor"`. That is not a matrix of Chrome's behaviour, it is
 * a matrix of the fixture. An instrument that has not been validated is not
 * evidence -- the same mistake this repo made once before, reporting a 1 ms
 * "recovery" that was a leftover frame.
 *
 * The picker is still auto-answered (`--auto-select-desktop-capture-source`),
 * which is a different flag and does not fabricate a stream.
 */
async function run(label, args) {
  const browser = await chromium.launch({
    channel: 'chrome',                    // the bundled chromium is firewall-blocked here
    args: [...args],
  });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    // A real click, so the call carries user activation.
    await page.evaluate(() => {
      const b = document.createElement('button');
      b.id = 'share-probe';
      b.textContent = 'probe';
      b.style.cssText = 'position:fixed;top:0;left:0;z-index:99999';
      document.body.appendChild(b);
    });
    const result = await Promise.race([
      page.evaluate((fn) => new Promise((resolve) => {
        const b = document.getElementById('share-probe');
        b.addEventListener('click', async () => resolve(await eval(`(${fn})`)()));
      }), PROBE.toString()).catch((e) => ({ error: `evaluate: ${e.message}` })),
      (async () => {
        await page.waitForTimeout(400);
        await page.click('#share-probe');
        // The picker is a NATIVE dialog. With no auto-select flag it will sit
        // there forever, so the run is bounded rather than hung.
        await page.waitForTimeout(20_000);
        return { error: 'timed out -- the picker was not auto-answered' };
      })(),
    ]);
    console.log(`  ${label.padEnd(42)} ${JSON.stringify(result)}`);
    return result;
  } finally {
    await browser.close();
  }
}

console.log('Chrome share-target audio matrix (Windows, real Chrome):\n');

const rows = [
  ['entire screen, auto-selected, no checkbox',
    ['--auto-select-desktop-capture-source=Entire screen']],
  ['screen 1, auto-selected, no checkbox',
    ['--auto-select-desktop-capture-source=Screen 1']],
  ['this tab, auto-selected',
    ['--auto-select-tab-capture-source-by-title=ExSecAI']],
];

const seen = [];
for (const [label, args] of rows) seen.push([label, await run(label, args)]);

console.log('\nWhat this settles:');
for (const [label, r] of seen) {
  if (r.error) console.log(`  ${label}: NOT OBSERVED (${r.error})`);
  else console.log(`  ${label}: ${r.audioTracks} audio track(s), surface=${r.displaySurface}`);
}
console.log('\nSTILL NEEDS A HUMAN: Entire Screen WITH "Also share system audio" ticked,');
console.log('and a WINDOW share. There is no Chrome flag for that checkbox, and a window');
console.log('cannot be auto-selected by title without one already open to name.');
