/**
 * End-to-end smoke for DIRECT mode: a real screenshot attached straight to the
 * Live Assist reasoning turn, with no vision stage in between.
 *
 * The reader smoke (vision-reader-live-smoke.mjs) exercises the two-stage path.
 * This one exercises the other branch of `planScreenAttachment` -- the one that
 * applies when the reasoning model can see for itself -- and it is the only
 * thing that drives the REAL LiveAssistSession.processChunk with real frames
 * and a real model.
 *
 * Requires `live_assist_vision` to be unset (or its harness null) and
 * `default_model` to be a vision-capable model.
 *
 *   EXSECAI_DATA_DIR=E:/ExSecAI-Data node test/manual/live-assist-direct-smoke.mjs
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { initModelCatalog } from '../../scripts/core/model-catalog.js';
import { LiveAssistSession } from '../../scripts/dashboard/server/lib/live-assist-session.js';

const CODE_ROOT = path.resolve(import.meta.dirname, '../..');
const DATA_ROOT = process.env.EXSECAI_DATA_DIR || CODE_ROOT;

/** Same capture as the reader smoke: the shipped defaults, via Pillow. */
function grabScreen() {
  const out = path.join(os.tmpdir(), `direct-smoke-${process.pid}.jpg`);
  const py = `
from PIL import ImageGrab
im = ImageGrab.grab().convert('RGB')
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
  return { dims, bytes: bytes.length, frame: { type: 'image', data: bytes.toString('base64'), mimeType: 'image/jpeg' } };
}

// The registry is a module global that only exists once this has run. Without
// it every frame is refused as "the model cannot see" -- safe, but
// indistinguishable from a genuinely blind model, which is why the session
// takes an injectable lookup.
await initModelCatalog(CODE_ROOT);

const settings = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'CONFIG', 'advanced-settings.json'), 'utf8'));
console.log(`default_model      : ${settings.default_model}`);
console.log(`live_assist_vision : ${JSON.stringify(settings.live_assist_vision)}`);

const { dims, bytes, frame } = grabScreen();
console.log(`frame              : ${dims}, ${(bytes / 1024).toFixed(0)} KB jpeg q70\n`);

const session = new LiveAssistSession(DATA_ROOT, {
  agentName: 'live-assistant',
  agentDescription: fs.readFileSync(path.join(DATA_ROOT, 'AGENTS', 'live-assistant.md'), 'utf8'),
});

const events = [];
const startedAt = Date.now();
await session.processChunk(
  'smoke-1',
  'what am I looking at right now, and is there any error visible?',
  new Date().toISOString(),
  (e) => { events.push(e); if (e.type === 'error') console.log('ERROR EVENT:', e.message); },
  [frame],
);
const ms = Date.now() - startedAt;

const run = session.getCurrentRun();
const card = run.cards[0];
console.log(`answered in ${(ms / 1000).toFixed(1)}s -- events: ${[...new Set(events.map((e) => e.type))].join(', ')}\n`);
if (card) {
  console.log(`TITLE  : ${card.title}`);
  console.log(`SUMMARY: ${card.summary}`);
  console.log(`\n${card.fullContent}`);
  console.log(`\nonScreen field: ${card.onScreen ? 'present (two-stage ran)' : 'absent -- correct for DIRECT mode'}`);
} else {
  console.log('NO CARD. In direct mode that means the agent chose NOOP, or the turn failed above.');
}

console.log('\nCHECK: does the answer name something actually on your screen?');
await session.stop();
process.exit(0);
