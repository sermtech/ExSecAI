/**
 * pty-sessions.js -- the live PTYs, as the terminal HOST owns them.
 *
 * Everything that has to see the input and the output as they flow lives
 * here, in the host, because the host is where they flow: the PTY, its
 * server-side screen (terminal-emulator.js), the OSC 133/633 parser and the
 * activity it drives, `lastCommandLine` (the line the shell itself reported
 * accepting, OSC 633 E), the shell's real cwd (633 P), and whether Claude
 * Code is the running command. Checkpoints are written
 * HERE too (every 5 s while output changed, and when a shell ends), because
 * the host outlives the dashboard: a checkpoint written by the server would
 * stop the moment the server stopped.
 *
 * The dashboard never duplicates any of this. It mirrors what this table
 * reports (`onEvent`: output with a per-id seq, activity, exit -- its final
 * checkpoint already on disk) and owns the registry, the sockets and the
 * voice target.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as pty from 'node-pty';
import { TerminalEmulator } from '../server/lib/terminal-emulator.js';
import { writeCheckpoint } from '../server/lib/terminal-checkpoint.js';
import { clampGeometry, MAX_SNAPSHOT_JSON_BYTES } from './protocol.js';
import {
  shellLaunch,
  createOsc133Parser,
  initialActivity,
  reduceTerminalActivity,
  claudeProjectSlug,
  claudeSessionCandidates,
  pickClaudeResume,
} from '../server/lib/terminal-shell-integration.js';
import { AGENTS, agentCommand, resumeCommand, parseAgentSessionRecord, mayReplace } from '../../core/terminal-agents.js';
import { readAgentSession } from './agent-session.js';
import { taskkillTree } from '../../core/kill-tree.js';

export const CHECKPOINT_INTERVAL_MS = 5000;
/**
 * A transcript touched this long BEFORE the recorded claude start still counts:
 * the start is stamped when the C marker is parsed, slightly after the process began.
 */
const CLAUDE_START_SLACK_MS = 1000;

/** A refusal the host answers with `{ ok: false, error: { code, message } }`. */
export class HostOpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const noSession = (id) => new HostOpError('not_found', `No live terminal ${id}`);

/**
 * Shells whose exit node-pty has reported. Never signalled again: node-pty
 * closes a shell's process handle BEFORE it reports the exit (conpty.cc), so
 * from then on its pid may belong to another process. Filled by the first
 * onExit listener of each shell (spawn).
 * @type {WeakSet<import('node-pty').IPty>}
 */
const exitedShells = new WeakSet();

/** Past node-pty's own 5 s fallback for killing a console's processes. */
const REAP_MS = 6000;
/** Windows: the shell's output must have been quiet this long before its console is closed (quiesce)... */
const DRAIN_QUIET_MS = 200;
/** ...and the close waits at most this long for that quiet. */
const DRAIN_MAX_MS = 3000;

/**
 * End a shell, and make sure it ENDS. node-pty's Windows kill closes the
 * pseudoconsole at once but kills the console's processes only after an async
 * helper answers (a forked agent, 5 s fallback); when the console is already
 * broken -- a shell killed with a big paste still queued -- the helper fails,
 * and the host, which exits 100 ms after a shutdown, left the shell running
 * with no console (measured 2026-10-16: orphaned in 3 of 5 runs with 16-40 MB
 * queued). So a shell still running REAP_MS later is terminated by pid.
 * Not at once: terminating PowerShell by pid right after it spawned left
 * node-pty's console teardown holding the process open forever (measured: the
 * seeded-shell test never exited). Resolves when the shell is gone; the pid is
 * re-checked every 100 ms, so a pid that died is never killed (no reuse risk).
 * @param {import('node-pty').IPty} p
 * @returns {Promise<void>}
 */
async function killShell(p) {
  if (process.platform === 'win32') await quiesce(p);
  try { p.kill(); } catch { /* already dead */ }
  const deadline = Date.now() + REAP_MS;
  while (Date.now() < deadline) {
    if (exitedShells.has(p) || !pidAlive(p.pid)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (exitedShells.has(p) || !pidAlive(p.pid)) return;
  console.error(`[Host] Shell pid ${p.pid} was still running ${REAP_MS / 1000}s after its kill; terminating it`);
  try { process.kill(p.pid); } catch { /* already gone */ }
}

/**
 * Windows: stop a shell's output and drain it BEFORE its pseudoconsole is
 * closed. node-pty's kill calls ClosePseudoConsole on THIS thread, and on this
 * Windows (before 11 24H2) that call waits until conhost has written its last
 * output -- output only this thread reads (node-pty's reader worker pipes it
 * here with backpressure). Output backed up at the close (this thread busy
 * with a checkpoint pass or a burst through the emulator while a TUI repaints)
 * therefore blocked the host FOREVER: every terminal froze and the dashboard
 * could not boot (2026-11-28, twice, both closing a terminal running Pi;
 * reproduced with a 300 ms stall, test H6). So: end the shell's process tree
 * (taskkill, not on this thread), wait until the output has been quiet
 * DRAIN_QUIET_MS (at most DRAIN_MAX_MS), then close; what conhost still writes
 * then fits in the pipe buffers. Only a shell whose exit is not yet reported
 * is tree-killed (exitedShells); the window left is a shell that exited in the
 * microseconds before its report. Not covered: a console client OUTSIDE the
 * shell's tree (re-parented, or one left by a shell that already exited) that
 * keeps printing past DRAIN_MAX_MS -- logged, and that close can still block.
 * node-pty's bundled conpty.dll (`useConptyDll`) closes without the wait but
 * held every new shell's output ~3 s for an unanswered DA1 query.
 * @param {import('node-pty').IPty} p
 */
async function quiesce(p) {
  let last = Date.now();
  const sub = p.onData(() => { last = Date.now(); });
  try {
    if (!exitedShells.has(p) && pidAlive(p.pid)) await taskkillTree(p.pid).catch((err) => console.error(`[Host] Ending shell pid ${p.pid}'s process tree failed: ${err.message}`));
    const deadline = Date.now() + DRAIN_MAX_MS;
    while (Date.now() - last < DRAIN_QUIET_MS && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    if (Date.now() - last < DRAIN_QUIET_MS) console.error(`[Host] Output of shell pid ${p.pid} still flowing ${DRAIN_MAX_MS / 1000}s after its tree was ended; closing its console anyway`);
  } finally {
    sub.dispose();
  }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/**
 * node-pty (1.1.0) gives the Windows input pipe (`_agent.inSocket`) no 'error'
 * listener, so killing a shell with input still queued -- a big paste into a
 * program that is not reading -- raised `write EOF` as an UNCAUGHT exception
 * and ended the host with every shell in it (measured 2026-10-16, 40 MB into
 * `Start-Sleep`). The listener makes it one logged line for one shell. A
 * node-pty without that field fails the spawn loudly rather than run unguarded
 * (the host's code hash includes node-pty's version, so an upgrade shows up).
 * @param {import('node-pty').IPty} ptyProcess
 * @param {string} id
 */
function guardInputPipe(ptyProcess, id) {
  if (process.platform !== 'win32') return; // one socket both ways, which node-pty already guards
  const input = /** @type {any} */ (ptyProcess)._agent?.inSocket;
  if (!input || typeof input.on !== 'function') {
    try { ptyProcess.kill(); } catch { /* already dead */ }
    throw new Error('node-pty internals changed: no _agent.inSocket to guard (terminal-host/pty-sessions.js#guardInputPipe); refusing to run a shell whose input errors would crash the host');
  }
  input.on('error', (/** @type {Error} */ err) => console.error(`[Host] Input to ${id} failed: ${err.message}`));
}

/**
 * @typedef {Object} PtySession
 * @property {import('node-pty').IPty} pty
 * @property {TerminalEmulator} emulator
 * @property {string} cwd
 * @property {number} cols
 * @property {number} rows
 * @property {{ name: string, workspaceId: string | null }} meta - for the checkpoint record only
 * @property {boolean} outputChanged - set on every chunk, cleared when a checkpoint write starts
 * @property {string | null} lastCommandLine - the last line the shell reported accepting
 *   (633 E then 133 C); a start carries the checkpoint's until a command supersedes it
 * @property {string | null} pendingLine - the 633 E line waiting for its C
 * @property {string | null} shellCwd - the shell's working directory from its last prompt (633 P)
 * @property {{ feed: (chunk: string) => import('../server/lib/terminal-shell-integration.js').Osc133Marker[] }} markers
 * @property {boolean} integrated
 * @property {{ agent: AgentName, invocation: string, startedAt: number, sessionId: string | null, direct: boolean, cwd: string,
 *   record: AgentRecord | null } | null} agent
 *   - a coding agent (terminal-agents.js) as the running command: `direct` when the accepted line
 *   itself named the session; `record` the hook record accepted for THIS invocation
 * @property {ResumeRecord | null} carriedResume - the checkpoint's resume record, kept until a command supersedes it
 * @property {import('../server/lib/terminal-shell-integration.js').TerminalActivity} activity
 */

/** @typedef {'claude' | 'codex' | 'opencode' | 'pi'} AgentName */
/** @typedef {{ agent: AgentName, sessionId: string, sessionFile: string | null, cwd: string, source: string, at: number }} AgentRecord */
/** @typedef {{ kind: AgentName, command: string, cwd?: string }} ResumeRecord */

/**
 * A checkpoint's `lastCommandLine` and `resume` as a new shell's starting
 * values. The checkpoint file is a trust boundary: anything malformed is null.
 * @param {unknown} initial
 * @returns {{ lastCommandLine: string | null, resume: ResumeRecord | null }}
 */
function carried(initial) {
  const i = /** @type {any} */ (initial) ?? {};
  const r = i.resume;
  const resume = r && Object.hasOwn(AGENTS, r.kind) && typeof r.command === 'string' && r.command
    ? { kind: /** @type {AgentName} */ (r.kind), command: r.command, ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {}) }
    : null;
  return { lastCommandLine: typeof i.lastCommandLine === 'string' ? i.lastCommandLine : null, resume };
}

export class PtySessionTable {
  /**
   * @param {{ terminalsDir: string, claudeProjectsDir: string,
   *           onEvent: (event: { event: string, id: string, [k: string]: unknown }) => void }} opts
   */
  constructor({ terminalsDir, claudeProjectsDir, onEvent }) {
    this._dir = terminalsDir;
    this._claudeProjectsDir = claudeProjectsDir;
    this._emit = onEvent;
    /** @type {Map<string, PtySession>} */
    this.sessions = new Map();
    /** Per-id output counter; survives a re-spawn under the same id so seq never repeats. */
    this._seq = new Map();
    /** @type {Promise<void> | null} the checkpoint pass in flight, so two never overlap */
    this._checkpointRun = null;
    /**
     * Ends in flight (`_end`: removed from `sessions`, final checkpoint not
     * yet written). A kill that finds the session gone waits for its end, so
     * the server's folder delete after a close always lands AFTER the write.
     * @type {Map<string, Promise<void>>}
     */
    this._ending = new Map();
    /** @type {Set<Promise<void>>} shells killed and not yet confirmed gone (killShell); shutdown waits for them */
    this._reaping = new Set();
    this._timer = setInterval(() => {
      // A pass still serializing skips this tick rather than racing it: two
      // overlapping passes could land an older snapshot after a newer one.
      if (!this._checkpointRun) this.checkpoint(false).catch((err) => console.error('[Host] checkpoint pass failed:', err.message));
    }, CHECKPOINT_INTERVAL_MS);
    this._timer.unref();
  }

  get size() { return this.sessions.size; }

  /** @private */
  _get(id) {
    const s = this.sessions.get(id);
    if (!s) throw noSession(id);
    return s;
  }

  /** Kill a shell and track it until it is gone. @private */
  _reap(p) {
    const r = killShell(p);
    this._reaping.add(r);
    r.finally(() => this._reaping.delete(r));
    return r;
  }

  /** @private */
  _setActivity(id, session, event) {
    const next = reduceTerminalActivity(session.activity, event, Date.now());
    if (next === session.activity) return;
    session.activity = next;
    this._emit({ event: 'activity', id, activity: next });
  }

  /**
   * One marker. P records the shell's cwd; E holds the accepted line for its
   * C; C commits it as `lastCommandLine` (null when the shell sent no E --
   * never a guess), supersedes any carried resume, and starts tracking Claude
   * Code when the line runs it (until its D). Then the activity moves.
   * @private
   */
  _onMarker(id, session, marker) {
    if (marker.kind === 'P') {
      session.shellCwd = marker.cwd ?? null;
      return;
    }
    if (marker.kind === 'E') {
      session.pendingLine = marker.commandLine ?? null;
      return;
    }
    if (marker.kind === 'C') {
      const line = session.pendingLine;
      session.pendingLine = null;
      session.lastCommandLine = line;
      session.carriedResume = null;
      const cmd = line ? agentCommand(line) : null;
      session.agent = cmd
        ? { agent: cmd.agent, invocation: cmd.invocation, startedAt: Date.now(), sessionId: cmd.sessionId, direct: cmd.sessionId !== null, cwd: session.shellCwd ?? session.cwd, record: null }
        : null;
    } else if (marker.kind === 'D') {
      session.agent = null;
    }
    this._setActivity(id, session, { type: 'marker', marker });
  }

  /**
   * Spawn a shell for `id`. With `replace`, an existing shell under that id is
   * killed AFTER the new one started (a spawn failure leaves the old one
   * running), silently: its late output and its exit are ignored. With
   * `seed`, the screen starts with that history above a divider; the PTY
   * never receives those bytes. With `initial` (a stopped terminal's
   * checkpoint), its `lastCommandLine` and `resume` stay recorded until the
   * new shell accepts a command, so a start whose retype failed (no prompt in
   * time) or that typed nothing does not lose how to rerun or resume.
   * @param {{ id: string, cwd: string, cols: number, rows: number,
   *           seed?: { ansi: string, savedAt: number | null } | null,
   *           initial?: { lastCommandLine?: unknown, resume?: unknown } | null,
   *           meta?: { name?: string, workspaceId?: string | null }, replace?: boolean }} p
   */
  spawn({ id, cwd, cols, rows, seed = null, initial = null, meta = {}, replace = false }) {
    const old = this.sessions.get(id);
    if (old && !replace) throw new HostOpError('exists', `Terminal ${id} already has a shell`);
    const { shell, args, integrated } = shellLaunch();
    // The agent hooks (agent-session-hook.js) write their session id into this
    // terminal's folder; the folder must exist before an agent can start.
    const terminalDir = path.join(this._dir, id);
    fsp.mkdir(terminalDir, { recursive: true })
      .catch((err) => console.error(`[Host] cannot create ${terminalDir}; agent session ids will not be recorded:`, err.message));
    const env = { ...process.env, EXSECAI_TERMINAL_ID: id, EXSECAI_TERMINAL_DIR: terminalDir };
    const ptyProcess = pty.spawn(shell, args, { name: 'xterm-256color', cols, rows, cwd, env });
    ptyProcess.onExit(() => exitedShells.add(ptyProcess)); // first listener: before anything reacts to the exit
    guardInputPipe(ptyProcess, id);
    const emulator = new TerminalEmulator({ cols, rows });
    // Seeded before any PTY output can arrive; output during the seed is held
    // by the emulator and parsed after it, in order.
    if (seed) emulator.seed(seed.ansi, seed.savedAt);
    const start = carried(initial);
    /** @type {PtySession} */
    const session = {
      pty: ptyProcess,
      emulator,
      cwd,
      cols,
      rows,
      meta: { name: typeof meta.name === 'string' ? meta.name : id, workspaceId: meta.workspaceId ?? null },
      outputChanged: false,
      lastCommandLine: start.lastCommandLine,
      pendingLine: null,
      shellCwd: null,
      markers: createOsc133Parser(),
      integrated,
      agent: null,
      carriedResume: start.resume,
      activity: initialActivity(),
    };
    ptyProcess.onData((data) => {
      // A replaced or killed PTY's late output is inert: it must neither
      // reach the screen nor move the status of a new shell under the same id.
      if (this.sessions.get(id) !== session) return;
      emulator.write(data);
      session.outputChanged = true;
      // Observe only: the markers stay in the stream, xterm ignores unknown OSC.
      for (const marker of session.markers.feed(data)) this._onMarker(id, session, marker);
      const seq = (this._seq.get(id) ?? 0) + 1;
      this._seq.set(id, seq);
      this._emit({ event: 'output', id, seq, data });
    });
    ptyProcess.onExit(({ exitCode }) => {
      if (this.sessions.get(id) !== session) return;
      console.log(`[Host] PTY ${id} exited (code ${exitCode})`);
      this._end(id, session, exitCode, 'pty-exit').catch((err) => console.error(`[Host] ending ${id} failed:`, err.message));
    });
    this.sessions.set(id, session);
    if (old) {
      this._reap(old.pty);
      old.emulator.dispose();
    }
    console.log(`[Host] Spawned ${id} (pid ${ptyProcess.pid}, cwd: ${cwd})${old ? ' replacing the previous shell' : ''}`);
    this._emit({ event: 'activity', id, activity: session.activity });
    return { pid: ptyProcess.pid, seq: this._seq.get(id) ?? 0, activity: session.activity };
  }

  /**
   * End a shell and KEEP its record: the final checkpoint is captured from
   * the screen as it is now and written, THEN the exit event is sent (the
   * client reads the checkpoint from disk), then the PTY is killed. Used for a
   * shell that exited by itself, a kill with `keep`, and the host shutting
   * down. Registered in `_ending` until done (see kill).
   * @private
   */
  _end(id, session, exitCode, reason) {
    this.sessions.delete(id);
    const done = (async () => {
      try {
        // 'exit' only when the shell ended on its own; a kill or the host's shutdown is an interruption (null).
        writeCheckpoint(this._dir, id, await this._checkpointData(id, session, reason === 'pty-exit' ? 'exit' : null));
      } catch (err) {
        console.error(`[Host] Failed to write the final checkpoint for ${id}:`, err.message);
      } finally {
        session.emulator.dispose();
      }
      // Not awaited: a shell takes seconds to die after its console closes, and
      // only the host's own exit must wait for that (shutdown awaits _reaping).
      this._reap(session.pty);
      this._emit({ event: 'exit', id, exitCode, reason });
    })();
    this._ending.set(id, done);
    done.finally(() => { if (this._ending.get(id) === done) this._ending.delete(id); });
    return done;
  }

  /**
   * Kill a shell. `keep` (a stop that leaves a stopped row) writes the final
   * checkpoint and emits exit; otherwise (a CLOSE) nothing is written and no
   * event is sent -- the client already forgot the terminal and deletes its
   * folder once this resolves, which is why no write may follow it. A session
   * already ENDING (its shell exited a moment ago, its final checkpoint not
   * yet written) is waited for, then answered as ended: answering not_found at
   * once let the client delete the folder and the end then rewrite it, so the
   * closed terminal came back at the next boot.
   * @param {{ id: string, keep?: boolean, reason?: string }} p
   */
  async kill({ id, keep = false, reason = 'killed' }) {
    const session = this.sessions.get(id);
    if (!session) {
      const ending = this._ending.get(id);
      if (!ending) throw noSession(id);
      await ending;
      return { ended: true };
    }
    if (keep) {
      await this._end(id, session, -1, reason);
      return {};
    }
    this.sessions.delete(id);
    this._reap(session.pty);
    session.emulator.dispose();
    console.log(`[Host] Killed ${id} (${reason})`);
    return {};
  }

  /** @param {{ id: string, data: string }} p */
  write({ id, data }) {
    const session = this._get(id);
    if (typeof data !== 'string') throw new HostOpError('bad_request', 'write needs string data');
    session.pty.write(data);
    return {};
  }

  /** @param {{ id: string, cols: number, rows: number }} p */
  resize({ id, cols, rows }) {
    const session = this._get(id);
    const size = clampGeometry(cols, rows);
    session.pty.resize(size.cols, size.rows);
    session.emulator.resize(size.cols, size.rows);
    session.cols = size.cols;
    session.rows = size.rows;
    return size;
  }

  /**
   * The serialized screen and the seq it covers. The seq is read at the
   * emulator's read point (terminal-emulator.js#snapshot `mark`): every output
   * event with seq <= it was written to the emulator before that point, and
   * the serialization holds exactly those, so a client drops events <= seq
   * and keeps the rest -- no gap, no duplicate. Bounded to
   * MAX_SNAPSHOT_JSON_BYTES (oldest history dropped, loudly), so the reply
   * never exceeds the pipe's line limit.
   * @param {{ id: string }} p
   */
  async snapshot({ id }) {
    const session = this._get(id);
    const snap = await session.emulator.snapshot({ maxBytes: MAX_SNAPSHOT_JSON_BYTES, mark: () => this._seq.get(id) ?? 0 });
    return { ansi: snap.ansi, cols: snap.cols, rows: snap.rows, seq: /** @type {number} */ (snap.mark) };
  }

  /** @param {{ id: string }} p */
  async lines({ id }) {
    return { lines: await this._get(id).emulator.lines() };
  }

  /** @param {{ id: string, name?: string, workspaceId?: string | null }} p */
  meta({ id, name, workspaceId }) {
    const session = this._get(id);
    if (typeof name === 'string') session.meta.name = name;
    if (workspaceId !== undefined) session.meta.workspaceId = workspaceId;
    return {};
  }

  list() {
    return [...this.sessions].map(([id, s]) => ({
      id, pid: s.pty.pid, cwd: s.cwd, cols: s.cols, rows: s.rows, activity: s.activity, seq: this._seq.get(id) ?? 0,
    }));
  }

  /**
   * A live session as a checkpoint: NORMAL-buffer history (bounded like a
   * snapshot) and, while Claude Code is the running command, how to resume it.
   * `endedBy` is null while the shell lives (and when it was interrupted), 'exit'
   * when it ended on its own; a checkpoint without the key is unknown.
   * @param {'exit' | null} [endedBy]
   * @private
   */
  async _checkpointData(id, session, endedBy = null) {
    const [history, resume] = await Promise.all([
      session.emulator.historySnapshot({ maxBytes: MAX_SNAPSHOT_JSON_BYTES }),
      this._agentResume(id, session),
    ]);
    return {
      name: session.meta.name,
      workspaceId: session.meta.workspaceId,
      cwd: session.cwd,
      cols: history.cols,
      rows: history.rows,
      lastCommandLine: session.lastCommandLine ?? null,
      savedAt: Date.now(),
      snapshotAnsi: history.ansi,
      resume,
      endedBy,
    };
  }

  /**
   * How to resume the coding agent this terminal is running (with the folder
   * it runs in -- a resume must start there, since agents key sessions by
   * folder), or the carried record from the checkpoint this shell started
   * from, or null. Reads the disk, so it runs at checkpoint time, never on the
   * output path.
   *
   * The agent's own hook record (`agent-session.json`, written by
   * agent-session-hook.js) wins when it is for this agent and written after
   * this invocation started. Inside one invocation the FIRST such record
   * sticks: a later one replaces it only when its source is one the agent
   * uses for a new conversation in the same process (`mayReplace`: /clear,
   * resume...), so an agent started by this agent's own tools (`claude -p`
   * from Claude's Bash tool) cannot take the terminal's conversation.
   * Without a record: the id the accepted line named, else for Claude the
   * transcript guess (a transcript another live Claude terminal in the same
   * folder already resolved to is that terminal's), else nothing.
   * @param {string} id
   * @param {PtySession} session
   * @private
   * @returns {Promise<ResumeRecord | null>}
   */
  async _agentResume(id, session) {
    const a = session.agent;
    if (!a) return session.carriedResume;
    const raw = await readAgentSession(path.join(this._dir, id));
    const rec = raw ? parseAgentSessionRecord(raw) : null;
    if (raw && !rec) console.error(`[Host] ${id}: ignoring a malformed agent-session.json`);
    if (session.agent === a && rec && rec.agent === a.agent && rec.at >= a.startedAt - CLAUDE_START_SLACK_MS
        && rec.sessionId !== a.record?.sessionId && (!a.record || mayReplace(a.agent, rec.source))) {
      a.record = rec;
      a.sessionId = rec.sessionId;
    }
    if (a.record) {
      return { kind: a.agent, command: resumeCommand(a.agent, a.invocation, { sessionId: a.record.sessionId, sessionFile: a.record.sessionFile ?? undefined }), cwd: a.record.cwd };
    }
    if (a.direct && a.sessionId) {
      const target = a.agent === 'pi' && a.sessionId.toLowerCase().endsWith('.jsonl') ? { sessionFile: a.sessionId } : { sessionId: a.sessionId };
      return { kind: a.agent, command: resumeCommand(a.agent, a.invocation, target), cwd: a.cwd };
    }
    if (a.agent !== 'claude') return null;
    const slug = claudeProjectSlug(a.cwd).toLowerCase();
    /** @type {Set<string>} */
    const claimed = new Set();
    for (const other of this.sessions.values()) {
      if (other === session || other.agent?.agent !== 'claude' || !other.agent.sessionId) continue;
      if (claudeProjectSlug(other.agent.cwd).toLowerCase() === slug) claimed.add(other.agent.sessionId);
    }
    const candidates = await claudeSessionCandidates({
      projectsDir: this._claudeProjectsDir,
      cwd: a.cwd,
      since: a.startedAt - CLAUDE_START_SLACK_MS,
    });
    const picked = pickClaudeResume(a.invocation, candidates, claimed);
    if (session.agent === a && !a.record) a.sessionId = picked.sessionId;
    return { kind: 'claude', command: picked.command, cwd: a.cwd };
  }

  /**
   * Write a checkpoint for every live session whose output changed since its
   * last write (every session with `force`). A session that ended or was
   * replaced while it was being serialized is NOT written: its own end owns
   * the file, and a close may already have deleted the folder.
   * @param {boolean} force
   */
  async checkpoint(force) {
    while (this._checkpointRun) await this._checkpointRun;
    const jobs = [];
    for (const [id, session] of this.sessions) {
      if (!force && !session.outputChanged) continue;
      // Cleared BEFORE the async snapshot, so output arriving during it re-arms the next pass.
      session.outputChanged = false;
      jobs.push((async () => {
        try {
          const data = await this._checkpointData(id, session);
          if (this.sessions.get(id) !== session) return;
          writeCheckpoint(this._dir, id, data);
        } catch (err) {
          console.error(`[Host] Failed to write checkpoint for ${id}:`, err.message);
        }
      })());
    }
    const run = Promise.all(jobs).then(() => {});
    this._checkpointRun = run;
    try { await run; } finally { if (this._checkpointRun === run) this._checkpointRun = null; }
    return { written: jobs.length };
  }

  /**
   * End every shell, keeping each record (final checkpoint written, exit
   * event sent with reason `host-restart`). Resolves when all have landed.
   */
  async shutdown() {
    clearInterval(this._timer);
    if (this._checkpointRun) await this._checkpointRun;
    const ends = [...this.sessions].map(([id, s]) => this._end(id, s, -1, 'host-restart'));
    await Promise.all([...ends, ...this._ending.values()]);
    // Every shell confirmed gone before the host exits (killShell): a host that exits first can orphan one.
    await Promise.all([...this._reaping]);
    return { ended: ends.length };
  }
}
