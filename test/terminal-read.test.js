import { test, after } from 'node:test';
import assert from 'node:assert';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { renderScrollback, speakableTail, READ_DEFAULTS } from '../scripts/dashboard/server/lib/terminal-read.js';
import { terminalSessionManager } from '../scripts/dashboard/server/lib/terminal-session-manager.js';
import { setupTerminal } from '../scripts/dashboard/server/routes/realtime/terminal.js';
import { PROMPT_RE, computedEcho } from './fixtures/shell-commands.js';

/**
 * Read-back: raw PTY scrollback -> speakable text
 * (docs/plans/2026-08-28-voice-terminal-control-design.md, phase 2).
 *
 * The scrollback is RAW BYTES -- CR-overwritten spinner frames, SGR color,
 * cursor movement -- so the renderer is a real terminal emulator
 * (@xterm/headless), not a regex stripper: a 4,000-frame spinner must
 * collapse to its final frame exactly as the screen would show it.
 */

test('CR-overwrite spinner collapses to its final frame', async () => {
  const frames = ['|', '/', '-', '\\'].map((c) => `working ${c}\r`).join('');
  const raw = `${frames}done in 3.2s\r\n`;
  const lines = await renderScrollback(raw, { cols: 40, rows: 10 });
  assert.deepStrictEqual(lines, ['done in 3.2s']);
});

test('SGR color renders as clean text', async () => {
  const raw = '\x1b[32mPASS\x1b[0m tests 3/3\r\n\x1b[31mFAIL\x1b[0m none\r\n';
  const lines = await renderScrollback(raw, { cols: 40, rows: 10 });
  assert.deepStrictEqual(lines, ['PASS tests 3/3', 'FAIL none']);
});

test('cursor-up progress redraw resolves to the final state', async () => {
  // Draw a progress line, move up, erase, redraw -- the npm/pip shape.
  const raw = 'progress [##----] 33%\r\n\x1b[1A\x1b[2Kprogress [######] 100%\r\n';
  const lines = await renderScrollback(raw, { cols: 40, rows: 10 });
  assert.deepStrictEqual(lines, ['progress [######] 100%']);
});

test('box-drawing and braille spinner glyphs are stripped from speakable text', async () => {
  const raw = '┌──┐ result ⣷\r\nvalue 42\r\n';
  const lines = await renderScrollback(raw, { cols: 40, rows: 10 });
  const text = speakableTail(lines, READ_DEFAULTS);
  assert.ok(!/[─-╿▀-▟⠀-⣿]/u.test(text), `glyphs survived: ${JSON.stringify(text)}`);
  assert.ok(text.includes('result'));
  assert.ok(text.includes('value 42'));
});

test('a huge scrollback is bounded and keeps the LAST lines', async () => {
  const rows = [];
  for (let i = 1; i <= 20000; i++) rows.push(`line number ${i}`);
  const raw = `${rows.join('\r\n')}\r\n`;
  assert.ok(raw.length > 300 * 1024, 'fixture is scrollback-sized');
  const lines = await renderScrollback(raw, { cols: 120, rows: 30 });
  const text = speakableTail(lines, READ_DEFAULTS);
  assert.ok(text.length <= READ_DEFAULTS.maxChars, `bounded: ${text.length}`);
  assert.ok(text.includes('line number 20000'), 'the newest line is the one that matters');
  assert.ok(!text.includes('line number 1\n'), 'the oldest lines are gone');
});

test('speakableTail takes at most `lines` non-empty lines', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `row ${i + 1}`);
  const text = speakableTail(lines, { lines: 5, maxChars: 1500 });
  assert.deepStrictEqual(text.split('\n'), ['row 36', 'row 37', 'row 38', 'row 39', 'row 40']);
});

test('blank and whitespace-only rows do not spend the line budget', () => {
  const text = speakableTail(['a', '', '   ', 'b', '', 'c'], { lines: 3, maxChars: 1500 });
  assert.deepStrictEqual(text.split('\n'), ['a', 'b', 'c']);
});

// ---------- the route, against a real PTY ----------

const CWD = process.cwd();
// A terminal host over a temp terminals dir, never the live data root.
const TERMINALS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-read-'));
const { router, ready } = setupTerminal(CWD, { terminalsDir: TERMINALS_DIR });
await ready;
const app = express();
app.use(express.json());
app.use('/api/terminal', router);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
const BASE = `http://127.0.0.1:${server.address().port}/api/terminal`;

after(async () => {
  server.close();
  await terminalSessionManager.shutdownHost();
  await terminalSessionManager.shutdownAll();
  await fs.promises.rm(TERMINALS_DIR, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return null;
    await sleep(250);
  }
}

test('GET /voice-read with no target is 409; with a target it reads the tail', async () => {
  terminalSessionManager.setVoiceTarget(null);
  let res = await fetch(`${BASE}/voice-read`);
  assert.strictEqual(res.status, 409);

  const id = await terminalSessionManager.createSession(CWD, 80, 24);
  try {
    terminalSessionManager.setVoiceTarget(id);
    await waitFor(async () => PROMPT_RE.test(((await terminalSessionManager.getRenderedLines(id)) ?? []).join('\n')));
    terminalSessionManager.typeIntoSession(id, computedEcho('READ', 'BACK'));
    terminalSessionManager.pressKey(id, 'enter');
    await waitFor(async () => ((await terminalSessionManager.getRenderedLines(id)) ?? []).join('\n').includes('READBACK'));

    const body = await waitFor(async () => {
      res = await fetch(`${BASE}/voice-read`);
      const b = await res.json();
      return b.text && b.text.includes('READBACK') ? b : null;
    });
    assert.ok(body, 'voice-read surfaces the command output');
    assert.strictEqual(body.sessionId, id);
    assert.ok(body.text.length <= READ_DEFAULTS.maxChars);
  } finally {
    await terminalSessionManager.destroySession(id, -1, 'test-cleanup');
    terminalSessionManager.setVoiceTarget(null);
  }
});
