/**
 * Turning a spoken transcript into something safe to DELIVER AS KEYSTROKES.
 *
 * Two callers, one rule, and they must never disagree about a sentence:
 *
 *   - the client's terminal microphone (`client/src/lib/terminal-dictation.ts`,
 *     a re-export of this file) writes into a live PTY.
 *   - the SERVER's system paste (`dashboard/server/lib/system-paste.js`) puts the
 *     text on the Windows clipboard and may then press Ctrl+V into whatever
 *     window has focus -- which can be that same terminal, or any other one.
 *
 * Both targets share the property that makes this function the whole safety
 * contract: a carriage return does not add a line, it RUNS whatever is on the
 * line. So the text this returns is what gets typed and nothing else is, which
 * is what makes "dictation can never execute a command" a property of the code
 * rather than a convention in the UI. The server case is the stricter of the
 * two, because the server cannot see where the keystrokes will land.
 *
 * It lives in core for the same reason `endword.js` does: a second copy of a
 * matcher is worse than a second copy of a constant, because two copies can
 * differ on one utterance while agreeing on every case anyone thought to write
 * down -- and here the utterance they differ on is the one that runs a command.
 *
 * Two classes of character are removed, for two different reasons:
 *
 *   - the whitespace controls (CR, LF, TAB, VT, FF) become a SPACE. CR and LF
 *     are the dangerous ones; they are turned into a separator rather than
 *     deleted because deleting them invents a word that was never said
 *     ("git status\nls" would become "git statusls").
 *   - every other C0 control and DEL is deleted outright. ESC is the one that
 *     matters: it opens an ANSI escape sequence, so a transcript carrying one
 *     would be an escape-sequence injection into xterm. A speech model has no
 *     business emitting any of these, which is exactly why the guard is
 *     structural instead of a check for the cases we happen to predict.
 */

/**
 * The one named door beside the sanitiser: control sequences a caller may
 * deliver as an EXPLICIT, ENUMERATED act, never as characters inside text.
 *
 * It lives in this file so the wall and the door are one read: `toTerminalInput`
 * strips exactly these bytes out of dictation, and a caller that wants to press
 * Enter must say `key: 'enter'` rather than smuggle a CR. That is what keeps
 * "dictation can never execute a command" a structural property while still
 * letting the voice-terminal path run a staged line on purpose
 * (docs/plans/2026-08-28-voice-terminal-control-design.md).
 *
 * Two keys only. Enter runs the staged line; Ctrl+C (ETX) interrupts the
 * running command -- the stop. Do not add keys casually: every entry here is a
 * byte the sanitiser's guarantee no longer covers.
 */
export const TERMINAL_CONTROL_KEYS = Object.freeze({
  enter: '\r',
  'ctrl-c': '\x03',
});

/** CR, LF, TAB, VT, FF -- controls that mean "separate these words". */
const WHITESPACE_CONTROLS = /[\n\r\t\v\f]/g;

/** Every remaining C0 control plus DEL. Nothing here is speech. */
// eslint-disable-next-line no-control-regex
const OTHER_CONTROLS = /[\x00-\x1F\x7F]/g;

/**
 * A dictated phrase, reduced to characters that can be typed at a prompt.
 * Returns '' when nothing survives, which callers treat as "type nothing".
 *
 * Idempotent by construction, which is what lets the server call it at the
 * route boundary AND again immediately before the keystroke without the second
 * call changing anything.
 *
 * @param {string} raw
 * @returns {string}
 */
export function toTerminalInput(raw) {
  return String(raw ?? '')
    .replace(WHITESPACE_CONTROLS, ' ')
    .replace(OTHER_CONTROLS, '')
    .replace(/\s+/g, ' ')
    .trim();
}
