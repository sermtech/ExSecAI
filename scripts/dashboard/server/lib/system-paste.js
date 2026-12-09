/**
 * The Windows system clipboard, and optionally a Ctrl+V into whatever window
 * has focus -- the one thing the BROWSER cannot do.
 *
 * `navigator.clipboard.writeText` is refused while the tab is backgrounded (see
 * `client/src/lib/clipboard.ts`, which reports that honestly as three outcomes),
 * and backgrounded is exactly the state the owner dictates in: talking to the
 * dashboard on one screen while the text is wanted in an editor on another. The
 * server process runs on the SAME PC as the microphone and the target app, so
 * it can do what the tab cannot.
 *
 * Modelled on Handy (`E:\PROJECTS\handy-ref\Handy\src-tauri\src\clipboard.rs` +
 * `input.rs`): save clipboard, write text, sleep, SendInput Ctrl+V, sleep,
 * restore. WE DELIBERATELY DO NOT RESTORE. The owner wants the transcript to
 * REMAIN on the clipboard so it can be pasted again by hand, into a second
 * window, minutes later. That is a requirement, not an oversight -- do not add
 * a restore back.
 *
 * Three rules this module exists to keep:
 *
 *  - THE TEXT CROSSES THE PROCESS BOUNDARY AS A FILE. A command line breaks on
 *    quotes, breaks on newlines and is capped near 8191 characters; a dictated
 *    paragraph hits all three, and the failure is a truncated or mangled paste
 *    rather than an error.
 *  - THE SANITISER RUNS HERE TOO. The route sanitises to decide whether there is
 *    anything to paste at all, but the guard that stops a Ctrl+V into a terminal
 *    from EXECUTING belongs at the seam that presses the key. Otherwise a second
 *    caller added next month -- a supervisor hook, a channel handler -- brings
 *    the bug back without ever reading the route. `toTerminalInput` is
 *    idempotent, so the double call costs nothing.
 *  - FAILURE IS LOUD. This is a feature the owner relies on INVISIBLY: they
 *    speak, they look at the other window, they expect text. A silent no-op is
 *    the worst possible outcome, so a non-zero exit, a stderr line, or a
 *    timeout all become a thrown Error naming what PowerShell said.
 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { toTerminalInput } from '../../../core/terminal-dictation.js';
// The vocabulary is core's, not ours. `voice-config.js` VALIDATES against these
// and the client renders them; a second copy here is how the executor and the
// settings panel would start disagreeing about what 'paste' means.
import { SYSTEM_PASTE_MODES, DEFAULT_SYSTEM_PASTE } from '../../../core/voice-routing.js';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'system-paste.ps1');

/**
 * Handy's `paste_delay_ms`, as a constant.
 *
 * The clipboard write has to become visible to the FOREGROUND application's own
 * paste handler before the keystroke lands; with no gap the target reads what
 * was on the clipboard before. It is not exposed as a setting because nothing
 * has yet shown a machine that needs a different number -- if one turns up, it
 * belongs in voice.json next to `routing.systemPaste`, not as a request field
 * (a client that can choose the delay can also choose zero).
 */
export const PASTE_DELAY_MS = 120;

/**
 * Window titles that ARE the dashboard -- the ONE definition. A dictation has
 * already appended its text to the dashboard's composer, so a Ctrl+V into the
 * dashboard wrote it twice (owner report 2026-10-09). When the foreground window
 * matches, the script writes the clipboard but presses nothing. Must match the
 * client's page titles: `client/index.html` <title> "ExSecAI Dashboard" (in a
 * browser window "ExSecAI Dashboard - <browser>", in an installed app the bare
 * title) and Live Assist's "... - ExSecAI"; pinned by a test against both.
 * The decision is made where the key is pressed, not in the browser: a phone
 * dictating into the PC has focus on the PHONE, and must still paste on the PC.
 */
export const DASHBOARD_WINDOW_TITLE = /ExSecAI Dashboard|Live Assist.* - ExSecAI/;

/** The marker system-paste.ps1 prints on stdout when it skipped the Ctrl+V. */
export const SKIPPED_MARKER = 'SKIPPED_DASHBOARD_FOCUSED';

/**
 * Whether a keystroke was actually pressed, from the script's stdout.
 * @param {string} stdout
 * @param {'clipboard'|'paste'} mode
 */
export function pastedFromScriptOutput(stdout, mode) {
  return mode === 'paste' && !String(stdout || '').includes(SKIPPED_MARKER);
}

/** Hard ceiling on the PowerShell run. Add-Type compiles C# on a cold run. */
const TIMEOUT_MS = 20000;

/**
 * What `routing.systemPaste` means at the GATE -- the read-side twin of the
 * write-side check in `voice-config.js#validateRoutingSection`.
 *
 * Both are needed and they are not a duplicated rule. The write side REFUSES a
 * bad value so a settings save fails loudly; this side has no one to refuse to.
 * `readVoiceConfig` does not validate, so a hand-edited or half-written
 * voice.json reaches this function with anything at all, and the choice is
 * between a gate that opens on garbage and one that closes. It closes:
 * synthetic keystrokes land in a window this app did not open and cannot see,
 * so the value must be one the owner actually typed.
 *
 * Absence resolves to `DEFAULT_SYSTEM_PASTE` for the same reason -- core fills
 * that default in on every read today, so absence can only arrive here from a
 * caller passing a raw stored object rather than a presented config.
 *
 * @param {object} cfg - a full voice config (as `readVoiceConfig` returns)
 * @returns {'off'|'clipboard'|'paste'}
 */
export function resolveSystemPasteMode(cfg) {
  const declared = cfg?.routing?.systemPaste;
  return SYSTEM_PASTE_MODES.includes(declared) ? declared : DEFAULT_SYSTEM_PASTE;
}

/**
 * Put `text` on the Windows clipboard, and in 'paste' mode press Ctrl+V.
 *
 * @param {string} text - raw; sanitised here regardless of what the caller did
 * @param {{ mode: 'clipboard'|'paste' }} options
 * @returns {Promise<{ mode: string, text: string, pasted: boolean }>} the text
 *   as it actually reached the clipboard, so a caller can echo the truth rather
 *   than what it sent
 */
export async function systemPaste(text, { mode } = {}) {
  // Refuse rather than pretend. There is no cross-platform version of this --
  // the Linux and macOS halves of Handy are a different set of tools entirely --
  // and a stub that resolves successfully would report a paste that never
  // happened, which is the exact failure this module is built to avoid.
  if (process.platform !== 'win32') {
    throw new Error(`System paste needs Windows; this server is running on ${process.platform}`);
  }
  if (mode !== 'clipboard' && mode !== 'paste') {
    throw new Error(`System paste mode must be 'clipboard' or 'paste', got ${JSON.stringify(mode)}`);
  }

  const clean = toTerminalInput(text);
  if (!clean) {
    // Writing '' would CLEAR the owner's clipboard on a turn that carried
    // nothing -- a small theft, and one they would blame on the last thing they
    // copied rather than on us.
    throw new Error('System paste refused: nothing left after sanitising');
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-paste-'));
  const file = path.join(dir, 'text.txt');
  try {
    fs.writeFileSync(file, clean, 'utf8');

    let stderr = '';
    let stdout = '';
    try {
      ({ stdout, stderr } = await execFileAsync('powershell', [
        '-NoProfile',
        '-NonInteractive',
        // Required because this runs a .ps1 FILE (the alternative, an inline
        // -Command string, is how the quoting breaks -- the script is ~120
        // lines of C# and PowerShell and would have to survive two levels of
        // escaping).
        '-ExecutionPolicy', 'Bypass',
        '-File', SCRIPT,
        '-TextFile', file,
        '-Mode', mode,
        '-DelayMs', String(PASTE_DELAY_MS),
        '-SkipIfForegroundMatches', DASHBOARD_WINDOW_TITLE.source,
      ], { windowsHide: true, timeout: TIMEOUT_MS }));
    } catch (err) {
      if (err.killed) throw new Error(`System paste timed out after ${TIMEOUT_MS}ms`);
      // execFile's own error carries the script's stderr, which is where the
      // real diagnosis lives (a blocked SendInput names its Win32 error there).
      const detail = String(err.stderr || '').trim() || err.message;
      throw new Error(`System paste failed: ${detail}`);
    }

    // execFile only rejects on a non-zero exit. PowerShell can also write a
    // non-terminating error to stderr and still exit 0, and that case is a
    // partial paste -- worth surfacing, since the alternative is the owner
    // believing it worked. Checked OUTSIDE the catch above so it is not
    // re-wrapped by it.
    const noise = String(stderr || '').trim();
    if (noise) throw new Error(`System paste reported: ${noise}`);

    // The script skips the keystroke when the dashboard itself is in front
    // (see DASHBOARD_WINDOW_TITLE): the text is on the clipboard and in the
    // composer, and nothing was pressed.
    const pasted = pastedFromScriptOutput(stdout, mode);
    if (mode === 'paste' && !pasted) console.log('[system-paste] Ctrl+V skipped: the dashboard is the foreground window (text already in its composer)');
    return { mode, text: clean, pasted };
  } finally {
    // Including on failure: the file holds what the owner just said.
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
