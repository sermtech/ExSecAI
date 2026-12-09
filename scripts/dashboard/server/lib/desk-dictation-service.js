/**
 * desk-dictation-service.js -- press a key anywhere in Windows (Numpad * or the
 * headset's middle button), speak, and the transcript is pasted at the cursor
 * or handed to a dashboard composer. Design and protocol:
 * docs/plans/2026-10-16-desk-dictation.md; stop modes, outputs and the headset
 * binding: docs/plans/2026-10-21-headset-button.md.
 *
 * This module is the SERVER half. It owns the setting (voice.json `desk`) and
 * recognition; the Win32 half -- keyboard hook, always-open microphone, sounds,
 * clipboard, SendInput -- is a Python child (`desk-dictation/dictation_helper.py`,
 * ported from Butler's proven `desk/` agent). They talk JSON lines over the
 * child's stdin/stdout, so there is no port, no route and nothing for another
 * machine to reach.
 *
 * WHY THE FINAL IS A BATCH transcribe() AND NOT THE STREAM: the shared worker
 * holds ONE live stream, so a dictation that depended on it would preempt a
 * voice chat in progress. A finished clip is decoded in TRANSCRIBE_WINDOW_MS windows instead
 * (the WhatsApp voice-note pattern); parakeet decodes ~11 s in 0.2-0.4 s.
 *
 * THE LIVE PREVIEW (2026-10-29, docs/plans/2026-10-29-live-preview-everywhere.md,
 * option R1) does use that stream, but only when it is FREE: a composer /
 * composer_send binding is armed with `stream: true`, the helper then sends
 * `audio` every 0.2 s in every stop mode, and the capture is fed to the live
 * stream under its own id -- taken only when STTService#liveStreamOwner is
 * null, dropped for good the moment someone else feeds (a voice chat always
 * wins), and reset at the capture's end only while still its own. Never
 * finalized: the partials are display only (`status.partial`), and the text
 * delivered is still the batch decode of the whole clip.
 *
 * THE CHILD CANNOT OUTLIVE THIS PROCESS WITH A HOOK INSTALLED: it exits on
 * stdin EOF, and the pipe closes however node dies.
 *
 * DESK CHAT (2026-10-21) is a third dictate binding, id 'chat'
 * (`desk.chatHotkey`, `chatStop` / `chatOutput`), armed while
 * `desk.chatEnabled` and a `chat` (lib/desk-chat.js) is wired. The output
 * 'agent' -- open to ANY binding -- answers the helper `deliver: 'none'` and
 * hands the transcript to `chat.send`; a failed send puts the text on the
 * clipboard with the fail cue. The reply comes back as `speak` (PCM16 the
 * helper plays) and a key-down over it as `speech_stopped` -> `chat.silence()`.
 *
 * The same helper carries the desk TERMINAL shortcuts
 * (docs/plans/2026-10-16-desk-terminal-shortcuts.md, `CONFIG/desk-shortcuts.json`):
 * a chord press makes it emit `{type:"shortcut", id}`, and THIS side resolves
 * the id to a row and opens Windows Terminal there. The helper never sees a
 * path or a command. It runs when dictation is on OR at least one shortcut is
 * enabled, and opens the microphone only for dictation.
 */
import { spawn as realSpawn, execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { findPythonBinary } from './python-binary.js';
import { TRANSCRIBE_WINDOW_MS, partialText } from './stt-service.js';
import { parseHotkey, HEADSET_HOTKEY } from '../../../core/desk-hotkeys.js';
import { heardEndPhrase, stripEndPhrase } from '../../../core/endword.js';
import { terminalArgv } from '../../../core/desk-shortcuts.js';
import { toTerminalInput } from '../../../core/terminal-dictation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const HELPER_SCRIPT = path.join(__dirname, 'desk-dictation', 'dictation_helper.py');

const BYTES_PER_MS = 32; // PCM16 mono at 16 kHz
// A helper that keeps dying is a broken environment (no sounddevice, no
// device), not a hiccup: after this many exits inside the window, stop
// restarting and say so rather than respawning forever.
const MAX_FAST_EXITS = 3;
const FAST_EXIT_WINDOW_MS = 60_000;
/** A composer delivery no dashboard tab claimed by then goes to the clipboard. */
export const DELIVERY_UNCLAIMED_MS = 4_000;
/** A claimed delivery its tab never settled is dropped (and named) after this. */
const DELIVERY_SETTLE_MS = 60_000;
/** The audio an endword / smartturn pause check looks at: the last 8 s. */
const TAIL_MAX_BYTES = 8_000 * BYTES_PER_MS;
/** Stop modes decided HERE, on a helper `pause`, rather than by the helper. */
const PAUSE_MODES = new Set(['endword', 'smartturn']);
/** Outputs a dashboard tab delivers; the helper is told `deliver: 'none'`. */
const COMPOSER_OUTPUTS = new Set(['composer', 'composer_send']);
/** A composer binding streams its capture for the live preview; others carry no flag. */
const streamFlag = (output) => (COMPOSER_OUTPUTS.has(output) ? { stream: true } : {});

/**
 * Is Butler's own desk helper running? Both would hook the same key and only
 * the most recently installed hook would ever see it, so ExSecAI refuses to
 * arm rather than fight (owner's choice, 2026-10-16).
 * @returns {Promise<{pid: number} | null>}
 */
export function findButlerDeskHelper() {
  const ps = "Get-CimInstance Win32_Process -Filter \"Name like 'python%'\" | "
    + "Where-Object { $_.CommandLine -match '[\\\\/]desk[\\\\/]deskd\\.py' } | "
    + 'Select-Object -First 1 -ExpandProperty ProcessId';
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
        if (err) { reject(new Error(`could not check for Butler's desk helper: ${err.message}`)); return; }
        const pid = Number.parseInt(String(stdout).trim(), 10);
        resolve(Number.isFinite(pid) ? { pid } : null);
      });
  });
}

/**
 * Open Windows Terminal with `argv` (core/desk-shortcuts.js#terminalArgv).
 * Detached and unref'd: wt.exe hands the command to Windows Terminal, so the
 * window is not this server's child and survives a dashboard restart. Resolves
 * once the launcher started, rejects if it could not (no wt.exe).
 * @param {string[]} argv
 * @param {string} cwd
 * @returns {Promise<void>}
 */
export function openWindowsTerminal(argv, cwd) {
  return new Promise((resolve, reject) => {
    const proc = realSpawn('wt.exe', argv, { cwd, detached: true, stdio: 'ignore' });
    proc.once('error', reject);
    proc.once('spawn', () => { proc.unref(); resolve(); });
  });
}

/**
 * Decode one finished clip with the shared recognizer and sanitise it for the
 * paste (no newline may reach a focused terminal and execute a line).
 * @param {{ transcribe: (pcm: Buffer, samples: number) => Promise<{text: string}> }} sttService
 * @param {Buffer} pcm
 * @returns {Promise<string>}
 */
export async function transcribeClip(sttService, pcm) {
  const windowBytes = TRANSCRIBE_WINDOW_MS * BYTES_PER_MS;
  const parts = [];
  for (let at = 0; at < pcm.length; at += windowBytes) {
    const chunk = pcm.subarray(at, at + windowBytes);
    const { text } = await sttService.transcribe(chunk, chunk.length / 2);
    if (text && text.trim()) parts.push(text.trim());
  }
  return toTerminalInput(parts.join(' '));
}

/**
 * @param {object} deps
 * @param {{ transcribe: (pcm: Buffer, samples: number) => Promise<{text: string}>,
 *   canStream?: boolean, liveStreamOwner?: () => string | null,
 *   registerStream?: Function, unregisterStream?: Function, streamFeed?: Function,
 *   streamReset?: Function }} deps.sttService - lib/stt-service.js; the live
 *   preview runs only while `canStream` is true (a ready streaming model)
 * @param {string} [deps.platform]
 * @param {typeof realSpawn} [deps.spawnFn]
 * @param {() => Promise<string>} [deps.findPython]
 * @param {() => Promise<{pid: number} | null>} [deps.findConflict]
 * @param {number} [deps.restartDelayMs]
 * @param {number} [deps.conflictRecheckMs]
 * @param {(argv: string[], cwd: string) => Promise<void>} [deps.openTerminal]
 * @param {(dir: string) => Promise<boolean>} [deps.isDirectory]
 * @param {{ score: (pcm16: Buffer) => Promise<{p: number}> }} [deps.turnService] - smartturn stop mode
 * @param {() => {phrases: string[], threshold: number}} [deps.readEndpoint] - voice.json `endpoint`,
 *   read PER CALL (the getTurnThreshold pattern) so a settings change applies at the next pause
 * @param {number} [deps.deliveryUnclaimedMs]
 * @param {{ send: (text: string) => Promise<void>, silence: () => void } | null} [deps.chat] - lib/desk-chat.js;
 *   the 'chat' binding is armed only while it is wired, and the 'agent' output fails without it
 * @param {Pick<Console, 'log' | 'warn'>} [deps.logger]
 */
export function createDeskDictation({
  sttService,
  turnService = null,
  readEndpoint = null,
  chat = null,
  deliveryUnclaimedMs = DELIVERY_UNCLAIMED_MS,
  platform = process.platform,
  spawnFn = realSpawn,
  findPython = findPythonBinary,
  findConflict = findButlerDeskHelper,
  restartDelayMs = 5_000,
  conflictRecheckMs = 30_000,
  openTerminal = openWindowsTerminal,
  isDirectory = async (dir) => (await fs.stat(dir)).isDirectory(),
  logger = console,
}) {
  const log = (m) => logger.log(`[DeskDictation] ${m}`);
  const warn = (m) => logger.warn(`[DeskDictation] ${m}`);

  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null;
  let starting = false;
  /** @type {object | null} the last `desk` section reconciled against */
  let desk = null;
  /** voice.json `input.silenceAfterSpeechMs`: the pause the helper reports in endword/smartturn. */
  let pauseMs = null;
  /** @type {{enabled: boolean, rows: Array<{id: string, label: string, path: string, agent: string, chord: string}>}} */
  let shortcuts = { enabled: false, rows: [] };
  let sentConfig = '';
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retryTimer = null;
  /** @type {number[]} */
  let exits = [];
  /**
   * `partial` is the live preview of a composer capture: `{text, sends}` while
   * its words are streaming (sends = composer_send), null otherwise. It stays
   * through the release while the clip decodes and is cleared before the
   * clip's result or delivery goes out.
   */
  const status = { enabled: false, state: 'off', detail: '', mic: null, hotkey: null, headset: null, chatHotkey: null, pid: null, shortcuts: 0, partial: null };
  /**
   * 'change' after every status mutation, so `status()` can be a pushed stream
   * topic (`desk-dictation`, registered in index.js). The browser is where the
   * agent's reply plays and the key-down happens in some other app; a pushed
   * `recording` is what lets the page stop the reply at the key-down instead of
   * at the settings panel's next 3 s poll (2026-10-18).
   */
  const events = new EventEmitter();
  const changed = () => events.emit('change');

  /**
   * Composer deliveries waiting for a dashboard tab (the `desk-delivery` topic,
   * `events` 'delivery' -- a separate event so the `desk-dictation` topic keeps
   * meaning "the helper's status"). id -> {id, text, output, createdAt,
   * claimedBy, timer}. A claimed one stays until its tab settles it.
   * @type {Map<string, {id: string, text: string, output: string, createdAt: number, claimedBy: string | null, timer: ReturnType<typeof setTimeout> | null}>}
   */
  const pendingDeliveries = new Map();
  let deliverySeq = 0;
  const deliveryChanged = () => events.emit('delivery');
  /** Per-capture audio tail for the endword / smartturn checks: id -> Buffer[]. */
  const tails = new Map();
  /** Captures with a pause check in flight, so a slow decode never stacks a second. */
  const checking = new Set();
  /**
   * The capture feeding the live preview, or null. `open` is false once its
   * stream is gone for good: refused (another id held it), preempted, failed
   * or released at the clip. A capture is never re-taken once closed.
   * @type {{captureId: number, streamId: string, sends: boolean, open: boolean, fed: boolean} | null}
   */
  let live = null;
  let liveSeq = 0;

  /** The Numpad * binding. */
  const hotkeyOn = () => !!desk?.enabled;
  /** The headset middle button (`HEADSET_HOTKEY`), a second dictate binding. */
  const headsetOn = () => !!desk?.headsetEnabled;
  /** Desk chat (`desk.chatHotkey`), a third dictate binding; needs `chat` wired. */
  const chatOn = () => !!desk?.chatEnabled && !!chat;
  /** Any dictate binding opens the microphone, so `dictation` is true for all three. */
  const dictationOn = () => hotkeyOn() || headsetOn() || chatOn();
  const liveRows = () => (shortcuts.enabled ? shortcuts.rows : []);
  /** The helper runs for either job. */
  const wanted = () => dictationOn() || liveRows().length > 0;

  const setStatus = (state, detail = '', extra = {}) => {
    Object.assign(status, { state, detail }, extra);
    changed();
  };

  const send = (obj) => {
    if (!child || !child.stdin || child.stdin.destroyed) return;
    child.stdin.write(`${JSON.stringify(obj)}\n`);
  };

  const scheduleRetry = (ms) => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { retryTimer = null; void reconcile(); }, ms);
    retryTimer.unref?.();
  };

  /**
   * The binding table the helper arms: the Numpad * dictate binding (id
   * 'dictate') and the headset one (id 'headset'), each carrying its own stop
   * `mode` and `output`, then one terminal binding per enabled row. A row on a
   * dictate chord -- or the headset sharing the Numpad * chord -- is skipped
   * here as a last line: the writers refuse those collisions on save, so only
   * a hand edit can reach them.
   */
  const bindings = () => {
    const out = [];
    const taken = new Set();
    let dictation = null;
    let headset = null;
    let chatKey = null;
    if (desk?.chatEnabled && !chat) warn('desk chat is on but no chat is wired; its binding is not armed');
    if (hotkeyOn()) {
      dictation = parseHotkey(desk.hotkey);
      taken.add(dictation.canonical);
      out.push({ id: 'dictate', vk: dictation.vk, mods: dictation.mods, action: 'dictate', mode: desk.stop, output: desk.output, ...streamFlag(desk.output) });
    }
    if (headsetOn()) {
      const h = parseHotkey(HEADSET_HOTKEY);
      if (taken.has(h.canonical)) {
        warn(`the dictation hotkey is the headset key ${h.canonical}; the headset binding is not armed`);
      } else {
        headset = h;
        taken.add(h.canonical);
        out.push({ id: 'headset', vk: h.vk, mods: h.mods, action: 'dictate', mode: desk.headsetStop, output: desk.headsetOutput, ...streamFlag(desk.headsetOutput) });
      }
    }
    if (chatOn()) {
      const h = parseHotkey(desk.chatHotkey);
      if (taken.has(h.canonical)) {
        warn(`the desk chat hotkey ${h.canonical} is already a dictation key; the chat binding is not armed`);
      } else {
        chatKey = h;
        taken.add(h.canonical);
        out.push({ id: 'chat', vk: h.vk, mods: h.mods, action: 'dictate', mode: desk.chatStop, output: desk.chatOutput, ...streamFlag(desk.chatOutput) });
      }
    }
    for (const row of liveRows()) {
      const h = parseHotkey(row.chord);
      if (taken.has(h.canonical)) {
        warn(`shortcut "${row.label}" uses the dictation key ${h.canonical}; it is not armed`);
        continue;
      }
      out.push({ id: row.id, vk: h.vk, mods: h.mods, action: 'terminal' });
    }
    return { out, dictation, headset, chatKey };
  };

  /** The dictate binding a helper message names, from the live `desk` section. */
  const bindingSettings = (id) => {
    if (id === 'headset') return { mode: desk.headsetStop, output: desk.headsetOutput };
    if (id === 'chat') return { mode: desk.chatStop, output: desk.chatOutput };
    return { mode: desk.stop, output: desk.output };
  };

  /** Send the config if it differs from what the helper last received. */
  const pushConfig = () => {
    const { out, dictation, headset, chatKey } = bindings();
    // Without dictation the sound settings still ride along (the fail tone
    // of a shortcut uses `cues`); voice.json always has a `desk` section.
    const msg = JSON.stringify({
      type: 'config', dictation: dictationOn(), bindings: out,
      cues: desk.cues, prerollMs: desk.prerollMs, maxSeconds: desk.maxSeconds,
      silenceMs: desk.silenceMs, pauseMs,
    });
    status.hotkey = dictation ? dictation.canonical : null;
    status.headset = headset ? headset.canonical : null;
    status.chatHotkey = chatKey ? chatKey.canonical : null;
    status.shortcuts = out.filter((b) => b.action === 'terminal').length;
    changed();
    if (msg === sentConfig) return;
    sentConfig = msg;
    send(JSON.parse(msg));
  };

  /**
   * A finished capture. The binding it came from decides the output (read
   * from the live `desk`, never from the helper); the helper's own `mode`
   * decides whether an end phrase is stripped, since that is how it ended.
   * paste / paste_enter go back to the helper as `deliver`; a composer output
   * answers `deliver: 'none'` (the helper idles at once) and is offered to the
   * dashboard tabs as a delivery; 'agent' answers `deliver: 'none'` and is
   * then sent as a chat turn.
   */
  async function handleClip(msg) {
    tails.delete(msg.id);
    // The capture is over: release the live stream now, but keep its words on
    // screen while the whole clip decodes.
    if (live?.captureId === msg.id) closeLive();
    const { output } = bindingSettings(msg.binding);
    let reply;
    try {
      let text = await transcribeClip(sttService, Buffer.from(String(msg.pcm || ''), 'base64'));
      if (msg.mode === 'endword') text = stripEndPhrase(text, endpoint().phrases);
      reply = text ? { text } : { error: 'nothing was recognised in that clip' };
    } catch (err) {
      reply = { error: `speech recognition failed: ${err.message}` };
    }
    // Cleared BEFORE the result or the delivery is published, so no tab ever
    // shows the preview beside the delivered text.
    if (live?.captureId === msg.id) endLive();
    if (reply.error) {
      warn(`clip ${msg.id} (${msg.seconds}s): ${reply.error}`);
      send({ type: 'result', id: msg.id, ...reply });
      return;
    }
    if (COMPOSER_OUTPUTS.has(output)) {
      send({ type: 'result', id: msg.id, text: reply.text, deliver: 'none' });
      addDelivery(reply.text, output);
      return;
    }
    if (output === 'agent') {
      // The helper idles at once; the turn may take seconds to be accepted.
      send({ type: 'result', id: msg.id, text: reply.text, deliver: 'none' });
      await sendToAgent(msg.id, reply.text);
      return;
    }
    send({ type: 'result', id: msg.id, text: reply.text, deliver: output });
  }

  /** The 'agent' output. A failure is loud and the words survive on the clipboard. */
  async function sendToAgent(id, text) {
    try {
      if (!chat) throw new Error('desk chat is not wired');
      await chat.send(text);
    } catch (err) {
      send({ type: 'clipboard', text });
      send({ type: 'cue', which: 'fail' });
      warn(`clip ${id}: the agent turn was not sent (${err.message}); the text is on the clipboard`);
    }
  }

  /** voice.json `endpoint`, per call. Missing wiring is a loud failure, not a silent default. */
  const endpoint = () => {
    if (!readEndpoint) throw new Error('readEndpoint is not wired, so endword / smartturn cannot be decided');
    return readEndpoint();
  };

  // -- composer deliveries ---------------------------------------------------

  /** Hand text the dashboard could not take to the Windows clipboard, with the fail tone. */
  const toClipboard = (d, why) => {
    send({ type: 'clipboard', text: d.text });
    send({ type: 'cue', which: 'fail' });
    warn(`delivery ${d.id} (${d.output}): ${why}; the text is on the clipboard`);
  };

  function addDelivery(text, output) {
    deliverySeq += 1;
    const id = `dd-${Date.now().toString(36)}-${deliverySeq}`;
    const d = { id, text, output, createdAt: Date.now(), claimedBy: null, timer: null };
    d.timer = setTimeout(() => {
      if (pendingDeliveries.get(id) !== d || d.claimedBy) return;
      pendingDeliveries.delete(id);
      toClipboard(d, `no dashboard tab claimed it within ${deliveryUnclaimedMs / 1000} s`);
      deliveryChanged();
    }, deliveryUnclaimedMs);
    d.timer.unref?.();
    pendingDeliveries.set(id, d);
    deliveryChanged();
  }

  /** The `desk-delivery` topic snapshot: what no tab has claimed yet. */
  const deliveries = () => ({
    pending: [...pendingDeliveries.values()]
      .filter((d) => !d.claimedBy)
      .map(({ id, text, output, createdAt }) => ({ id, text, output, createdAt })),
  });

  /**
   * First tab wins. A claim cancels the clipboard fallback; the tab owns the
   * text from here and must settle it.
   * @returns {{status: 'ok', delivery: {id: string, text: string, output: string}} | {status: 'claimed'} | {status: 'unknown'}}
   */
  function claim(id, tab) {
    const d = pendingDeliveries.get(id);
    if (!d) return { status: 'unknown' };
    if (d.claimedBy) return { status: 'claimed' };
    d.claimedBy = tab;
    clearTimeout(d.timer);
    // The tab holds the text now, so no clipboard fallback here (it may well
    // have inserted it); only the record is bounded.
    d.timer = setTimeout(() => {
      if (pendingDeliveries.get(id) !== d) return;
      pendingDeliveries.delete(id);
      warn(`delivery ${id}: tab ${tab} claimed it and never settled within ${DELIVERY_SETTLE_MS / 1000} s`);
    }, DELIVERY_SETTLE_MS);
    d.timer.unref?.();
    deliveryChanged();
    return { status: 'ok', delivery: { id, text: d.text, output: d.output } };
  }

  /**
   * The claiming tab's outcome ('sent' | 'seeded' | 'failed'). 'failed' falls
   * back to the clipboard, because a failure the tab reports is still text the
   * owner spoke. False when the id is not a claimed delivery.
   */
  function settle(id, outcome, detail) {
    const d = pendingDeliveries.get(id);
    if (!d || !d.claimedBy) return false;
    clearTimeout(d.timer);
    pendingDeliveries.delete(id);
    if (outcome === 'failed') toClipboard(d, `tab ${d.claimedBy} failed${detail ? `: ${detail}` : ''}`);
    else log(`delivery ${id}: ${outcome} by tab ${d.claimedBy}`);
    return true;
  }

  // -- live preview: a composer capture on the worker's live stream ----------

  /** Set `status.partial`, announcing only a real change. */
  const setPartial = (next) => {
    const cur = status.partial;
    if (cur === next || (cur && next && cur.text === next.text && cur.sends === next.sends)) return;
    status.partial = next;
    changed();
  };

  /**
   * Stop feeding the live capture for good. Its stream is reset ONLY while it
   * is still ours: after a preemption it belongs to someone else, and the
   * worker's stream_reset is owner-scoped too. Never finalized -- the text
   * comes from the batch decode of the clip.
   */
  function closeLive() {
    if (!live || !live.open) return;
    live.open = false;
    const id = live.streamId;
    if (sttService.liveStreamOwner() === id) sttService.streamReset(id);
    sttService.unregisterStream(id);
  }

  /** The capture is over (or its preview is): release the stream and clear the words. */
  function endLive() {
    closeLive();
    live = null;
    setPartial(null);
  }

  /**
   * Stop `capture`'s preview for good mid-capture, reporting why; the clip is
   * still transcribed at the end. A no-op once it is no longer the live capture
   * or is already closed.
   */
  function stopPreview(capture, report, message) {
    if (live !== capture || !capture.open) return;
    report(message);
    closeLive();
    setPartial(null);
  }

  /**
   * Feed one `audio` message of a composer capture to the live stream. The
   * stream is TAKEN at the capture's first audio only when nobody holds it,
   * and before every later feed it must still be ours: a voice chat that fed
   * in between owns it now, and this capture stops previewing rather than
   * cut that chat off.
   */
  function feedLive(msg, output) {
    if (!COMPOSER_OUTPUTS.has(output)) return;
    if (live?.captureId !== msg.id) {
      endLive();
      const mine = { captureId: msg.id, streamId: `desk-dictation-${++liveSeq}`, sends: output === 'composer_send', open: false, fed: false };
      live = mine;
      if (!sttService.canStream) return;
      const holder = sttService.liveStreamOwner();
      if (holder !== null) {
        log(`capture ${msg.id}: no live preview, the live stream belongs to ${holder}`);
        return;
      }
      mine.open = true;
      sttService.registerStream(mine.streamId, {
        onPartial: (p) => {
          if (live !== mine || !mine.open) return;
          const text = partialText(p);
          setPartial(text ? { text, sends: mine.sends } : null);
        },
        onError: (err) => stopPreview(mine, warn,
          `capture ${msg.id}: the live preview stopped (${err.message}); the clip is still transcribed at the end`),
      });
    }
    const mine = live;
    if (!mine.open) return;
    if (mine.fed && sttService.liveStreamOwner() !== mine.streamId) {
      stopPreview(mine, log,
        `capture ${msg.id}: another session took the live stream; the preview stops, the clip is still transcribed at the end`);
      return;
    }
    mine.fed = true;
    const pcm16 = Buffer.from(String(msg.pcm || ''), 'base64');
    sttService.streamFeed(mine.streamId, pcm16, pcm16.length / 2).catch((err) => stopPreview(mine, warn,
      `capture ${msg.id}: live preview feed failed (${err.message}); the clip is still transcribed at the end`));
  }

  // -- endword / smartturn: decided here on the helper's pause -----------------

  /**
   * An `audio` message: every 500 ms for endword / smartturn, every 200 ms for
   * a `stream` (composer) binding. The live preview gets it first; the
   * last TAIL_MAX_BYTES are kept for the pause checks.
   */
  function handleAudio(msg) {
    feedLive(msg, bindingSettings(msg.binding).output);
    const chunks = tails.get(msg.id) || [];
    chunks.push(Buffer.from(String(msg.pcm || ''), 'base64'));
    let bytes = chunks.reduce((n, c) => n + c.length, 0);
    while (bytes > TAIL_MAX_BYTES) {
      const over = bytes - TAIL_MAX_BYTES;
      if (chunks[0].length <= over) { bytes -= chunks.shift().length; continue; }
      chunks[0] = chunks[0].subarray(over);
      bytes = TAIL_MAX_BYTES;
    }
    tails.set(msg.id, chunks);
  }

  /**
   * Which pause mode a `pause` belongs to. The message may name its binding;
   * otherwise the one pause-driven mode among the armed bindings. Two
   * different pause modes and no binding is ambiguous -- skipped, and a press
   * still stops the capture.
   */
  const pauseModeFor = (msg) => {
    if (msg.binding) return bindingSettings(msg.binding).mode;
    const modes = new Set();
    if (hotkeyOn() && PAUSE_MODES.has(desk.stop)) modes.add(desk.stop);
    if (headsetOn() && PAUSE_MODES.has(desk.headsetStop)) modes.add(desk.headsetStop);
    if (chatOn() && PAUSE_MODES.has(desk.chatStop)) modes.add(desk.chatStop);
    return modes.size === 1 ? [...modes][0] : null;
  };

  /**
   * A pause after speech: decide whether the capture is over. endword decodes
   * the tail and looks for the end phrase at its end; smartturn scores the
   * tail. Either hit sends `{type:'stop', id}`, which the helper ignores unless
   * it is still recording that id.
   */
  async function handlePause(msg) {
    const tail = tails.get(msg.id);
    if (!tail || checking.has(msg.id)) return;
    const mode = pauseModeFor(msg);
    if (!PAUSE_MODES.has(mode)) {
      warn(`pause for capture ${msg.id}: no single endword/smartturn binding to decide it; a press still stops it`);
      return;
    }
    checking.add(msg.id);
    try {
      const pcm16 = Buffer.concat(tail);
      const { phrases, threshold } = endpoint();
      let done;
      if (mode === 'endword') {
        done = heardEndPhrase(await transcribeClip(sttService, pcm16), phrases);
      } else {
        if (!turnService) throw new Error('turnService is not wired');
        done = (await turnService.score(pcm16)).p >= threshold;
      }
      if (done && tails.has(msg.id)) send({ type: 'stop', id: msg.id });
    } catch (err) {
      warn(`pause check for capture ${msg.id} (${mode}) failed: ${err.message}; a press still stops it`);
    } finally {
      checking.delete(msg.id);
    }
  }

  /** A shortcut chord was pressed: resolve the id here and open the terminal. */
  async function handleShortcut(msg) {
    const row = liveRows().find((r) => r.id === msg.id);
    let error = null;
    if (!row) {
      error = `no enabled shortcut has the id ${msg.id}`;
    } else {
      // Re-checked at the press: `wt -d <missing>` still opens a window and
      // complains inside it, which reads as success.
      try {
        if (!(await isDirectory(row.path))) error = `${row.path} is not a directory`;
      } catch (err) {
        error = `${row.path} is not reachable: ${err.code || err.message}`;
      }
      if (!error) {
        try {
          await openTerminal(terminalArgv(row), row.path);
          log(`shortcut "${row.label}": opened ${row.agent} in ${row.path}`);
        } catch (err) {
          error = `could not start Windows Terminal: ${err.message}`;
        }
      }
    }
    if (error) warn(`shortcut ${row ? `"${row.label}"` : msg.id}: ${error}`);
    send({ type: 'shortcut_result', id: msg.id, ok: !error });
  }

  function handleLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch {
      warn(`helper wrote a non-protocol line: ${line.slice(0, 200)}`);
      return;
    }
    switch (msg.type) {
      case 'status':
        // A capture is over once the helper leaves `recording`; its tail goes.
        if (msg.state !== 'recording') tails.clear();
        // `processing` = the clip is decoding, and its preview stays until the
        // result (handleClip). Any other state with no clip -- a mistouch, a
        // dead microphone, a result timeout -- ends the preview here.
        if (msg.state !== 'recording' && msg.state !== 'processing') endLive();
        setStatus(msg.state, msg.detail || '', msg.mic ? { mic: msg.mic } : {});
        log(`${msg.state}${msg.detail ? `: ${msg.detail}` : ''}${msg.mic ? ` (mic ${msg.mic})` : ''}`);
        break;
      case 'log':
        (msg.level === 'warn' ? warn : log)(msg.message);
        break;
      case 'clip':
        void handleClip(msg);
        break;
      case 'audio':
        handleAudio(msg);
        break;
      case 'pause':
        void handlePause(msg);
        break;
      case 'pasted':
        log(`clip ${msg.id}: ${msg.how}, ${msg.chars} chars`);
        break;
      case 'shortcut':
        void handleShortcut(msg);
        break;
      case 'speech_stopped':
        // A dictate key-down over the reply: drop the rest of it too.
        log(`the reply was stopped (${msg.reason})`);
        if (chat) chat.silence();
        break;
      default:
        warn(`helper sent an unknown message type: ${msg.type}`);
    }
  }

  async function startChild() {
    starting = true;
    try {
      const conflict = await findConflict();
      if (conflict) {
        setStatus('conflict', `Butler's desk hotkey helper (pid ${conflict.pid}) is running and would fight over the key. Turn off "Desk hotkeys" in Butler or stop Butler; this retries every ${conflictRecheckMs / 1000} s.`);
        warn(status.detail);
        scheduleRetry(conflictRecheckMs);
        return;
      }
      if (!wanted()) return; // switched off while we were checking
      const python = await findPython();
      setStatus('starting');
      const proc = spawnFn(python, ['-X', 'utf8', '-u', HELPER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      });
      child = proc;
      status.pid = proc.pid ?? null;
      changed();
      sentConfig = '';
      // A write racing the child's exit must be a log line, not an
      // uncaught EPIPE that takes the dashboard down.
      proc.stdin.on('error', (err) => warn(`helper stdin: ${err.message}`));
      readline.createInterface({ input: proc.stdout }).on('line', handleLine);
      readline.createInterface({ input: proc.stderr }).on('line', (l) => warn(`helper stderr: ${l}`));
      proc.on('error', (err) => warn(`helper failed to start: ${err.message}`));
      proc.on('exit', (code) => onExit(proc, code));
      log(`helper started, pid ${proc.pid}`);
      pushConfig();
    } catch (err) {
      setStatus('error', err.message);
      warn(err.message);
    } finally {
      starting = false;
    }
  }

  function onExit(proc, code) {
    if (child !== proc) return;
    child = null;
    status.pid = null;
    endLive();
    changed();
    if (!wanted()) return; // an intentional stop
    const now = Date.now();
    exits = [...exits.filter((t) => now - t < FAST_EXIT_WINDOW_MS), now];
    if (exits.length >= MAX_FAST_EXITS) {
      setStatus('error', `the helper exited ${exits.length} times in a minute (last code ${code}); not restarting. See the dashboard log for its stderr, then toggle desk dictation or the shortcuts to retry.`);
      warn(status.detail);
      return;
    }
    setStatus('stopped', `the helper exited with code ${code}; restarting in ${restartDelayMs / 1000} s`);
    warn(status.detail);
    scheduleRetry(restartDelayMs);
  }

  function stopChild() {
    clearTimeout(retryTimer);
    retryTimer = null;
    const proc = child;
    child = null;
    status.pid = null;
    endLive();
    if (!proc) return;
    // EOF is the helper's shutdown signal: it unhooks and closes the
    // microphone itself. The kill is only for a helper that will not go.
    proc.stdin.end();
    const killer = setTimeout(() => { try { proc.kill(); } catch { /* gone */ } }, 3_000);
    killer.unref?.();
    proc.on('exit', () => clearTimeout(killer));
  }

  /**
   * Bring the helper in line with the `desk` section and the shortcuts: with
   * neither on it stops; otherwise it starts or gets the changed config.
   * Nothing starts before the voice config has been seen once (`desk` is
   * where the sound theme lives). Called at boot and after every voice or
   * shortcuts save.
   * @param {any} [cfg] - the full voice config (readVoiceConfig); omitted on a retry
   */
  async function reconcile(cfg) {
    if (cfg) { desk = cfg.desk; pauseMs = cfg.input.silenceAfterSpeechMs; }
    if (!desk) return;
    status.enabled = dictationOn();
    if (!wanted()) {
      stopChild();
      exits = [];
      setStatus('off', '', { mic: null, hotkey: null, headset: null, chatHotkey: null, shortcuts: 0 });
      return;
    }
    if (platform !== 'win32') {
      setStatus('unsupported', 'Desk dictation and shortcuts need Windows: they hook the keyboard.');
      return;
    }
    for (const [on, key, what] of [[hotkeyOn(), desk.hotkey, 'hotkey'], [chatOn(), desk.chatHotkey, 'chat hotkey']]) {
      if (!on) continue;
      try {
        parseHotkey(key);
      } catch (err) {
        setStatus('error', `the stored ${what} is invalid: ${err.message}`);
        return;
      }
    }
    if (child) { pushConfig(); return; }
    if (starting || retryTimer) return;
    await startChild();
  }

  /**
   * Take a new shortcuts document (core/desk-shortcuts.js#readShortcuts, or
   * what writeShortcuts stored) and reconcile.
   * @param {{enabled: boolean, rows: any[]}} doc
   */
  async function reconcileShortcuts(doc) {
    shortcuts = { enabled: !!doc.enabled, rows: doc.rows };
    await reconcile();
  }

  return {
    reconcile,
    reconcileShortcuts,
    status: () => ({ ...status }),
    /**
     * Emits 'change' after every status mutation (the `desk-dictation` stream
     * topic) and 'delivery' after every composer-delivery change (`desk-delivery`).
     */
    events,
    deliveries,
    claim,
    settle,
    /**
     * Play one piece of a desk chat reply (PCM16 mono at `rate`) on this PC.
     * Pieces queue in order; a helper that is not running drops it (no reply
     * without the helper that heard the question).
     * @param {Buffer} pcm
     * @param {number} rate
     */
    speak: (pcm, rate) => send({ type: 'speak', pcm: pcm.toString('base64'), rate }),
    /** Stop the reply now and drop every queued piece. */
    stopSpeaking: () => send({ type: 'speak_stop' }),
    stop: () => {
      desk = null;
      stopChild();
      for (const d of pendingDeliveries.values()) clearTimeout(d.timer);
      pendingDeliveries.clear();
      tails.clear();
    },
  };
}
