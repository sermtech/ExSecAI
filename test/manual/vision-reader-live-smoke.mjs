/**
 * Live smoke for the Live Assist vision reader: a REAL screenshot through a
 * REAL model on each harness.
 *
 * This is the Phase 2 gate from
 * docs/plans/2026-08-03-live-assist-screen-share-implementation-plan.md. Unit
 * tests prove the wiring with fakes; only this answers the question the whole
 * feature rests on -- can the configured model actually read a screen, and does
 * it obey the "report, do not solve" contract.
 *
 * Costs real money and real seconds. Run deliberately:
 *   node test/manual/vision-reader-live-smoke.mjs                    # both harnesses
 *   node test/manual/vision-reader-live-smoke.mjs claude-code        # one
 *   node test/manual/vision-reader-live-smoke.mjs pi mimo-v2.5-free  # one, pinned model
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createVisionReader } from '../../scripts/dashboard/server/lib/vision-reader.js';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');

/**
 * Capture the primary screen as a JPEG and return it as an ImageContent block.
 *
 * Python/Pillow rather than PowerShell on purpose: an inline PowerShell script
 * doing CopyFromScreen plus JPEG encoder parameters is blocked outright by this
 * machine's antivirus ("ScriptContainedMaliciousContent"), which is a perfectly
 * reasonable thing for an AV to think about a screen grabber.
 */
function grabScreen() {
  const out = path.join(os.tmpdir(), `vision-smoke-${process.pid}.jpg`);
  const py = `
from PIL import ImageGrab
im = ImageGrab.grab().convert('RGB')
# Long edge 1280 -- the shipped default. Larger is downscaled by the provider
# anyway and only costs bandwidth.
w, h = im.size
s = 1280 / max(w, h)
if s < 1:
    im = im.resize((round(w * s), round(h * s)))
im.save(r'${out}', 'JPEG', quality=70)
print('%dx%d' % im.size)
`;
  const dims = execFileSync('python', ['-X', 'utf8', '-c', py], { encoding: 'utf8' }).trim();
  const bytes = fs.readFileSync(out);
  fs.unlinkSync(out);
  return {
    dims,
    bytes: bytes.length,
    frame: { type: 'image', data: bytes.toString('base64'), mimeType: 'image/jpeg' },
  };
}

/**
 * Read the REAL data root's setting, so this smoke exercises the same config
 * the running dashboard would -- including timeoutMs, which a local model needs
 * (Qwen3-VL-8B measured 51-315s here against 13s for a hosted read).
 */
function settingsTimeoutMs() {
  const root = process.env.EXSECAI_DATA_DIR || PROJECT_ROOT;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(root, 'CONFIG', 'advanced-settings.json'), 'utf8'));
    return s.live_assist_vision?.timeoutMs;
  } catch {
    return undefined;
  }
}

async function run(harness, model) {
  const { dims, bytes, frame } = grabScreen();
  console.log(`\n=== ${harness}${model ? ` / ${model}` : ' / default'} ===`);
  console.log(`frame: ${dims}, ${(bytes / 1024).toFixed(0)} KB jpeg q70`);

  const timeoutMs = Number(process.env.VISION_TIMEOUT_MS) || settingsTimeoutMs();
  if (timeoutMs) console.log(`timeout: ${timeoutMs}ms`);
  const reader = createVisionReader(PROJECT_ROOT, { harness, model, timeoutMs });
  const startedAt = Date.now();
  try {
    const text = await reader.describe({
      frames: [frame],
      question: 'what am I looking at right now, and is there any error visible?',
    });
    const ms = Date.now() - startedAt;
    console.log(`answered in ${(ms / 1000).toFixed(1)}s, ${text.length} chars\n`);
    console.log(text);
    // The two properties that decide whether this is usable at all.
    console.log(`\nCHECK read-the-screen: does the answer name something actually on your screen?`);
    console.log(`CHECK stayed-in-lane : it must REPORT, not advise or solve.`);
  } catch (err) {
    console.log(`FAILED after ${((Date.now() - startedAt) / 1000).toFixed(1)}s: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await reader.dispose();
  }
}

const [harnessArg, modelArg] = process.argv.slice(2);
const targets = harnessArg
  ? [[harnessArg, modelArg || null]]
  : [['claude-code', null], ['pi', null]];
for (const [h, m] of targets) await run(h, m);
