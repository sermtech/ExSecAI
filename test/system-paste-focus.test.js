// The dictation Ctrl+V must not land in the dashboard itself: the text was
// already appended to its composer, so the owner saw it twice (2026-10-09).
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DASHBOARD_WINDOW_TITLE, SKIPPED_MARKER, pastedFromScriptOutput,
} from '../scripts/dashboard/server/lib/system-paste.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/dashboard/server/lib/system-paste.ps1');

test('the title pattern matches every dashboard window and nothing else we know of', () => {
  for (const t of [
    'ExSecAI Dashboard', 'ExSecAI Dashboard - Google Chrome', 'ExSecAI Dashboard - Brave',
    'Live Assist - ExSecAI', 'Live Assist (2:05) - ExSecAI',
  ]) assert.match(t, DASHBOARD_WINDOW_TITLE, t);
  for (const t of [
    'Untitled - Notepad', 'exsecai - Visual Studio Code', 'ExSecAI-Data - File Explorer',
    'Document1 - Word', '',
  ]) assert.doesNotMatch(t, DASHBOARD_WINDOW_TITLE, t);
});

test('drift: the pattern matches the titles the client actually sets', () => {
  const html = fs.readFileSync(path.join(ROOT, 'scripts/dashboard/client/index.html'), 'utf8');
  const title = html.match(/<title>([^<]*)<\/title>/)[1];
  assert.match(`${title} - Google Chrome`, DASHBOARD_WINDOW_TITLE);
  const live = fs.readFileSync(path.join(ROOT, 'scripts/dashboard/client/src/pages/LiveAssistPage.tsx'), 'utf8');
  const titles = [...live.matchAll(/document\.title = ['`]([^'`]*)['`]/g)].map((m) => m[1].replace(/\$\{[^}]*\}/g, '0'));
  assert.ok(titles.length >= 1, 'LiveAssistPage sets a title');
  for (const t of titles) assert.match(t, DASHBOARD_WINDOW_TITLE, t);
});

test('pastedFromScriptOutput reads the skip marker', () => {
  assert.equal(pastedFromScriptOutput('', 'paste'), true);
  assert.equal(pastedFromScriptOutput(`${SKIPPED_MARKER}\r\n`, 'paste'), false);
  assert.equal(pastedFromScriptOutput('', 'clipboard'), false);
});

// REAL script, but with a pattern that matches ANY window title, so the
// keystroke branch can never run here (it would type into whatever window
// the test runner has in front). The owner's clipboard is saved and restored.
test('the script skips Ctrl+V when the foreground title matches', { skip: process.platform !== 'win32' }, () => {
  const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8' });
  const saved = ps('Get-Clipboard -Raw');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-focus-'));
  const file = path.join(dir, 't.txt');
  fs.writeFileSync(file, 'exsecai paste focus self-test', 'utf8');
  try {
    const out = execFileSync('powershell', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
      '-TextFile', file, '-Mode', 'paste', '-DelayMs', '10', '-SkipIfForegroundMatches', '.*',
    ], { encoding: 'utf8' });
    assert.ok(out.includes(SKIPPED_MARKER), `expected the skip marker, got: ${out}`);
    assert.equal(ps('Get-Clipboard -Raw').trim(), 'exsecai paste focus self-test', 'clipboard still written');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    const restore = path.join(os.tmpdir(), `clip-restore-${process.pid}.txt`);
    fs.writeFileSync(restore, saved ?? '', 'utf8');
    ps(`$t = [System.IO.File]::ReadAllText('${restore}', [System.Text.Encoding]::UTF8); if ($t) { Set-Clipboard -Value $t.TrimEnd([char]13,[char]10) }`);
    fs.rmSync(restore, { force: true });
  }
});
