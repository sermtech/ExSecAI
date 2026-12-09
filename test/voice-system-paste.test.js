/**
 * System paste: the sanitiser that keeps a Ctrl+V from executing, and the mode
 * gate that keeps a client from pressing keys on this machine at all.
 *
 * NOTHING HERE DRIVES THE REAL KEYBOARD. The route takes an injected
 * `systemPaste`, and the two direct calls to the real one are the argument
 * checks that throw BEFORE PowerShell is spawned -- a test that pressed Ctrl+V
 * would paste into whatever window the person running the suite had focused.
 */
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import express from 'express';
import voiceRouter from '../scripts/dashboard/server/routes/content/voice.js';
import { toTerminalInput } from '../scripts/core/terminal-dictation.js';
import {
  resolveSystemPasteMode,
  systemPaste,
  PASTE_DELAY_MS,
} from '../scripts/dashboard/server/lib/system-paste.js';
// From CORE, deliberately: the executor imports the same list, so a test that
// declared its own would agree with nothing.
import { SYSTEM_PASTE_MODES, DEFAULT_SYSTEM_PASTE } from '../scripts/core/voice-routing.js';
const NOT_WIN = process.platform !== 'win32' && 'Windows-only by design (system-paste.js refuses off Windows)';

// --- The sanitiser -----------------------------------------------------------
// This is the safety rule of the whole feature: Ctrl+V lands in whatever has
// focus, and in a terminal a newline RUNS the line.

test('ordinary dictation passes through unchanged', () => {
  assert.equal(toTerminalInput('git status'), 'git status');
  assert.equal(toTerminalInput('Remember to call Owner about the invoice.'),
    'Remember to call Owner about the invoice.');
});

test('CR, LF and CRLF become a SPACE, never nothing', () => {
  // The whole point: deleting the newline would invent a command that was never
  // said. "git status\nls" must not become "git statusls".
  assert.equal(toTerminalInput('git status\nls'), 'git status ls');
  assert.equal(toTerminalInput('git status\rls'), 'git status ls');
  assert.equal(toTerminalInput('git status\r\nls'), 'git status ls');
  assert.equal(toTerminalInput('ls\nrm -rf /'), 'ls rm -rf /');
});

test('a trailing newline cannot press Enter', () => {
  assert.equal(toTerminalInput('rm -rf /\n'), 'rm -rf /');
  assert.equal(toTerminalInput('rm -rf /\r\n'), 'rm -rf /');
  assert.equal(toTerminalInput('\nsudo shutdown now\n'), 'sudo shutdown now');
});

test('many newlines collapse to ONE space, not many', () => {
  assert.equal(toTerminalInput('a\n\n\nb'), 'a b');
  assert.equal(toTerminalInput('a \n \n b'), 'a b');
});

test('TAB, VT and FF are separators too', () => {
  assert.equal(toTerminalInput('a\tb'), 'a b');
  assert.equal(toTerminalInput('a\vb'), 'a b');
  assert.equal(toTerminalInput('a\fb'), 'a b');
});

test('ESC is deleted, so no ANSI escape sequence survives', () => {
  assert.equal(toTerminalInput('echo \x1b[31mred\x1b[0m'), 'echo [31mred[0m');
  assert.equal(toTerminalInput('\x1b]0;title\x07'), ']0;title');
});

test('every other C0 control and DEL is deleted outright', () => {
  for (let code = 0x00; code <= 0x1f; code += 1) {
    const ch = String.fromCharCode(code);
    const out = toTerminalInput(`a${ch}b`);
    const whitespaceControl = '\n\r\t\v\f'.includes(ch);
    assert.equal(out, whitespaceControl ? 'a b' : 'ab',
      `U+${code.toString(16).padStart(4, '0')} produced ${JSON.stringify(out)}`);
  }
  assert.equal(toTerminalInput('a\x7fb'), 'ab', 'DEL is deleted');
});

test('runs of whitespace collapse and the ends are trimmed', () => {
  assert.equal(toTerminalInput('  npm test  '), 'npm test');
  assert.equal(toTerminalInput('git   commit    -m'), 'git commit -m');
});

test('input that is only control characters or blanks reduces to empty', () => {
  assert.equal(toTerminalInput(''), '');
  assert.equal(toTerminalInput('   '), '');
  assert.equal(toTerminalInput('\n\r\t'), '');
  assert.equal(toTerminalInput('\x00\x01\x02'), '');
});

test('nullish input is empty rather than the string "undefined"', () => {
  // The route hands it `req.body?.text ?? ''`, but a second caller might not.
  assert.equal(toTerminalInput(undefined), '');
  assert.equal(toTerminalInput(null), '');
});

test('shell punctuation and unicode are NOT touched -- only controls are', () => {
  assert.equal(
    toTerminalInput('cat ./a-b_c.txt | grep "x" > /tmp/out'),
    'cat ./a-b_c.txt | grep "x" > /tmp/out',
  );
  // Accents are the reason Set-Clipboard is used instead of clip.exe; they must
  // reach it intact. Written as escapes so this source file stays ASCII (the
  // repo rule), while the VALUES under test are not.
  const accented = 'caf' + String.fromCodePoint(0xe9) + ' na' + String.fromCodePoint(0xef) + 've';
  assert.equal(toTerminalInput(accented), accented);
  const cjk = String.fromCodePoint(0x4f60, 0x597d);
  assert.equal(toTerminalInput(cjk), cjk);
  const emoji = 'emoji ' + String.fromCodePoint(0x1f600) + ' survives';
  assert.equal(toTerminalInput(emoji), emoji);
});

test('the sanitiser is idempotent, which is what lets it run at both seams', () => {
  const cases = ['git status\nls', '  a\t\tb  ', '\x1b[31mred', '', 'plain'];
  for (const raw of cases) {
    const once = toTerminalInput(raw);
    assert.equal(toTerminalInput(once), once, `not idempotent for ${JSON.stringify(raw)}`);
  }
});

// --- The mode, and what its ABSENCE means ------------------------------------

test('an absent routing.systemPaste is off, so every existing voice.json is inert', () => {
  assert.equal(DEFAULT_SYSTEM_PASTE, 'off', 'the safe direction is the default');
  assert.equal(resolveSystemPasteMode({}), 'off');
  assert.equal(resolveSystemPasteMode({ routing: {} }), 'off');
  assert.equal(resolveSystemPasteMode(undefined), 'off');
  assert.equal(resolveSystemPasteMode({ routing: { systemPaste: undefined } }), 'off');
});

test('an unrecognised mode fails CLOSED', () => {
  // This is what the resolver is FOR. `voice-config.js` refuses a bad value on
  // WRITE, but `readVoiceConfig` does not validate, so a hand-edited file
  // delivers anything at all -- and a gate that opens on garbage is not a gate.
  assert.equal(resolveSystemPasteMode({ routing: { systemPaste: 'Paste' } }), 'off');
  assert.equal(resolveSystemPasteMode({ routing: { systemPaste: true } }), 'off');
  assert.equal(resolveSystemPasteMode({ routing: { systemPaste: 'type' } }), 'off');
  assert.equal(resolveSystemPasteMode({ routing: { systemPaste: null } }), 'off');
});

test('the three declared modes resolve to themselves', () => {
  for (const mode of SYSTEM_PASTE_MODES) {
    assert.equal(resolveSystemPasteMode({ routing: { systemPaste: mode } }), mode);
  }
  assert.deepEqual([...SYSTEM_PASTE_MODES], ['off', 'clipboard', 'paste']);
});

test('there is a non-zero delay between the clipboard write and the keystroke', () => {
  // Handy's paste_delay_ms. Zero means the target app pastes what was on the
  // clipboard BEFORE the dictation.
  assert.ok(PASTE_DELAY_MS > 0, 'the gap is what makes the paste read the new clipboard');
});

// --- systemPaste() refuses before it ever spawns PowerShell -------------------

test('systemPaste refuses an unknown mode without spawning anything', { skip: NOT_WIN }, async () => {
  await assert.rejects(() => systemPaste('hello', { mode: 'off' }), /must be 'clipboard' or 'paste'/);
  await assert.rejects(() => systemPaste('hello', {}), /must be 'clipboard' or 'paste'/);
});

test('systemPaste refuses text that sanitises to nothing, rather than clearing the clipboard', { skip: NOT_WIN }, async () => {
  await assert.rejects(() => systemPaste('\n\n', { mode: 'clipboard' }), /nothing left after sanitising/);
  await assert.rejects(() => systemPaste('   ', { mode: 'clipboard' }), /nothing left after sanitising/);
});

// --- The route ---------------------------------------------------------------

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-system-paste-'));

/** Calls recorded by the stub standing in for the PowerShell run. */
let calls = [];
/** Set per test to make the stub fail the way a blocked SendInput would. */
let failWith = null;

const app = express();
app.use(express.json());
app.use('/api/voice', voiceRouter(configDir, {
  systemPaste: async (text, options) => {
    calls.push({ text, options });
    if (failWith) throw new Error(failWith);
    return { mode: options.mode, text, pasted: options.mode === 'paste' };
  },
}));

const server = app.listen(0);
const base = () => `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

/** Write voice.json directly: the field is owned elsewhere, and a raw file is
 *  also the honest shape of a config an older version left behind. */
function setStoredConfig(routing) {
  calls = [];
  failWith = null;
  fs.writeFileSync(path.join(configDir, 'voice.json'), JSON.stringify(routing ? { routing } : {}, null, 2));
}

function post(body) {
  return fetch(`${base()}/api/voice/system-paste`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('with the field absent the route refuses and does NOTHING', async () => {
  setStoredConfig(null);
  const res = await post({ text: 'hello there' });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.match(body.error, /system paste is off/i);
  assert.match(body.error, /routing\.systemPaste/, 'the message names the setting to change');
  assert.equal(calls.length, 0, 'no keystroke may be driven while the feature is off');
});

test('a hand-edited garbage mode refuses -- the gate fails CLOSED at the route too', async () => {
  // The one case the config default cannot cover: `readVoiceConfig` does not
  // validate, so this value survives the read and only the resolver stops it.
  setStoredConfig({ systemPaste: 'PASTE' });
  const res = await post({ text: 'hello there' });
  assert.equal(res.status, 409);
  assert.equal(calls.length, 0, 'a typo must never become keystrokes');
});

test("mode 'off' refuses and does NOTHING", async () => {
  setStoredConfig({ systemPaste: 'off' });
  const res = await post({ text: 'hello there' });
  assert.equal(res.status, 409);
  assert.equal(calls.length, 0);
});

test("mode 'clipboard' writes the clipboard and does not paste", async () => {
  setStoredConfig({ systemPaste: 'clipboard' });
  const res = await post({ text: 'hello there' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'clipboard');
  assert.equal(body.pasted, false, 'no Ctrl+V in clipboard mode');
  assert.equal(body.text, 'hello there');
  assert.deepEqual(calls, [{ text: 'hello there', options: { mode: 'clipboard' } }]);
});

test("mode 'paste' writes the clipboard AND presses Ctrl+V", async () => {
  setStoredConfig({ systemPaste: 'paste' });
  const res = await post({ text: 'hello there' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mode, 'paste');
  assert.equal(body.pasted, true);
  assert.equal(calls[0].options.mode, 'paste');
});

test('the mode is read PER REQUEST, so turning it off lands on the next utterance', async () => {
  setStoredConfig({ systemPaste: 'paste' });
  assert.equal((await post({ text: 'first' })).status, 200);
  setStoredConfig({ systemPaste: 'off' });
  assert.equal((await post({ text: 'second' })).status, 409);
  assert.equal(calls.length, 0, 'the second request drove nothing');
});

test('the body cannot choose the mode -- only voice.json can', async () => {
  setStoredConfig({ systemPaste: 'clipboard' });
  const res = await post({ text: 'hello there', mode: 'paste' });
  assert.equal(res.status, 200);
  assert.equal(calls[0].options.mode, 'clipboard', 'the request was ignored, the config won');
});

test('a body claiming the mode cannot switch the feature ON', async () => {
  setStoredConfig({ systemPaste: 'off' });
  const res = await post({ text: 'hello there', mode: 'paste' });
  assert.equal(res.status, 409);
  assert.equal(calls.length, 0);
});

test('the text is SANITISED server-side before it can become keystrokes', async () => {
  setStoredConfig({ systemPaste: 'paste' });
  const res = await post({ text: 'git status\nrm -rf /\n' });
  assert.equal(res.status, 200);
  assert.equal(calls[0].text, 'git status rm -rf /', 'no CR/LF reaches the paste');
  assert.equal((await res.json()).text, 'git status rm -rf /', 'and the reply echoes the truth');
});

test('an escape sequence is stripped server-side too', async () => {
  setStoredConfig({ systemPaste: 'clipboard' });
  await post({ text: 'echo \x1b[31mred' });
  assert.ok(!calls[0].text.includes('\x1b'), 'ESC never reaches the clipboard');
  assert.equal(calls[0].text, 'echo [31mred');
});

test('blank text is refused, never pasted', async () => {
  setStoredConfig({ systemPaste: 'paste' });
  for (const text of ['', '   ', '\n\r\n', '\x00\x01']) {
    const res = await post({ text });
    assert.equal(res.status, 400, `expected a refusal for ${JSON.stringify(text)}`);
    assert.match((await res.json()).error, /nothing to paste/i);
  }
  assert.equal(calls.length, 0, 'an empty write would clear the clipboard');
});

test('a missing text field is refused, not pasted as "undefined"', async () => {
  setStoredConfig({ systemPaste: 'paste' });
  const res = await post({});
  assert.equal(res.status, 400);
  assert.equal(calls.length, 0);
});

test('a failure from the PowerShell side surfaces -- never a silent no-op', async () => {
  setStoredConfig({ systemPaste: 'paste' });
  failWith = 'System paste failed: SendInput inserted 0 of 4 events (Win32 error 5)';
  const res = await post({ text: 'hello there' });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.match(body.error, /SendInput inserted 0 of 4/, 'the real diagnosis reaches the caller');
  assert.ok(!body.ok, 'and it is not reported as a success');
});
