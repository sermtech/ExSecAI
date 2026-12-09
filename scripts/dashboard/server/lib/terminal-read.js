/**
 * Terminal output -> text a TTS voice (or the stopped tile) can show.
 *
 * Terminal output is ANSI: CR-overwritten spinner frames, SGR color, cursor
 * movement, erase sequences. A regex stripper produces garbage on any of
 * those -- a 4,000-frame spinner becomes 4,000 lines -- so it is read through
 * a REAL terminal emulator (@xterm/headless, the server sibling of the xterm
 * the client already renders with) and the final screen state is what gets
 * read. This is the legitimate library case: ANSI interpretation is genuinely
 * hard and already solved. A LIVE session already has that emulator
 * (terminal-emulator.js) and reads it through `bufferLines`; `renderScrollback`
 * replays SAVED output (a checkpoint's history) into a throwaway one.
 *
 * Known-wrong, stated rather than hidden: an alt-screen TUI (vim, htop) reads
 * as a screen dump, not output; tables and long hashes are painful listening;
 * output that scrolled past the emulator's scrollback reads only its tail.
 * The trailing prompt line is INCLUDED on purpose -- hearing "PS C:\..." is
 * how the listener knows the shell is back at a prompt.
 *
 * Design: docs/plans/2026-08-28-voice-terminal-control-design.md, phase 2.
 */
// CJS package: no named ESM exports, so destructure off the default.
import xtermHeadless from '@xterm/headless';

const { Terminal } = xtermHeadless;

/**
 * How much of the tail gets spoken. Ceilings, not targets: `lines` bounds the
 * listening time (~15 lines is a long paragraph aloud), `maxChars` is the hard
 * wall that makes "read 500KB aloud" unrepresentable whatever the line count.
 */
export const READ_DEFAULTS = Object.freeze({ lines: 15, maxChars: 1500 });

/**
 * Rows the emulator keeps. Far more than any read will speak, small enough
 * that a 500KB replay cannot hold a 500KB buffer alive afterwards.
 */
const EMULATOR_SCROLLBACK_ROWS = 2000;

/**
 * Glyphs that render fine on screen and produce nonsense aloud: box drawing,
 * block elements, braille spinner cells, and the replacement character.
 */
const UNSPEAKABLE = /[\u2500-\u257F\u2580-\u259F\u2800-\u28FF\uFFFD]/gu;

/**
 * Replay raw scrollback bytes through a headless terminal and return the
 * rendered lines, oldest first, right-trimmed, with fully blank lines kept
 * (speakableTail drops them; keeping them here makes the renderer honest
 * about what the screen shows).
 *
 * @param {string} raw - the scrollback bytes as a string
 * @param {{ cols?: number, rows?: number }} [dims] - the PTY's geometry; the
 *   scrollback only re-renders correctly at the width the shell wrapped for
 * @returns {Promise<string[]>} rendered non-empty lines, oldest first
 */
export async function renderScrollback(raw, { cols = 120, rows = 30 } = {}) {
  const term = new Terminal({
    cols: Math.max(2, Math.floor(cols)),
    rows: Math.max(2, Math.floor(rows)),
    scrollback: EMULATOR_SCROLLBACK_ROWS,
    allowProposedApi: true,
  });
  try {
    await new Promise((resolve) => term.write(typeof raw === 'string' ? raw : '', () => resolve()));
    return bufferLines(term);
  } finally {
    term.dispose();
  }
}

/**
 * A terminal's ACTIVE buffer as rendered non-empty lines, oldest first,
 * right-trimmed. Shared by `renderScrollback` (a replay) and the live
 * session emulator (terminal-emulator.js), so a saved and a live terminal
 * read through one definition.
 * @param {InstanceType<typeof Terminal>} term
 * @returns {string[]}
 */
export function bufferLines(term) {
  const buf = term.buffer.active;
  const lines = [];
  for (let i = 0; i < buf.length; i++) {
    const line = buf.getLine(i);
    if (line) lines.push(line.translateToString(true));
  }
  // The screen below the last written row is blank; drop the trailing run so
  // a mostly-empty terminal does not report 30 empty lines.
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.filter((l) => l.trim().length > 0);
}

/**
 * The last `lines` non-empty rendered lines, cleaned for speech and capped at
 * `maxChars`. The cap keeps the TAIL -- the newest output is the answer to
 * "what did it say" -- and cuts at a line boundary so the voice never starts
 * mid-token.
 *
 * @param {string[]} renderedLines - from renderScrollback, oldest first
 * @param {{ lines: number, maxChars: number }} bounds
 * @returns {string}
 */
export function speakableTail(renderedLines, { lines, maxChars }) {
  const tail = (renderedLines || [])
    .map((l) => String(l).replace(UNSPEAKABLE, ' ').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .slice(-Math.max(1, lines));

  const kept = [];
  let total = 0;
  // Walk newest-first so the budget is spent on the lines that matter.
  for (let i = tail.length - 1; i >= 0; i--) {
    const cost = tail[i].length + (kept.length ? 1 : 0);
    if (total + cost > maxChars) break;
    kept.unshift(tail[i]);
    total += cost;
  }
  return kept.join('\n');
}
