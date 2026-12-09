import { test } from 'node:test';
import assert from 'node:assert';
import xtermHeadless from '@xterm/headless';
import {
  TerminalEmulator,
  EMULATOR_SCROLLBACK_ROWS,
  VIEW_RESET,
} from '../scripts/dashboard/server/lib/terminal-emulator.js';

/**
 * The server-side screen (terminal-survival plan, Phase B item 1). A snapshot
 * must replay into a FRESH terminal of the same size and give the same visible
 * text, cursor, buffer and modes -- checked by replaying into a second
 * headless terminal, never by inspecting the snapshot string's shape.
 */

const { Terminal } = xtermHeadless;

function fresh(cols, rows) {
  return new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
}

const writeAsync = (term, data) => new Promise((r) => term.write(data, r));

/** What a person sees: the viewport rows (right-trimmed), the cursor, the buffer. */
function view(term) {
  const buf = term.buffer.active;
  const rows = [];
  for (let y = 0; y < term.rows; y++) rows.push(buf.getLine(buf.baseY + y)?.translateToString(true) ?? '');
  return { rows, cursor: [buf.cursorX, buf.cursorY], type: buf.type };
}

/** Every line of the active buffer, scrollback included. */
function allLines(term) {
  const buf = term.buffer.active;
  const out = [];
  // trimEnd: a WRITTEN trailing space is a cell, which translateToString(true) keeps.
  for (let i = 0; i < buf.length; i++) out.push((buf.getLine(i)?.translateToString(true) ?? '').trimEnd());
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

/** The source emulator's own view, read through its private terminal (test-only). */
async function sourceView(emu) {
  await emu.flush();
  return view(emu._term);
}

async function replay(snap) {
  const t = fresh(snap.cols, snap.rows);
  await writeAsync(t, snap.ansi);
  return t;
}

test('(a) plain output round-trips: same visible text and cursor', async () => {
  const emu = new TerminalEmulator({ cols: 40, rows: 6 });
  try {
    emu.write('hello\r\nworld\r\nPS C:\\> ');
    const snap = await emu.snapshot();
    const t = await replay(snap);
    assert.deepStrictEqual(view(t), await sourceView(emu));
    assert.deepStrictEqual(view(t).cursor, [8, 2]);
    t.dispose();
  } finally { emu.dispose(); }
});

test('(b) coloured output round-trips with its attributes (re-serialising the replay gives the same ANSI)', async () => {
  const emu = new TerminalEmulator({ cols: 40, rows: 6 });
  const again = new TerminalEmulator({ cols: 40, rows: 6 });
  try {
    emu.write('\x1b[31mred\x1b[0m plain \x1b[1;44mbold-on-blue\x1b[0m\r\n\x1b[38;5;208morange\x1b[0m');
    const snap = await emu.snapshot();
    assert.ok(snap.ansi.includes('\x1b['), 'colour survives as SGR');
    const t = await replay(snap);
    assert.deepStrictEqual(view(t), await sourceView(emu));
    const cell = t.buffer.active.getLine(0).getCell(0);
    assert.ok(cell.isFgPalette() && cell.getFgColor() === 1, 'the first cell is still palette red');
    again.write(snap.ansi);
    assert.strictEqual((await again.snapshot()).ansi, snap.ansi, 'a replay serialises back to the same snapshot');
    t.dispose();
  } finally { emu.dispose(); again.dispose(); }
});

test('(c) an alt-screen app mid-frame: alt buffer, frame, cursor and modes replay; leaving it reveals the history', async () => {
  const emu = new TerminalEmulator({ cols: 30, rows: 8 });
  const again = new TerminalEmulator({ cols: 30, rows: 8 });
  try {
    emu.write('history-line\r\nPS> vim\r\n');
    emu.write('\x1b[?1049h\x1b[2J\x1b[H\x1b[?1h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?25l');
    emu.write('~ frame row one\r\n~ frame row two\x1b[6;12H'); // cursor parked mid-frame
    const snap = await emu.snapshot();
    const t = await replay(snap);
    assert.deepStrictEqual(view(t), await sourceView(emu));
    assert.strictEqual(view(t).type, 'alternate');
    assert.deepStrictEqual(view(t).cursor, [11, 5]);
    assert.strictEqual(t.modes.mouseTrackingMode, 'vt200');
    assert.strictEqual(t.modes.bracketedPasteMode, true);
    assert.strictEqual(t.modes.applicationCursorKeysMode, true);
    assert.ok(snap.ansi.includes('\x1b[?1006h'), 'SGR mouse encoding is re-enabled');
    assert.ok(snap.ansi.endsWith('\x1b[?25l'), 'the hidden cursor stays hidden');
    // The program exits: the normal buffer underneath is the original history.
    await writeAsync(t, '\x1b[?1049l');
    assert.ok(allLines(t).includes('history-line'));
    assert.ok(!allLines(t).some((l) => l.includes('frame row')), 'the frame never leaked into the normal buffer');
    // Idempotent: snapshot(replay(snapshot)) === snapshot.
    again.write(snap.ansi);
    assert.strictEqual((await again.snapshot()).ansi, snap.ansi);
    t.dispose();
  } finally { emu.dispose(); again.dispose(); }
});

test('(d) a chunk split mid-escape: the half sequence is never text, and completes on the next chunk', async () => {
  const emu = new TerminalEmulator({ cols: 30, rows: 4 });
  try {
    emu.write('abc\x1b[3');
    const mid = await emu.snapshot();
    const t1 = await replay(mid);
    assert.strictEqual(view(t1).rows[0], 'abc', 'no "[3" printed');
    emu.write('1mred\x1b[0m');
    const t2 = await replay(await emu.snapshot());
    assert.strictEqual(view(t2).rows[0], 'abcred');
    const cell = t2.buffer.active.getLine(0).getCell(3);
    assert.ok(cell.isFgPalette() && cell.getFgColor() === 1, 'the completed sequence coloured the text');
    t1.dispose(); t2.dispose();
  } finally { emu.dispose(); }
});

test('a snapshot taken right after a write includes it (headless parsing is async)', async () => {
  const emu = new TerminalEmulator({ cols: 30, rows: 4 });
  try {
    emu.write('just-written');
    const t = await replay(await emu.snapshot()); // no await between write and snapshot
    assert.strictEqual(view(t).rows[0], 'just-written');
    t.dispose();
  } finally { emu.dispose(); }
});

test('resize is ordered with output: earlier output wraps at the old width, the snapshot reports the new one', async () => {
  const emu = new TerminalEmulator({ cols: 10, rows: 4 });
  try {
    emu.write('0123456789ABCDE');
    emu.resize(20, 5);
    const snap = await emu.snapshot();
    assert.deepStrictEqual([snap.cols, snap.rows], [20, 5]);
    const t = await replay(snap);
    assert.deepStrictEqual(view(t), await sourceView(emu));
    t.dispose();
  } finally { emu.dispose(); }
});

test('historySnapshot is the NORMAL buffer only: no alt frame, no modes, SGR reset at the end', async () => {
  const emu = new TerminalEmulator({ cols: 30, rows: 6 });
  try {
    emu.write('kept-history\r\n\x1b[?1049h\x1b[?1000h\x1b[?2004h\x1b[Halt-frame');
    const h = await emu.historySnapshot();
    assert.ok(!h.ansi.includes('alt-frame'));
    assert.ok(!h.ansi.includes('\x1b[?1049h') && !h.ansi.includes('\x1b[?1000h') && !h.ansi.includes('\x1b[?2004h'));
    assert.ok(h.ansi.endsWith('\x1b[0m'));
    const t = await replay(h);
    assert.strictEqual(view(t).type, 'normal');
    assert.ok(allLines(t).includes('kept-history'));
    t.dispose();
  } finally { emu.dispose(); }
});

test(`history is capped at ${EMULATOR_SCROLLBACK_ROWS} scrollback rows`, async () => {
  const emu = new TerminalEmulator({ cols: 20, rows: 5 });
  try {
    let out = '';
    for (let i = 0; i < EMULATOR_SCROLLBACK_ROWS + 500; i++) out += `line-${i}\r\n`;
    emu.write(out);
    const t = await replay(await emu.historySnapshot());
    const lines = allLines(t);
    assert.ok(lines.length <= EMULATOR_SCROLLBACK_ROWS + 5, `${lines.length} lines`);
    assert.ok(lines.includes(`line-${EMULATOR_SCROLLBACK_ROWS + 499}`), 'the newest line is kept');
    assert.ok(!lines.includes('line-0'), 'the oldest lines fell off');
    t.dispose();
  } finally { emu.dispose(); }
});

test('seed: history, then the divider, then a BLANK screen the new shell paints on (ConPTY erases and moves absolutely)', async () => {
  const src = new TerminalEmulator({ cols: 100, rows: 6 });
  const emu = new TerminalEmulator({ cols: 100, rows: 6 });
  try {
    src.write('old-1\r\nold-2\r\n\x1b[32mPS C:\\old>\x1b[0m ');
    const history = (await src.historySnapshot()).ansi;
    const done = emu.seed(history, Date.UTC(2026, 9, 16, 12, 0, 0));
    // The new shell's first output, as measured from ConPTY, arriving WHILE seeding.
    emu.write('\x1b[?25l\x1b[2J\x1b[m\x1b[HPS C:\\new> \x1b[?25h');
    await done;
    await emu.flush();
    const lines = allLines(emu._term);
    const div = lines.findIndex((l) => /^--- restored from .+; the previous shell ended ---$/.test(l));
    assert.ok(div > 0, `divider present: ${JSON.stringify(lines)}`);
    assert.deepStrictEqual(lines.slice(0, div), ['old-1', 'old-2', 'PS C:\\old>']);
    assert.strictEqual(lines[div + 1], 'PS C:\\new>', 'the new prompt directly under the divider, nothing painted over the history');
    const v = view(emu._term);
    assert.strictEqual(v.rows[0].trimEnd(), 'PS C:\\new>','the new shell owns the top of the screen');
    // The divider is dim.
    const buf = emu._term.buffer.active;
    assert.ok(buf.getLine(div).getCell(0).isDim(), 'divider is dim');
    // And the whole thing is in the NEXT history snapshot.
    const t = await replay(await emu.historySnapshot());
    assert.ok(allLines(t).some((l) => l.includes('the previous shell ended')));
    assert.ok(allLines(t).includes('old-2'));
    t.dispose();
  } finally { src.dispose(); emu.dispose(); }
});

test('seed from LEGACY raw bytes that left the alt screen, a hidden cursor and a half escape: normal buffer, divider visible', async () => {
  const emu = new TerminalEmulator({ cols: 40, rows: 5 });
  try {
    await emu.seed('legacy-line\r\n\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[Halt\x1b[3', null);
    emu.write('PS> ');
    const snap = await emu.snapshot();
    assert.ok(!snap.ansi.includes('\x1b[?25l'), 'cursor shown again');
    assert.ok(!snap.ansi.includes('\x1b[?2004h'), 'bracketed paste off');
    const t = await replay(snap);
    assert.strictEqual(view(t).type, 'normal');
    const lines = allLines(t);
    assert.ok(lines.includes('legacy-line'));
    assert.ok(lines.some((l) => l.startsWith('--- restored from an unknown time')));
    assert.ok(!lines.some((l) => l.includes('alt')), 'the dead app frame is gone');
    t.dispose();
  } finally { emu.dispose(); }
});

test('VIEW_RESET wipes a view left in any state, so the snapshot after it replays as into a fresh terminal', async () => {
  const emu = new TerminalEmulator({ cols: 30, rows: 5 });
  const dirty = fresh(30, 5);
  try {
    emu.write('clean-line\r\nPS> ');
    const snap = await emu.snapshot();
    // A view with SCROLLBACK, still in an old full-screen app, then the
    // client's clear() -- which in the alt screen wipes only the alt buffer.
    let stale = '';
    for (let i = 0; i < 20; i++) stale += `stale-${i}\r\n`;
    await writeAsync(dirty, stale + '\x1b[?1049h\x1b[?1000h\x1b[?2004hjunk-frame\x1b[3;7H');
    dirty.clear();
    await writeAsync(dirty, VIEW_RESET + snap.ansi);
    const want = await replay(snap);
    assert.deepStrictEqual(view(dirty), view(want));
    assert.deepStrictEqual(allLines(dirty), allLines(want), 'the WHOLE buffer, scrollback included, is the snapshot alone');
    assert.strictEqual(dirty.modes.mouseTrackingMode, 'none');
    assert.strictEqual(dirty.modes.bracketedPasteMode, false);
    want.dispose();
  } finally { emu.dispose(); dirty.dispose(); }
});

test('dispose releases a read waiting on the parser (rejects, never hangs)', async () => {
  const emu = new TerminalEmulator({ cols: 30, rows: 5 });
  emu.write('x');
  const p = emu.snapshot();
  emu.dispose();
  await assert.rejects(p, /disposed/);
  emu.write('after dispose is ignored');
});
