import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import { resolveWithin, PathEscapeError } from '../../../core/safe-path.js';
import { toTerminalInput, TERMINAL_CONTROL_KEYS } from '../../../core/terminal-dictation.js';
import {
  readCheckpointAsync,
  deleteCheckpoint,
  listCheckpoints,
  pruneOldCheckpoints,
  SEVEN_DAYS_MS,
} from './terminal-checkpoint.js';
import { TerminalRegistry, TERMINAL_COLORS, removeTabFromLayout } from './terminal-registry.js';
import { initialActivity, reduceTerminalActivity, isAtPrompt } from './terminal-shell-integration.js';
import { HostClient, GONE, UNRESPONSIVE, STUCK_AFTER_TIMEOUTS, isTerminalHostProcess } from '../../terminal-host/client.js';
import { taskkillTree, killTree } from '../../../core/kill-tree.js';
import { PROTOCOL_VERSION, computeCodeHash, clampGeometry, hostPaths, splitForWrite } from '../../terminal-host/protocol.js';

/** How long a rerun/resume waits for the new shell's first prompt before refusing to type. */
const PROMPT_WAIT_MS = 30_000;
const NAME_MAX = 40;
/** Geometry of a shell spawned with no client attached yet; resized on attach. */
const DETACHED_COLS = 120;
const DETACHED_ROWS = 30;
/**
 * Crash-loop brake for the terminal host: at most this many automatic
 * respawns in RESPAWN_WINDOW_MS. Only a host that is really GONE (the pipe
 * refuses: ENOENT / ECONNREFUSED) counts; a dropped connection to a live host
 * is a reconnect, not a respawn. Past it the host stays down and every PTY
 * operation answers 503 until `POST /api/terminal/host/restart`.
 */
const MAX_HOST_RESPAWNS = 3;
const RESPAWN_WINDOW_MS = 60_000;
/**
 * Reconnects to a live host per RESPAWN_WINDOW_MS before giving up. A dropped
 * pipe is normally a one-off (a client that fell behind the host's backlog
 * cutoff); dozens a minute means something keeps killing it, and looping
 * would hide that.
 */
const MAX_HOST_RECONNECTS = 10;
/** How long a host told to exit gets before a restart reports it still running. */
const HOST_EXIT_WAIT_MS = 10_000;

/**
 * A host that is running but stuck: a connect or hello it never completes
 * (UNRESPONSIVE), or a request on a fresh connection it never answers.
 * @param {any} err
 */
const isStuck = (err) => err?.code === UNRESPONSIVE || err?.code === 'host_timeout';
/** How long a connected host gets to answer one request before a restart treats it as stuck. */
const HOST_PROBE_MS = 5000;

/** Per project (one workspace id, or General = null), live AND stopped. Owner decision 2026-10-14. */
export const MAX_TERMINALS_PER_PROJECT = 16;

/** Project key of the no-workspace project; its terminals carry `workspaceId: null`. */
export const GENERAL_KEY = 'general';

/**
 * Reasons a shell can end and its terminal STAY registered (a stopped row).
 * Every other reason passed to destroySession is a close. `stop` ends a shell
 * on request (tests, tooling); `pty-exit`, `host-restart` and `host-lost` come
 * from the host.
 */
const KEEP_REASONS = new Set(['stop', 'pty-exit', 'host-restart', 'host-lost']);

/**
 * A refusal with an HTTP status and the JSON body to answer with. Routes send
 * `body` as-is, so the contract's shapes (`{ error: 'terminal_cap', max }`) are
 * defined here, once.
 */
export class TerminalError extends Error {
  /**
   * @param {number} status
   * @param {{ error: string, [k: string]: unknown }} body
   */
  constructor(status, body) {
    super(body.error);
    this.name = 'TerminalError';
    this.status = status;
    this.body = body;
  }
}

const notFound = (id) => new TerminalError(404, { error: `No terminal ${id}`, code: 'not_found' });

/** A name a user may set: trimmed, capped at NAME_MAX; '' when nothing usable. */
function cleanName(name) {
  return typeof name === 'string' ? name.trim().slice(0, NAME_MAX) : '';
}

/**
 * A spawn target must be a directory that exists NOW. node-pty throws
 * synchronously on a missing cwd ("error code: 267" on win32), so this is
 * asked first and answered as a 400 rather than a failed spawn.
 */
async function assertDirectory(cwd, code = 'cwd_missing') {
  let st;
  try {
    st = await fs.stat(cwd);
  } catch (err) {
    if (err.code === 'ENOENT') throw new TerminalError(400, { error: `Project directory not found: ${cwd}`, code });
    throw err;
  }
  if (!st.isDirectory()) throw new TerminalError(400, { error: `Not a directory: ${cwd}`, code });
}

/**
 * "Open terminal here": a PROJECT-RELATIVE folder resolved inside the project
 * (`resolveWithin` refuses absolute paths, `..` escapes and junctions that point
 * out), then required to be an existing directory. Every refusal is 400
 * `bad_subdir`, raised before anything is spawned or registered.
 * @param {string} projectDir
 * @param {unknown} subdir
 * @returns {Promise<string>} the absolute folder
 */
async function resolveSubdir(projectDir, subdir) {
  let target;
  try {
    target = resolveWithin(projectDir, /** @type {string} */ (subdir));
  } catch (err) {
    if (!(err instanceof PathEscapeError)) throw err;
    throw new TerminalError(400, { error: `Folder ${JSON.stringify(subdir)} refused: ${err.message}`, code: 'bad_subdir' });
  }
  await assertDirectory(target, 'bad_subdir');
  return target;
}

/**
 * A saved checkpoint's history as ANSI to lay under a new shell: the
 * serialized screen (`snapshotAnsi`), or an OLD checkpoint's raw byte ring.
 * @param {import('./terminal-checkpoint.js').TerminalCheckpoint | null | undefined} cp
 */
function historyOf(cp) {
  if (!cp) return '';
  if (typeof cp.snapshotAnsi === 'string') return cp.snapshotAnsi;
  return Buffer.from(cp.scrollbackBase64 ?? '', 'base64').toString('utf8');
}

/**
 * The server's MIRROR of one live shell. The shell itself, its screen, its
 * OSC 133 activity and its command tracking live in the terminal HOST
 * (scripts/dashboard/terminal-host/); this holds only what the server needs
 * to fan output out to sockets.
 * @typedef {Object} TerminalSession
 * @property {number | null} pid - the shell's pid, as the host reported it
 * @property {string} cwd
 * @property {number} cols
 * @property {number} rows
 * @property {Set<import('ws').WebSocket>} clients
 * @property {Map<import('ws').WebSocket, (snapshot: { ansi: string, cols: number, rows: number }) => void>} replayers
 *   - how each socket is sent a replay, kept so a reconnect to the host can resync every view
 * @property {Map<import('ws').WebSocket, Array<{ seq: number, data: string }>>} pendingReplays - output held for a socket whose snapshot is in flight
 * @property {number} generation - bumped when a restart replaces the shell, so an in-flight replay of the old one is dropped
 * @property {number} lastActivity
 */

/**
 * Owns every terminal: the REGISTRY of terminals (which outlive their shells,
 * `terminal-registry.js`), the sockets watching them, the voice target and the
 * activity topic. The SHELLS live in a separate, detached terminal host
 * process (scripts/dashboard/terminal-host/host.js), reached over a named
 * pipe, so a dashboard restart does not end them: on boot the manager
 * reconnects, lists the host's shells and adopts them as live again.
 *
 * A terminal is registered from creation until it is CLOSED. Its id is the
 * host's session id and its checkpoint folder name, and a new shell for a
 * stopped terminal re-spawns UNDER THE SAME ID. Nothing kills a shell for
 * being idle. Checkpoints are written by the host. Name and colour live in the
 * registry entry only. Specs: docs/plans/2026-10-14-project-terminals-spec.md,
 * docs/plans/2026-10-16-terminal-survival-plan.md.
 */
export class TerminalSessionManager {
  /**
   * @param {{ claudeProjectsDir?: string }} [opts] `claudeProjectsDir` is where
   *   Claude Code keeps transcripts (default `~/.claude/projects`), handed to
   *   a host this manager STARTS; tests pass a temp dir.
   */
  constructor({ claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects') } = {}) {
    /** @type {Map<string, TerminalSession>} live shells (mirrors of the host's) */
    this.sessions = new Map();
    this._claudeProjectsDir = claudeProjectsDir;
    /** Monotonic counter for default "T{n}" labels; at boot it starts past every registered "T{n}". */
    this._nameCounter = 1;
    /** @type {Set<() => void>} Listeners invoked whenever the terminal list (or metadata) changes. */
    this._changeListeners = new Set();
    /**
     * Fires 'change' whenever any terminal's activity changes, or a terminal is
     * added or removed -- the `terminal-activity` stream topic's emitter.
     */
    this.activityEvents = new EventEmitter();
    /**
     * Which session voice input addresses -- ONE id or null, held HERE beside
     * the sessions it names rather than in any client's pane/tab state, because
     * the microphone-holding tab (a phone) and the tab showing the terminal
     * are routinely different browsers. Runtime state, not config.
     * @type {string | null}
     */
    this._voiceTargetId = null;
    /**
     * The terminal last VIEWED in any client -- ONE id or null, held here for the
     * same reason as the voice target ("switch to terminal" opens it, from any
     * device). Runtime state, not config.
     * @type {string | null}
     */
    this._lastViewedId = null;
    /**
     * `<DATA_ROOT>/TERMINALS` (see workspace-context.js#terminalsDir). Absent
     * (no `configure({ terminalsDir })` call) means there is no host: the
     * registry is memory-only and any PTY operation is refused.
     * @type {string | null}
     */
    this._terminalsDir = null;
    this._registry = new TerminalRegistry(null);
    /**
     * The `terminal_auto_resume` setting ('off' | 'visible'), read per call so a
     * change lands at once. Unconfigured means 'off': nothing auto-resumes.
     * @type {() => string | Promise<string>}
     */
    this._autoResume = () => 'off';
    /** @type {Set<string>} ids with a start in flight, so two racing starts give ONE shell */
    this._starting = new Set();
    /**
     * The last checkpoint of each STOPPED terminal, loaded at boot or received
     * when its shell ended. A promise, because a terminal stopped by a lost
     * host is read back from disk. Resolves null when nothing was saved.
     * @type {Map<string, Promise<import('./terminal-checkpoint.js').TerminalCheckpoint | null>>}
     */
    this._stopped = new Map();
    /** @type {Map<string, import('./terminal-shell-integration.js').TerminalActivity>} */
    this._activity = new Map();
    /** @type {HostClient | null} */
    this._host = null;
    /** @type {number[]} when the host was automatically respawned, for the crash-loop brake */
    this._respawns = [];
    /** @type {number[]} when a dropped pipe was reconnected to a live host */
    this._reconnects = [];
    /** True once shutdownAll() ran: a disconnect then is ours, never a crash. */
    this._shutDown = false;
    /** @type {Promise<void> | null} a reconnect in flight */
    this._reconnecting = null;
  }

  // -------------------------------------------------------------------------
  // Boot and the host connection
  // -------------------------------------------------------------------------

  /**
   * Apply configuration. With `terminalsDir`, loads the registry, connects to
   * (or starts) the terminal host, adopts its live shells and recovers
   * stopped terminals; the returned promise settles when that is done, and
   * REJECTS on an unreadable registry or a host that will not start -- the
   * server must not start over either. A host that is running but STUCK is
   * ended and replaced (_endStuckHost); one that cannot be (not provably this
   * directory's host) leaves the server up with every terminal stopped and
   * PTY operations answering 503.
   * `getAutoResume` returns the `terminal_auto_resume` setting.
   * @param {{ terminalsDir?: string, getAutoResume?: () => string | Promise<string> }} opts
   * @returns {Promise<void>}
   */
  configure({ terminalsDir, getAutoResume } = {}) {
    if (getAutoResume) this._autoResume = getAutoResume;
    if (typeof terminalsDir !== 'string' || !terminalsDir) return Promise.resolve();
    this._terminalsDir = terminalsDir;
    this._registry = new TerminalRegistry(terminalsDir);
    return this._boot();
  }

  /**
   * Boot-time recovery. Load the registry; connect to the host and adopt its
   * shells; prune checkpoints older than 7 days that NO registered terminal
   * owns; ADOPT every remaining unregistered checkpoint (a checkpoint-only row
   * from before the registry) under its folder id; every registered terminal
   * with no live shell is a stopped row.
   * @private
   */
  async _boot() {
    await this._registry.load();
    try {
      await this._connectHost();
    } catch (err) {
      if (!isStuck(err)) throw err;
      const ended = await this._dropStuckHost(err).then(() => true, (/** @type {Error} */ e) => {
        console.error(`[TerminalMgr] ${e.message}. The dashboard starts WITHOUT a terminal host: every terminal is stopped until POST /api/terminal/host/restart.`);
        return false;
      });
      if (ended) await this._connectHost();
    }
    const dir = /** @type {string} */ (this._terminalsDir);
    const pruned = pruneOldCheckpoints(dir, SEVEN_DAYS_MS, Date.now(), (id) => this._registry.has(id) || this.sessions.has(id));
    for (const id of pruned) console.log(`[TerminalMgr] Pruned unregistered checkpoint ${id} (older than 7 days)`);
    let adopted = 0;
    for (const cp of listCheckpoints(dir)) {
      if (this.sessions.has(cp.sessionId)) continue;
      if (!this._registry.has(cp.sessionId)) {
        if (typeof cp.cwd !== 'string' || !cp.cwd) {
          console.error(`[TerminalMgr] Not adopting checkpoint ${cp.sessionId}: it records no cwd`);
          continue;
        }
        this._registry.set({
          id: cp.sessionId,
          workspaceId: typeof cp.workspaceId === 'string' && cp.workspaceId ? cp.workspaceId : null,
          name: cleanName(cp.name) || cp.sessionId.slice(0, 8),
          color: null,
          cwd: cp.cwd,
          createdAt: typeof cp.savedAt === 'number' ? cp.savedAt : Date.now(),
          createdBy: null,
        });
        adopted++;
      }
      this._stopped.set(cp.sessionId, Promise.resolve(cp));
    }
    for (const e of this._registry.list()) {
      if (!this.sessions.has(e.id)) this._activity.set(e.id, reduceTerminalActivity(initialActivity(), { type: 'exit' }, Date.now()));
      const m = /^T(\d+)$/.exec(e.name);
      if (m) this._nameCounter = Math.max(this._nameCounter, Number(m[1]) + 1);
    }
    if (adopted > 0) {
      console.log(`[TerminalMgr] Adopted ${adopted} unregistered checkpoint(s) into the registry`);
      await this._registry.save();
    }
    const stopped = this._registry.list().filter((e) => !this.sessions.has(e.id)).length;
    if (stopped > 0) console.log(`[TerminalMgr] ${stopped} stopped terminal(s) recovered from ${dir}`);
  }

  /**
   * Connect to the host (starting one when none answers, unless
   * `spawnIfAbsent` is false), compare its code with the code on disk, and
   * reconcile its shells with the registry (`_reconcile`).
   * @param {{ spawnIfAbsent?: boolean }} [opts]
   * @private
   */
  async _connectHost({ spawnIfAbsent = true } = {}) {
    const client = new HostClient({ terminalsDir: /** @type {string} */ (this._terminalsDir), claudeProjectsDir: this._claudeProjectsDir });
    client.on('event', (msg) => { if (this._host === client) this._onHostEvent(msg); });
    client.on('disconnect', ({ expected }) => { if (this._host === client) this._onHostDisconnect(expected); });
    client.on('stuck', () => { if (this._host === client) this._onHostStuck(client); });
    const hello = await client.connect({ spawnIfAbsent });
    this._host = client;
    try {
      const diskHash = await computeCodeHash();
      if (hello.codeHash !== diskHash) {
        console.warn(`[TerminalMgr] WARNING: the terminal host (pid ${hello.hostPid}) runs OLDER code than is on disk (host ${hello.codeHash.slice(0, 12)}, disk ${diskHash.slice(0, 12)}). Its shells keep running on it; POST /api/terminal/host/restart ends them (cold restore) and starts a fresh host.`);
      }
      await this._reconcile(client, hello);
    } catch (err) {
      // Not adopted: a host that answered the hello but not a request (isStuck) is the caller's to end.
      if (this._host === client) {
        this._host = null;
        client.expectClose();
        client.close();
      }
      throw err;
    }
  }

  /**
   * Make the mirrors match the host's shell list -- at boot, after a respawn,
   * and after a reconnect to a host that never died:
   *  - a host shell whose id is REGISTERED is live: an existing mirror keeps
   *    its sockets and each view is sent a fresh replay (output was lost while
   *    the pipe was down); otherwise a new mirror is made;
   *  - a mirror the host no longer has ended while the pipe was down: it
   *    becomes a stopped row with the checkpoint the host wrote for it;
   *  - a host shell NOT registered is killed and its checkpoint folder
   *    deleted: the registry is the record of which terminals exist, so a
   *    shell outside it was closed (or its creation never committed) while the
   *    server could not tell the host, and adopting it would resurrect a
   *    terminal the owner closed. One that ended before the kill arrived is
   *    already gone, which is fine.
   * @private
   */
  async _reconcile(client, hello) {
    const live = new Set(hello.sessions.map((s) => s.id));
    /** @type {string[]} */
    const orphans = [];
    let adopted = 0;
    let resynced = 0;
    for (const s of hello.sessions) {
      if (!this._registry.has(s.id)) { orphans.push(s.id); continue; }
      const mirror = this.sessions.get(s.id);
      if (mirror) {
        mirror.pid = s.pid;
        mirror.cols = s.cols;
        mirror.rows = s.rows;
        // Each view's output is held from NOW (before events resume) until its fresh replay.
        for (const ws of mirror.clients) {
          resynced++;
          this._replay(s.id, mirror, ws).catch((err) => this._replayFailed(s.id, ws, err));
        }
      } else {
        this.sessions.set(s.id, this._mirror(s.pid, s.cwd, s.cols, s.rows));
        this._stopped.delete(s.id);
        adopted++;
      }
      this._activity.set(s.id, s.activity);
    }
    let ended = 0;
    for (const id of [...this.sessions.keys()]) {
      if (live.has(id)) continue;
      ended++;
      this._endMirror(id, -1, 'pty-exit', () => this._readCheckpointLogged(id));
    }
    // Reconciled: activity that changed meanwhile now lands on these mirrors.
    client.startEvents();
    for (const id of orphans) {
      console.warn(`[TerminalMgr] Host shell ${id} is not in the registry (closed while the server was down); killing it`);
      try {
        await client.request('kill', { id, keep: false, reason: 'unregistered' });
      } catch (err) {
        if (err.code !== 'not_found') throw err; // it ended by itself meanwhile
      }
      this._deleteCheckpointLogged(id);
    }
    console.log(`[TerminalMgr] Connected to terminal host pid ${hello.hostPid}${client.spawnedPid ? ' (started now)' : ''}; ${adopted} live terminal(s) adopted, ${resynced} view(s) resynced, ${ended} ended while disconnected`);
    if (adopted > 0 || ended > 0 || hello.sessions.length > orphans.length) this._notifyChange();
  }

  /** @private */
  _mirror(pid, cwd, cols, rows) {
    return /** @type {TerminalSession} */ ({
      pid, cwd, cols, rows, clients: new Set(), replayers: new Map(), pendingReplays: new Map(), generation: 0, lastActivity: Date.now(),
    });
  }

  /** A terminal's checkpoint from disk; a read failure is logged and read as none. @private */
  _readCheckpointLogged(id) {
    return readCheckpointAsync(/** @type {string} */ (this._terminalsDir), id).catch((err) => {
      console.error(`[TerminalMgr] Could not read the checkpoint of ${id}:`, err.message);
      return null;
    });
  }

  /** The connected host, or a 503 naming why there is none. @private */
  _requireHost() {
    if (this._host?.connected) return this._host;
    if (!this._terminalsDir) throw new Error('Terminals are not configured: call configure({ terminalsDir }) first');
    throw new TerminalError(503, { error: 'The terminal host is not running; POST /api/terminal/host/restart starts it', code: 'host_down' });
  }

  /** Fire-and-forget a request whose failure can only be logged (input, resize). @private */
  _send(op, params) {
    const host = this._host;
    if (!host?.connected) {
      console.error(`[TerminalMgr] Dropped ${op} for ${params.id}: the terminal host is not connected`);
      return;
    }
    host.request(op, params).catch((err) => {
      if (err.code !== 'not_found') console.error(`[TerminalMgr] ${op} for ${params.id} failed:`, err.message);
    });
  }

  /** @private */
  _onHostEvent(msg) {
    if (msg.event === 'output') {
      const session = this.sessions.get(msg.id);
      if (!session) return;
      const json = JSON.stringify({ type: 'output', data: msg.data });
      for (const ws of session.clients) {
        const held = session.pendingReplays.get(ws);
        if (held) { held.push({ seq: msg.seq, data: msg.data }); continue; }
        try {
          if (ws.readyState === 1 /* WebSocket.OPEN */) ws.send(json);
        } catch { /* client gone, cleaned up on close */ }
      }
    } else if (msg.event === 'activity') {
      if (!this.sessions.has(msg.id)) return;
      this._activity.set(msg.id, msg.activity);
      this.activityEvents.emit('change');
    } else if (msg.event === 'exit') {
      // The host wrote the final checkpoint before sending this.
      this._endMirror(msg.id, msg.exitCode, msg.reason, () => this._readCheckpointLogged(msg.id));
    }
  }

  /**
   * A shell ended (host exit event, the shell ended while the pipe was down,
   * or the host itself is gone): the mirror goes, sockets are told, and a
   * still-registered terminal becomes a stopped row holding the checkpoint
   * `loadCheckpoint` reads (called only then, so a closed terminal's folder is
   * never read).
   * @param {() => Promise<import('./terminal-checkpoint.js').TerminalCheckpoint | null>} loadCheckpoint
   * @private
   */
  _endMirror(id, exitCode, reason, loadCheckpoint) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    if (this._voiceTargetId === id) this._voiceTargetId = null;
    if (this._lastViewedId === id) this._lastViewedId = null;
    const json = JSON.stringify({ type: 'exit', code: exitCode, reason });
    for (const ws of session.clients) {
      try { if (ws.readyState === 1) ws.send(json); } catch { /* ignore */ }
    }
    session.clients.clear();
    session.replayers.clear();
    session.pendingReplays.clear();
    console.log(`[TerminalMgr] Terminal ${id} ended (reason: ${reason})`);
    if (!this._registry.has(id)) return;
    this._stopped.set(id, loadCheckpoint());
    this._applyActivity(id, { type: 'exit' });
    this._notifyChange();
  }

  /**
   * The pipe closed. Expected (our shutdown or a host restart): nothing to do.
   * Otherwise it is NOT yet a dead host: a pipe also closes on an over-limit
   * line or when this server fell behind the host's backlog cutoff, with the
   * host and every shell alive. `_recover` decides.
   * @private
   */
  _onHostDisconnect(expected) {
    this._host = null;
    if (expected || this._shutDown) return;
    console.error('[TerminalMgr] The pipe to the terminal host closed unexpectedly; reconnecting');
    this._reconnecting = this._recover()
      .catch((err) => console.error('[TerminalMgr] Recovering the terminal host FAILED:', err.message))
      .finally(() => { this._reconnecting = null; });
  }

  /**
   * The connected host answered none of the last STUCK_AFTER_TIMEOUTS requests
   * and sent nothing in between: handled as a lost pipe. `_recover` tries a
   * fresh connection, and a host that does not answer that either is ended
   * and replaced (_endStuckHost). The old connection is dropped after.
   * @param {HostClient} client
   * @private
   */
  _onHostStuck(client) {
    console.error(`[TerminalMgr] The terminal host (pid ${client.hello?.hostPid}) answered none of the last ${STUCK_AFTER_TIMEOUTS} requests; reconnecting on a fresh connection`);
    this._onHostDisconnect(false);
    client.expectClose();
    client.close();
  }

  /**
   * After an unexpected disconnect: first reconnect WITHOUT starting a host.
   * A host that answers is the same host with the same shells -- everything
   * is re-adopted, nothing is stopped, views get a fresh replay (`_reconcile`).
   * Only a pipe that REFUSES (ENOENT / ECONNREFUSED) means the host is gone:
   * every terminal is stopped (cold restore from its last checkpoint) and a
   * host is respawned, at most MAX_HOST_RESPAWNS per RESPAWN_WINDOW_MS. A host
   * that is there but will not complete a hello is not respawned over (that
   * is how two hosts end up fighting over one data root): terminals are
   * stopped and it stays down until POST /api/terminal/host/restart -- unless
   * it is UNRESPONSIVE (stuck), which is ended (_endStuckHost) and respawned.
   * @private
   */
  async _recover() {
    const now = Date.now();
    this._reconnects = this._reconnects.filter((t) => now - t < RESPAWN_WINDOW_MS);
    if (this._reconnects.length >= MAX_HOST_RECONNECTS) {
      this._loseAll('host-lost');
      console.error(`[TerminalMgr] THE PIPE TO THE TERMINAL HOST DROPPED ${MAX_HOST_RECONNECTS + 1} TIMES WITHIN ${RESPAWN_WINDOW_MS / 1000}s; NOT RECONNECTING. Terminals are unavailable until POST /api/terminal/host/restart. See ${hostPaths(/** @type {string} */ (this._terminalsDir)).log}`);
      return;
    }
    this._reconnects.push(now);
    try {
      await this._connectHost({ spawnIfAbsent: false });
      console.log(`[TerminalMgr] Reconnected to the terminal host (pid ${this._host?.hello?.hostPid}); its shells were kept`);
      return;
    } catch (err) {
      if (isStuck(err)) {
        await this._dropStuckHost(err); // refused or failed: logged by _onHostDisconnect, the host stays down
      } else if (!GONE.has(err.code)) {
        this._loseAll('host-lost');
        console.error(`[TerminalMgr] The terminal host is there but did not answer a reconnect (${err.message}); terminals stopped and NOT respawning over it. POST /api/terminal/host/restart once it is dealt with.`);
        return;
      }
    }
    this._loseAll('host-lost');
    this._respawns = this._respawns.filter((t) => now - t < RESPAWN_WINDOW_MS);
    if (this._respawns.length >= MAX_HOST_RESPAWNS) {
      console.error(`[TerminalMgr] TERMINAL HOST DIED ${MAX_HOST_RESPAWNS + 1} TIMES WITHIN ${RESPAWN_WINDOW_MS / 1000}s; NOT RESPAWNING. Terminals are unavailable until POST /api/terminal/host/restart. See ${hostPaths(/** @type {string} */ (this._terminalsDir)).log}`);
      return;
    }
    this._respawns.push(now);
    await this._connectHost();
  }

  /** Every live terminal stopped, cold restore from its last checkpoint on disk. @private */
  _loseAll(reason) {
    const ids = [...this.sessions.keys()];
    if (ids.length) console.error(`[TerminalMgr] ${ids.length} terminal(s) stopped (${reason}); cold restore from their last checkpoint`);
    for (const id of ids) this._endMirror(id, -1, reason, () => this._readCheckpointLogged(id));
  }

  /**
   * The host as `GET /api/terminal/host` reports it. `stale` is recomputed
   * from the files on disk now, so an edit after boot shows up.
   */
  async getHostInfo() {
    const host = this._host;
    if (!host?.connected || !host.hello) {
      return { running: false, pid: null, version: PROTOCOL_VERSION, codeHash: null, stale: null, sessions: [] };
    }
    const diskHash = await computeCodeHash();
    return {
      running: true,
      pid: host.hello.hostPid,
      version: host.hello.version,
      codeHash: host.hello.codeHash,
      stale: host.hello.codeHash !== diskHash,
      sessions: [...this.sessions].map(([id, s]) => ({ id, pid: s.pid })),
    };
  }

  /**
   * End the host: it writes every shell's final checkpoint, sends their exit
   * events (each terminal becomes a stopped row) and exits. Resolves once the
   * pipe has closed. No host: nothing to do.
   */
  async shutdownHost() {
    const host = this._host;
    if (!host?.connected) return;
    const closed = new Promise((resolve) => host.once('disconnect', resolve));
    host.expectClose(); // the close that follows is ours, not a crash
    await host.request('shutdown', {}, { timeoutMs: 60_000 });
    await closed;
  }

  /**
   * `POST /api/terminal/host/restart`: end the current host (shells end, cold
   * restore from their final checkpoints) and start a fresh one. Also the way
   * back after the crash-loop brake gave up. A host this manager is not
   * connected to is reached first (a live host behind a tripped brake is the
   * normal case); one that is stuck is ended when it is provably this
   * directory's host (_endStuckHost), else NOT restarted and the answer says
   * so (503 `host_unresponsive`), and a host told to exit that is still
   * running after HOST_EXIT_WAIT_MS is a 500 `host_still_running` -- never a
   * "restart" that hands back the same pid.
   */
  async restartHost() {
    if (!this._terminalsDir) throw new Error('Terminals are not configured');
    if (this._reconnecting) await this._reconnecting;
    if (!this._host?.connected) {
      try {
        await this._connectHost({ spawnIfAbsent: false });
      } catch (err) {
        if (isStuck(err)) {
          await this._dropStuckHost(err);
        } else if (!GONE.has(err.code)) {
          const pid = await this._hostPidOnRecord();
          throw new TerminalError(503, {
            error: `The terminal host${pid ? ` (pid ${pid})` : ''} is running but will not answer (${err.message}); it was NOT restarted. End that process, then restart again.`,
            code: 'host_unresponsive',
          });
        }
        // No host at all: just start one.
      }
    }
    const current = this._host?.connected ? this._host : null;
    if (current && !(await hostAnswers(current))) {
      // Connected but stuck (a shutdown would only time out): the 'stuck' path may have taken it already.
      if (this._reconnecting) await this._reconnecting;
      if (this._host === current) {
        this._host = null;
        current.expectClose();
        current.close();
        await this._dropStuckHost(Object.assign(new Error(`The terminal host (pid ${current.hello?.hostPid}) answered no request within ${HOST_PROBE_MS / 1000}s`), { code: UNRESPONSIVE }));
      }
    }
    const oldPid = this._host?.connected ? /** @type {any} */ (this._host.hello).hostPid : null;
    if (oldPid !== null) {
      await this.shutdownHost();
      const deadline = Date.now() + HOST_EXIT_WAIT_MS;
      while (pidAlive(oldPid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      if (pidAlive(oldPid)) {
        throw new TerminalError(500, { error: `The terminal host (pid ${oldPid}) was told to exit but is still running after ${HOST_EXIT_WAIT_MS / 1000}s; no new host was started`, code: 'host_still_running' });
      }
    }
    this._respawns = [];
    this._reconnects = [];
    await this._connectHost();
    return this.getHostInfo();
  }

  /**
   * A host proven stuck (isStuck): every live terminal becomes a stopped row
   * (cold restore), then the host is ended (_endStuckHost, which throws when
   * it may not be).
   * @param {Error} err why it is stuck
   * @private
   */
  async _dropStuckHost(err) {
    console.error(`[TerminalMgr] ${err.message}`);
    this._loseAll('host-lost');
    await this._endStuckHost();
  }

  /**
   * End a host that is running but stuck: it serves none of its shells and
   * never exits by itself (2026-11-28: blocked forever inside a console close,
   * the dashboard could not boot). Only when its info file names a live
   * process whose command line is THIS directory's host.js; anything else is
   * refused and left running. Its whole process tree goes (a stuck conhost
   * outlived a plain kill of its host); its terminals were already stopped and
   * restore cold from their last checkpoints.
   * @private
   */
  async _endStuckHost() {
    const dir = /** @type {string} */ (this._terminalsDir);
    const pid = await this._hostPidOnRecord();
    if (pid === null) {
      throw new TerminalError(503, { error: `The terminal host for ${dir} is stuck, but ${hostPaths(dir).info} names no running process; nothing was ended`, code: UNRESPONSIVE });
    }
    const check = await isTerminalHostProcess(pid, dir);
    if (!check.matches) {
      throw new TerminalError(503, { error: `The terminal host for ${dir} is stuck, but pid ${pid} on record is not its host.js (${check.commandLine ?? 'no command line'}); it was NOT ended`, code: UNRESPONSIVE });
    }
    console.error(`[TerminalMgr] Ending the stuck terminal host (pid ${pid}) and every process under it; its terminals restore cold from their checkpoints`);
    if (process.platform === 'win32') {
      await taskkillTree(pid).catch((/** @type {Error} */ err) => console.error(`[TerminalMgr] ${err.message}`));
    } else {
      await killTree(pid, { graceMs: 1000 });
    }
    const deadline = Date.now() + HOST_EXIT_WAIT_MS;
    while (pidAlive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (pidAlive(pid)) {
      throw new TerminalError(500, { error: `The stuck terminal host (pid ${pid}) is still running ${HOST_EXIT_WAIT_MS / 1000}s after it was ended; no new host was started`, code: 'host_still_running' });
    }
  }

  /** The pid the host's info file names, if that process is running. @private */
  async _hostPidOnRecord() {
    try {
      const info = JSON.parse(await fs.readFile(hostPaths(/** @type {string} */ (this._terminalsDir)).info, 'utf8'));
      return Number.isInteger(info.pid) && pidAlive(info.pid) ? info.pid : null;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Checkpoints (written by the host)
  // -------------------------------------------------------------------------

  /**
   * Ask the host to write a checkpoint for every live shell whose output
   * changed since its last write, or every shell with `force`.
   * @param {{ force?: boolean }} [opts]
   */
  async checkpointNow({ force = false } = {}) {
    if (!this._host?.connected) return;
    await this._host.request('checkpoint', { force });
  }

  /** Write a checkpoint for every live shell now. */
  flushAllCheckpoints() {
    return this.checkpointNow({ force: true });
  }

  /** @private Deletion of a closed terminal's folder; a failure is logged, never thrown. */
  _deleteCheckpointLogged(id) {
    if (!this._terminalsDir) return;
    try { deleteCheckpoint(this._terminalsDir, id); } catch (err) {
      console.error(`[TerminalMgr] Failed to delete checkpoint ${id}:`, err.message);
    }
  }

  // -------------------------------------------------------------------------
  // Terminals
  // -------------------------------------------------------------------------

  /**
   * Type `text` once the session's shell shows its first prompt, so the line
   * lands where the host's command tracker records it (a resumed Claude must
   * be tracked as running Claude, or the next checkpoint forgets how to resume
   * it). Refuses rather than types blind: 504 `no_prompt` after
   * PROMPT_WAIT_MS, 409 `terminal_ended` when the shell ends first.
   * @private
   */
  async _typeAtPrompt(id, session, text) {
    await new Promise((resolve, reject) => {
      const done = () => { clearTimeout(timer); this.activityEvents.off('change', check); };
      const check = () => {
        if (this.sessions.get(id) !== session) {
          done();
          reject(new TerminalError(409, { error: 'The shell ended before its prompt appeared; nothing was typed', code: 'terminal_ended' }));
        } else if (isAtPrompt(this._activity.get(id))) {
          done();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        done();
        reject(new TerminalError(504, { error: `No prompt within ${PROMPT_WAIT_MS / 1000}s; nothing was typed`, code: 'no_prompt' }));
      }, PROMPT_WAIT_MS);
      this.activityEvents.on('change', check);
      check();
    });
    this.writeToSession(id, text);
  }

  /** Persist the registry without waiting; a failure is logged loudly. @private */
  _persist() {
    this._registry.save().catch((err) => {
      console.error('[TerminalMgr] Registry write FAILED:', err.message);
    });
  }

  /** @private */
  _applyActivity(id, event) {
    const prev = this._activity.get(id);
    const next = reduceTerminalActivity(prev ?? initialActivity(), event, Date.now());
    if (prev !== undefined && next === prev) return;
    this._activity.set(id, next);
    this.activityEvents.emit('change');
  }

  /**
   * Refuse a new terminal past the per-project cap. Stopped terminals count:
   * they are still the project's terminals until closed.
   * @param {string | null} workspaceId
   * @private
   */
  _assertCapacity(workspaceId) {
    const n = this._registry.list().filter((e) => e.workspaceId === workspaceId).length;
    if (n >= MAX_TERMINALS_PER_PROJECT) {
      throw new TerminalError(409, { error: 'terminal_cap', max: MAX_TERMINALS_PER_PROJECT });
    }
  }

  /**
   * Have the host spawn a shell for `id` and mirror it. The mirror exists
   * BEFORE the request goes out, so an exit event that arrives right behind
   * the spawn reply finds it. With `seed` (a stopped terminal's checkpoint)
   * the host's screen starts with that history and a divider.
   * @param {{ ansi: string, savedAt: number | null } | null} [seed]
   * @param {{ lastCommandLine: string | null, resume: unknown } | null} [initial] - values the host keeps until superseded
   * @private
   */
  async _spawn(id, cwd, cols, rows, seed = null, initial = null) {
    const host = this._requireHost();
    const e = this._registry.get(id);
    const session = this._mirror(null, cwd, cols, rows);
    this.sessions.set(id, session);
    let r;
    try {
      r = await host.request('spawn', { id, cwd, cols, rows, seed, initial, meta: { name: e?.name ?? id, workspaceId: e?.workspaceId ?? null } });
    } catch (err) {
      if (this.sessions.get(id) === session) this.sessions.delete(id);
      throw err;
    }
    session.pid = r.pid;
    if (this.sessions.get(id) === session) this._activity.set(id, r.activity);
    this.activityEvents.emit('change');
    return session;
  }

  /**
   * Create a terminal: register it and have the host spawn its shell. The
   * core of `createTerminal` (the REST door, which checks the directory
   * first); tests call it directly. `workspaceId` is stamped only when the
   * caller has already resolved the id to a known workspace.
   * @param {string} cwd Working directory for the shell
   * @param {number} cols Initial columns
   * @param {number} rows Initial rows
   * @param {{ name?: string, workspaceId?: string | null, createdBy?: string | null }} [options]
   * @returns {Promise<string>} the new terminal's id
   * @throws {TerminalError} 409 terminal_cap past the per-project cap, 503 host_down; the host's error when the shell cannot start
   */
  async createSession(cwd, cols = 80, rows = 24, options = {}) {
    const workspaceId = typeof options.workspaceId === 'string' && options.workspaceId
      ? options.workspaceId.slice(0, 64)
      : null;
    this._assertCapacity(workspaceId);
    this._requireHost();
    const id = randomUUID();
    const name = cleanName(options.name) || `T${this._nameCounter++}`;
    // Registered (in memory) first so the host's events for it are not
    // dropped; unregistered again when the spawn fails, recording nothing.
    const createdBy = typeof options.createdBy === 'string' ? options.createdBy : null;
    this._registry.set({ id, workspaceId, name, color: null, cwd, createdAt: Date.now(), createdBy });
    try {
      await this._spawn(id, cwd, cols, rows);
    } catch (err) {
      this._registry.delete(id);
      this._activity.delete(id);
      throw err;
    }
    this._persist();
    this._notifyChange();
    return id;
  }

  /**
   * REST create: the cap, then the directory, then the spawn (120x30, resized
   * on attach), answering only once the registry is on disk. With `subdir`
   * (project-relative, `undefined` = none) the shell starts in that folder and
   * it is the stored cwd, so start and restart reopen there.
   * @param {{ workspaceId: string | null, cwd: string, name?: string, subdir?: unknown, createdBy?: string | null }} spec
   * @returns {Promise<ReturnType<TerminalSessionManager['getTerminalRow']>>}
   */
  async createTerminal({ workspaceId, cwd, name, subdir, createdBy }) {
    this._assertCapacity(workspaceId);
    await assertDirectory(cwd);
    const target = subdir === undefined ? cwd : await resolveSubdir(cwd, subdir);
    const id = await this.createSession(target, DETACHED_COLS, DETACHED_ROWS, { name, workspaceId, createdBy });
    await this._registry.save();
    return this.getTerminalRow(id);
  }

  /**
   * Rename and/or recolour a terminal, live or stopped; on disk before it resolves.
   * @param {string} id
   * @param {{ name?: unknown, color?: unknown }} patch - an absent key is left alone
   */
  async updateTerminal(id, { name, color } = {}) {
    const e = this._registry.get(id);
    if (!e) throw notFound(id);
    const next = { ...e };
    if (name !== undefined) {
      const clean = cleanName(name);
      if (!clean) throw new TerminalError(400, { error: 'name must be a non-empty string', code: 'invalid_name' });
      next.name = clean;
    }
    if (color !== undefined) {
      if (color !== null && !TERMINAL_COLORS.includes(/** @type {string} */ (color))) {
        throw new TerminalError(400, { error: `color must be null or one of ${TERMINAL_COLORS.join(', ')}`, code: 'invalid_color' });
      }
      next.color = /** @type {string | null} */ (color);
    }
    if (name === undefined && color === undefined) {
      throw new TerminalError(400, { error: 'nothing to change: send name or color', code: 'nothing_to_change' });
    }
    this._registry.set(next);
    await this._registry.save();
    // The host stamps the name into checkpoints (read only to adopt a folder with no registry entry).
    if (name !== undefined && this.sessions.has(id)) this._send('meta', { id, name: next.name });
    this._notifyChange();
    return this.getTerminalRow(id);
  }

  /** A project's saved layout (opaque client JSON) or null. */
  getLayout(wsKey) {
    return this._registry.getLayout(wsKey);
  }

  /** Store a project's layout; on disk before it resolves. */
  async setLayout(wsKey, layout) {
    this._registry.setLayout(wsKey, layout);
    await this._registry.save();
  }

  /**
   * A new shell for a STOPPED terminal, under the SAME id, in its registered
   * cwd, its screen seeded with the saved history above a divider. With
   * `rerun`, then types the checkpoint's `lastCommandLine` + Enter (a null
   * command only starts the shell -- never invents one). With `resume`, types
   * the checkpoint's `resume.command` + Enter, and refuses with 400
   * `no_resume` (starting nothing) when it has none. Both wait for the new
   * shell's prompt first (`_typeAtPrompt`). With `auto` (the tile's
   * auto-resume) the eligibility rule is re-checked (409 `not_eligible`), then
   * it starts like `resume` when the checkpoint has a resume command and
   * otherwise only starts the shell -- never re-runs `lastCommandLine`.
   * Two starts of one id give ONE shell: the second gets 409 `terminal_alive`.
   * @param {string} id
   * @param {{ rerun?: boolean, resume?: boolean, auto?: boolean }} [opts]
   */
  async startTerminal(id, opts = {}) {
    const e = this._registry.get(id);
    if (!e) throw notFound(id);
    if (this.sessions.has(id) || this._starting.has(id)) throw new TerminalError(409, { error: 'Terminal is already running', code: 'terminal_alive' });
    this._starting.add(id);
    try {
      return await this._startStopped(id, e, opts);
    } finally {
      this._starting.delete(id);
    }
  }

  /** The body of startTerminal, run under its in-flight guard. @private */
  async _startStopped(id, e, { rerun = false, resume = false, auto = false }) {
    const cp = (await this._stopped.get(id)) ?? null;
    if (auto) {
      if (!(await this._eligibleForAutoResume(cp))) {
        throw new TerminalError(409, { error: 'This terminal is not eligible for auto-resume', code: 'not_eligible' });
      }
      resume = !!cp?.resume?.command;
    }
    if (resume && !cp?.resume?.command) {
      throw new TerminalError(400, { error: 'This terminal has nothing to resume', code: 'no_resume' });
    }
    // A resume starts where Claude ran (sessions are keyed by folder), which
    // after a `cd` is not the terminal's own folder.
    const cwd = resume && typeof cp?.resume?.cwd === 'string' && cp.resume.cwd ? cp.resume.cwd : e.cwd;
    await assertDirectory(cwd);
    if (this.sessions.has(id)) throw new TerminalError(409, { error: 'Terminal is already running', code: 'terminal_alive' });
    const seed = cp ? { ansi: historyOf(cp), savedAt: typeof cp.savedAt === 'number' ? cp.savedAt : null } : null;
    // Carried into the new shell, so a retype that fails below (no prompt in
    // time) or a start that types nothing still checkpoints how to rerun/resume.
    const initial = cp ? { lastCommandLine: cp.lastCommandLine ?? null, resume: cp.resume ?? null } : null;
    const session = await this._spawn(id, cwd, cp?.cols || DETACHED_COLS, cp?.rows || DETACHED_ROWS, seed, initial);
    this._stopped.delete(id);
    this._notifyChange();
    const typed = resume ? cp?.resume?.command : rerun ? cp?.lastCommandLine : null;
    if (typed) await this._typeAtPrompt(id, session, typed + '\r');
    return this.getTerminalRow(id);
  }

  /**
   * A fresh shell for a terminal, under the SAME id, in its registered cwd,
   * keeping its name, colour, registry entry and layout leaf. A live shell is
   * replaced by the host (the new one starts before the old one is killed, so
   * a spawn failure leaves it running); a stopped one is simply started.
   * Creates no terminal, so the per-project cap does not apply. Sockets stay
   * attached and are told with a fresh `connected` (restored: false), so the
   * open view clears and keeps typing into the same id.
   * @param {string} id
   */
  async restartTerminal(id) {
    const e = this._registry.get(id);
    if (!e) throw notFound(id);
    await assertDirectory(e.cwd);
    const session = this.sessions.get(id);
    if (!session) return this.startTerminal(id);
    const host = this._requireHost();
    const r = await host.request('spawn', {
      id, cwd: e.cwd, cols: session.cols, rows: session.rows, replace: true,
      meta: { name: e.name, workspaceId: e.workspaceId },
    });
    session.pid = r.pid;
    session.generation++;
    session.pendingReplays.clear();
    this._activity.set(id, r.activity);
    for (const ws of session.clients) {
      try {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'connected', sessionId: id, restored: false, scrollbackBytes: 0, name: e.name }));
        }
      } catch { /* client gone, cleaned up on close */ }
    }
    console.log(`[TerminalMgr] Restarted ${id} (pid ${r.pid})`);
    this._notifyChange();
    return this.getTerminalRow(id);
  }

  /**
   * Close a terminal: kill its shell if it has one, then remove it from the
   * registry, its checkpoint folder, and its project's layout. The ONLY way a
   * terminal goes away. On disk before it resolves.
   * @param {string} id
   * @returns {Promise<boolean>} false when no such terminal exists
   */
  async closeTerminal(id) {
    if (this.sessions.has(id)) await this.destroySession(id, -1, 'client-destroy');
    else if (this._registry.has(id)) this._forget(id);
    else return false;
    await this._registry.save();
    return true;
  }

  /** Drop a terminal from the registry and its project's layout, and persist. No-op when unregistered. @private */
  _unregister(id) {
    const e = this._registry.get(id);
    if (!e) return;
    const key = e.workspaceId ?? GENERAL_KEY;
    const layout = this._registry.getLayout(key);
    if (layout !== null) this._registry.setLayout(key, removeTabFromLayout(layout, id));
    this._registry.delete(id);
    this._persist();
  }

  /**
   * Remove every trace of a terminal whose shell is already gone.
   * @private
   */
  _forget(id) {
    this._unregister(id);
    this._deleteCheckpointLogged(id);
    this._stopped.delete(id);
    this._activity.delete(id);
    this._notifyChange();
  }

  /**
   * A live session's runtime record; null when the terminal has no running shell.
   * @param {string} sessionId
   * @returns {{ id: string, name: string, workspaceId: string | null, clientCount: number, lastActivity: number, cols: number, rows: number } | null}
   */
  getSessionInfo(sessionId) {
    const s = this.sessions.get(sessionId);
    const e = this._registry.get(sessionId);
    if (!s || !e) return null;
    return {
      id: sessionId,
      name: e.name,
      workspaceId: e.workspaceId,
      clientCount: s.clients.size,
      lastActivity: s.lastActivity,
      cols: s.cols,
      rows: s.rows,
    };
  }

  /**
   * One terminal as the contract's `TerminalRow`, live or stopped; null when
   * not registered.
   * @param {string} id
   */
  getTerminalRow(id) {
    const e = this._registry.get(id);
    if (!e) return null;
    return {
      id,
      name: e.name,
      color: e.color,
      workspaceId: e.workspaceId,
      cwd: e.cwd,
      createdAt: e.createdAt,
      createdBy: e.createdBy ?? null,
      alive: this.sessions.has(id),
      activity: this._activity.get(id) ?? initialActivity(),
    };
  }

  /**
   * Every registered terminal, live and stopped, in creation order. Every
   * client sees every terminal; `workspaceId` is a label, not a boundary.
   */
  list() {
    return this._registry.list().map((e) => this.getTerminalRow(e.id));
  }

  /** Every registered terminal's activity -- the `terminal-activity` topic's source. */
  activityEntries() {
    return this._registry.list().map((e) => ({ id: e.id, activity: this._activity.get(e.id) ?? initialActivity() }));
  }

  /** True when the terminal is registered and has no running shell. */
  isStopped(id) {
    return this._registry.has(id) && !this.sessions.has(id);
  }

  /**
   * THE auto-resume rule: the setting is 'visible' and the checkpoint says the
   * shell was interrupted (`endedBy === null`; a checkpoint without the key
   * is unknown and never qualifies). The caller checks the terminal is stopped.
   * @param {import('./terminal-checkpoint.js').TerminalCheckpoint | null} cp
   * @private
   */
  async _eligibleForAutoResume(cp) {
    return cp?.endedBy === null && (await this._autoResume()) === 'visible';
  }

  /**
   * A stopped terminal's saved history as ANSI (the serialized screen, or an
   * old checkpoint's raw bytes) plus the geometry it was wrapped at, the last
   * command, the resume record and when it was saved; empty history when it
   * never checkpointed. Null when the id is not a stopped terminal.
   * @param {string} id
   * @returns {Promise<{ ansi: string, cols: number, rows: number, lastCommandLine: string | null,
   *   resume: { kind: string, command: string } | null, savedAt: number | null, autoResume: boolean } | null>}
   */
  async getStoppedCheckpoint(id) {
    if (!this.isStopped(id)) return null;
    const cp = (await this._stopped.get(id)) ?? null;
    if (!this.isStopped(id)) return null; // started or closed while it was being read
    return {
      ansi: historyOf(cp),
      cols: cp?.cols || DETACHED_COLS,
      rows: cp?.rows || DETACHED_ROWS,
      lastCommandLine: cp?.lastCommandLine ?? null,
      resume: cp?.resume?.command ? { kind: cp.resume.kind, command: cp.resume.command } : null,
      savedAt: typeof cp?.savedAt === 'number' ? cp.savedAt : null,
      autoResume: await this._eligibleForAutoResume(cp),
    };
  }

  /**
   * Register a listener that is invoked whenever a terminal is created,
   * started, stopped, closed, renamed or recoloured. Returns an unsubscribe function.
   * @param {() => void} listener
   */
  onChange(listener) {
    this._changeListeners.add(listener);
    return () => this._changeListeners.delete(listener);
  }

  /** @private */
  _notifyChange() {
    for (const fn of this._changeListeners) {
      try { fn(); } catch (err) {
        console.error('[TerminalMgr] change listener error:', err.message);
      }
    }
    this.activityEvents.emit('change');
  }

  /** @private Clamp, record, and send a resize to the host. */
  _resize(sessionId, session, cols, rows) {
    const size = clampGeometry(cols, rows);
    session.cols = size.cols;
    session.rows = size.rows;
    this._send('resize', { id: sessionId, ...size });
  }

  /**
   * Prepare a session for a client: resize the PTY.
   * @param {string} sessionId
   * @param {number} cols
   * @param {number} rows
   * @returns {boolean} false if session not found
   */
  attachClient(sessionId, cols, rows) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.lastActivity = Date.now();
    this._resize(sessionId, session, cols, rows);
    return true;
  }

  /**
   * Subscribe a WebSocket to live output, replaying the screen first. The
   * socket joins NOW with its output held, then the host's snapshot arrives
   * with the seq it covers: held output at or below that seq is already in the
   * snapshot and is dropped, the rest follows the snapshot in order, then
   * output flows live -- never doubled, never lost. `onReplay` sends the
   * snapshot. Resolves false (nothing sent) when the shell ended, was replaced
   * by a restart (which sends its own `connected`), or the socket left.
   * @param {string} sessionId
   * @param {import('ws').WebSocket} ws
   * @param {(snapshot: { ansi: string, cols: number, rows: number }) => void} onReplay
   * @returns {Promise<boolean>}
   */
  async replayAndSubscribe(sessionId, ws, onReplay) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this._requireHost();
    session.clients.add(ws);
    session.replayers.set(ws, onReplay);
    return this._replay(sessionId, session, ws);
  }

  /**
   * Send one socket the host's snapshot, then the output held since this
   * replay began that the snapshot does not cover. Each replay holds into its
   * OWN buffer: a newer replay of the same socket (a reconnect resync)
   * supersedes an older one still in flight, which then sends nothing -- the
   * newer snapshot covers everything the older buffer held.
   * @private
   */
  async _replay(sessionId, session, ws) {
    const generation = session.generation;
    /** @type {Array<{ seq: number, data: string }>} */
    const held = [];
    session.pendingReplays.set(ws, held);
    const mine = () => session.pendingReplays.get(ws) === held;
    const current = () => this.sessions.get(sessionId) === session && session.generation === generation && session.clients.has(ws);
    let snap;
    try {
      snap = await this._requireHost().request('snapshot', { id: sessionId });
    } catch (err) {
      if (mine()) session.pendingReplays.delete(ws);
      if (!current()) return false;
      throw err;
    }
    if (!mine()) return false;
    session.pendingReplays.delete(ws);
    const onReplay = session.replayers.get(ws);
    if (!current() || !onReplay) return false;
    onReplay({ ansi: snap.ansi, cols: snap.cols, rows: snap.rows });
    for (const h of held) {
      if (h.seq <= snap.seq) continue;
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'output', data: h.data }));
      } catch { /* client gone, cleaned up on close */ }
    }
    return true;
  }

  /** A resync replay failed: the view is told, never left showing a stale screen as live. @private */
  _replayFailed(sessionId, ws, err) {
    console.error(`[TerminalMgr] Resync replay failed for ${sessionId}:`, err.message);
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', code: 'replay_failed', sessionId, error: `Could not replay the terminal: ${err.message}` }));
    } catch { /* client gone */ }
  }

  /**
   * A live session's screen as rendered lines (active buffer, oldest first,
   * non-empty), after every byte the host has received so far was parsed.
   * Null when the terminal has no running shell. What the voice read speaks.
   * @param {string} sessionId
   * @returns {Promise<string[] | null>}
   */
  async getRenderedLines(sessionId) {
    if (!this.sessions.has(sessionId)) return null;
    try {
      return (await this._requireHost().request('lines', { id: sessionId })).lines;
    } catch (err) {
      if (err.code === 'not_found') return null; // ended while the request was in flight
      throw err;
    }
  }

  /**
   * Detach a WebSocket client. The shell keeps running with nobody attached:
   * there is no idle kill (owner decision 2026-10-14).
   * @param {string} sessionId
   * @param {import('ws').WebSocket} ws
   */
  detachClient(sessionId, ws) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.clients.delete(ws);
    session.replayers.delete(ws);
    session.pendingReplays.delete(ws);
  }

  /**
   * Write input to a session's shell -- the one choke point every input path
   * (xterm, dictation, control keys) goes through. Ordered with every other
   * request on the pipe. Big input (a paste) goes as several bounded writes
   * (protocol.js#splitForWrite): one line past the pipe's limit would close
   * the connection to every terminal.
   * @param {string} sessionId
   * @param {string} data
   */
  writeToSession(sessionId, data) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.lastActivity = Date.now();
    for (const piece of splitForWrite(data)) this._send('write', { id: sessionId, data: piece });
  }

  /**
   * Resize a session's PTY.
   * @param {string} sessionId
   * @param {number} cols
   * @param {number} rows
   */
  resizeSession(sessionId, cols, rows) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this._resize(sessionId, session, cols, rows);
  }

  /**
   * The session voice input currently addresses, or null for nobody.
   * @returns {string | null}
   */
  getVoiceTarget() {
    return this._voiceTargetId;
  }

  /**
   * Point voice input at one session (or nobody, with null). Refuses an id
   * that names no live session -- fail fast, never a dangling target.
   * @param {string | null} sessionId
   * @returns {boolean} false when the id names no live session
   */
  setVoiceTarget(sessionId) {
    if (sessionId !== null && !this.sessions.has(sessionId)) return false;
    if (this._voiceTargetId === sessionId) return true;
    this._voiceTargetId = sessionId;
    this._notifyChange();
    return true;
  }

  /**
   * The terminal last viewed, or null for none.
   * @returns {string | null}
   */
  getLastViewed() {
    return this._lastViewedId;
  }

  /**
   * Record the terminal now on screen (or none, with null). Refuses an id that
   * names no live session; tells listeners only when the value changes.
   * @param {string | null} sessionId
   * @returns {boolean} false when the id names no live session
   */
  setLastViewed(sessionId) {
    if (sessionId !== null && !this.sessions.has(sessionId)) return false;
    if (this._lastViewedId === sessionId) return true;
    this._lastViewedId = sessionId;
    this._notifyChange();
    return true;
  }

  /**
   * Type DICTATED text at a session's prompt. The text is sanitised HERE, at
   * the seam that writes, not only at the route boundary -- `toTerminalInput`
   * is idempotent, and a second caller added next month must not be able to
   * smuggle a CR past a check it never read. The raw-byte path for xterm
   * clients remains `writeToSession`, which this deliberately does not share:
   * a real terminal legitimately sends control bytes; dictation never does.
   * @param {string} sessionId
   * @param {string} text
   * @returns {string} what was actually typed ('' when nothing survived)
   */
  typeIntoSession(sessionId, text) {
    const clean = toTerminalInput(text);
    if (!clean) return '';
    this.writeToSession(sessionId, clean);
    return clean;
  }

  /**
   * Press one enumerated control key. The ONLY way voice input can deliver a
   * control byte; an unknown key is refused, never coerced.
   * @param {string} sessionId
   * @param {string} key - a key of TERMINAL_CONTROL_KEYS
   * @returns {boolean} false when the key is not in the enum
   */
  pressKey(sessionId, key) {
    const seq = TERMINAL_CONTROL_KEYS[key];
    if (!seq) return false;
    this.writeToSession(sessionId, seq);
    return true;
  }

  /**
   * End a session's shell.
   *
   * A reason in KEEP_REASONS (`stop`, ...) keeps the terminal REGISTERED as a
   * stopped row: the host writes the final checkpoint from the screen as it
   * is now and sends it with the exit event. Every other reason is a CLOSE and
   * removes the terminal everywhere (registry, checkpoint, layout) -- the
   * checkpoint folder only once the host has confirmed the kill, so no
   * periodic write of the host's can recreate it.
   * @param {string} sessionId
   * @param {number} [exitCode=-1] Exit code to report to clients
   * @param {string} [reason='destroyed']
   * @returns {Promise<void>} settles when the host has ended the shell
   */
  async destroySession(sessionId, exitCode = -1, reason = 'destroyed') {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const host = this._requireHost();
    if (KEEP_REASONS.has(reason)) {
      // The host's exit event (sent before this reply) ends the mirror.
      await host.request('kill', { id: sessionId, keep: true, reason });
      return;
    }
    // A close: the registry entry and the mirror go NOW, so nothing can
    // address the terminal while the host kills its shell. Unregistered
    // first, so ending the mirror only tells the sockets (no stopped row).
    this._unregister(sessionId);
    this._endMirror(sessionId, exitCode, reason, () => Promise.resolve(null));
    this._stopped.delete(sessionId);
    this._activity.delete(sessionId);
    this._notifyChange();
    try {
      // Resolves only after an end already in flight has written its checkpoint (pty-sessions.js#kill).
      await host.request('kill', { id: sessionId, keep: false, reason });
    } catch (err) {
      if (err.code !== 'not_found') throw err; // it ended by itself meanwhile
    }
    this._deleteCheckpointLogged(sessionId);
  }

  /**
   * Check if a session exists.
   * @param {string} sessionId
   * @returns {boolean}
   */
  hasSession(sessionId) {
    return this.sessions.has(sessionId);
  }

  /**
   * Graceful dashboard shutdown. Shells are NOT ended: the registry write in
   * flight finishes, the pipe to the host is closed, and the host keeps every
   * shell running (and checkpointing) for the next server to adopt.
   * @returns {Promise<void>}
   */
  async shutdownAll() {
    this._shutDown = true;
    if (this._reconnecting) await this._reconnecting;
    await this._registry.save();
    const host = this._host;
    this._host = null;
    if (host) {
      console.log(`[TerminalMgr] Leaving ${this.sessions.size} terminal(s) running in the terminal host (pid ${host.hello?.hostPid})`);
      host.close();
    }
  }
}

/** True while a process with this pid exists. */
/**
 * Whether a connected host's thread runs: any reply within `ms` to one
 * request (`lines` for no terminal, refused at once by a live host).
 * @param {HostClient} client
 * @param {number} [ms]
 */
async function hostAnswers(client, ms = HOST_PROBE_MS) {
  try {
    await client.request('lines', { id: '' }, { timeoutMs: ms });
    return true;
  } catch (err) {
    return /** @type {any} */ (err).code !== 'host_timeout';
  }
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** Singleton instance */
export const terminalSessionManager = new TerminalSessionManager();
