/**
 * CommandRunner: launches user-defined CLI apps (typically Windows .bat
 * launchers) as DETACHED processes so they survive a dashboard restart, and
 * tracks them by a pidfile on disk (not an in-memory child ref). Status is
 * re-derived from the pidfile + isPidAlive, so a fresh dashboard process still
 * reports the correct running/stopped state.
 *
 * Launch mechanism (Windows): `cmd.exe /c <bat>`, windowsHide, with stdout/stderr
 * redirected to a per-command logfile. We store the spawned cmd.exe PID;
 * `taskkill /PID <pid> /T /F` then tears down the whole tree (cmd -> uv/npm/
 * python -> workers). We deliberately do NOT use `cmd /c start` -- it orphans the
 * real process and we lose the pid (documented ghost-terminal trap in this repo).
 *
 * NOT detached: `detached:true` gives the child its own hidden console, and the
 * bat's grandchildren (npm -> node) write to THAT console, never to our logfile
 * -- so a crashing app's real error is lost (verified empirically). Launching
 * non-detached + `unref()` captures the whole tree's output AND still survives a
 * dashboard restart: Windows does not cascade-kill children when a parent is
 * killed/crashes, and a file stdio handle is independent of the parent. Caveat:
 * a child shares the dashboard's console group, so pressing Ctrl+C IN the
 * dashboard console (or closing that window) can signal the apps; killing/
 * crashing/relaunching the dashboard process (the normal restart path) does not.
 *
 * The pure helpers (validateCommandDef, resolveLaunch) are unit-tested; the
 * spawn/kill machinery is covered by live smoke.
 */

import { spawn, execSync, execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { isPidAlive } from './process-registry.js';

/**
 * Validate the SHAPE of a command definition (types + presence). Filesystem
 * existence of `bat`/`cwd` is checked by the route at create/update time, not
 * here, so this stays pure and unit-testable.
 * @returns {string|null} an error message, or null when valid.
 */
export function validateCommandDef(def) {
  if (!def || typeof def !== 'object') return 'command definition must be an object';
  if (typeof def.name !== 'string' || def.name.trim() === '') return 'name is required';
  if (typeof def.id !== 'string' || def.id.trim() === '') return 'id is required';

  const hasBat = def.bat !== undefined && def.bat !== null && def.bat !== '';
  const hasCommand = def.command !== undefined && def.command !== null && def.command !== '';
  if (!hasBat && !hasCommand) return 'either bat or command is required';
  if (hasBat && typeof def.bat !== 'string') return 'bat must be a string path';
  // The bat path is the one value fed through `cmd /c`, whose tokenizer would
  // re-interpret shell metacharacters. Real .bat paths never contain these;
  // reject them fail-fast so a crafted name cannot inject a second command.
  if (hasBat && /[&|<>^"\r\n]/.test(def.bat)) return 'bat path contains disallowed characters';
  if (hasCommand && typeof def.command !== 'string') return 'command must be a string';
  if (def.args !== undefined && def.args !== null && !Array.isArray(def.args)) return 'args must be an array';
  if (def.cwd !== undefined && def.cwd !== null && def.cwd !== '' && typeof def.cwd !== 'string') return 'cwd must be a string path';
  if (def.env !== undefined && def.env !== null && typeof def.env !== 'object') return 'env must be an object';
  if (def.autoStart !== undefined && def.autoStart !== null && typeof def.autoStart !== 'boolean') return 'autoStart must be a boolean';
  if (def.port !== undefined && def.port !== null && def.port !== '') {
    const p = Number(def.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) return 'port must be an integer between 1 and 65535';
  }
  return null;
}

/**
 * Resolve a command definition into the concrete spawn arguments.
 * - bat form:     cmd.exe /c <bat>, cwd defaults to the bat's own directory.
 * - generic form: <command> <args...>, cwd passed through (may be undefined).
 * @returns {{ file: string, args: string[], cwd: string|undefined }}
 */
export function resolveLaunch(def) {
  const comspec = process.env.ComSpec || 'cmd.exe';
  if (def.bat) {
    return {
      file: comspec,
      args: ['/c', def.bat],
      cwd: def.cwd || path.dirname(def.bat),
    };
  }
  return {
    file: def.command,
    args: Array.isArray(def.args) ? def.args : [],
    cwd: def.cwd || undefined,
  };
}

/**
 * Best-effort process creation time (Windows) as a stable FileTime string, used
 * to tell a still-running tracked process apart from an unrelated process that
 * later reused the same PID. Returns null when it cannot be determined (callers
 * fail open). Deliberately called ONLY at start() and on the stop/restart kill
 * path -- never on the frequent status path -- so it never runs in a hot loop.
 */
function getProcessStartTime(pid) {
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CreationDate.ToFileTimeUtc()`],
      { windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] },
    ).toString().trim();
    return /^\d+$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

/**
 * Parse a pidfile body into { pid, startedAt }. Tolerates the JSON form and a
 * bare integer (defensive). Returns null when unparseable.
 * @returns {{ pid: number, startedAt: string|null }|null}
 */
export function parsePidFile(raw) {
  const text = String(raw || '').trim();
  if (text === '') return null;
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === 'object' && Number.isFinite(obj.pid)) {
      return { pid: obj.pid, startedAt: typeof obj.startedAt === 'string' ? obj.startedAt : null };
    }
  } catch { /* fall through to the bare-integer form */ }
  const n = parseInt(text, 10);
  return Number.isFinite(n) ? { pid: n, startedAt: null } : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class CommandRunner {
  constructor(configDir) {
    this.configDir = configDir;
    this.pidDir = path.join(configDir, '.command-pids');
    this.logDir = path.join(configDir, '.command-logs');
    // Localhost TCP-connect timeout for the adopt-by-port probe.
    this._portTimeoutMs = 300;
  }

  /**
   * Is something listening on 127.0.0.1:<port>? A plain localhost TCP connect --
   * no subprocess, sub-millisecond when refused -- so it is safe on the status
   * path. Used to "adopt" a process that is up but was not launched by us.
   * @returns {Promise<boolean>}
   */
  isPortUp(port) {
    // Guard a malformed persisted port: net.connect() throws synchronously
    // (ERR_SOCKET_BAD_PORT) for a non-integer / out-of-range value. Without this
    // one bad row in commands.json would reject and 500 the whole status list
    // (validateCommandDef only runs on write, not on read). Degrade to "not
    // listening" instead.
    if (!Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
    return new Promise((resolve) => {
      const socket = new net.Socket();
      let settled = false;
      const done = (v) => { if (settled) return; settled = true; socket.destroy(); resolve(v); };
      socket.setTimeout(this._portTimeoutMs);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
      socket.connect(port, '127.0.0.1');
    });
  }

  /**
   * PIDs listening on <port> (Windows), via Get-NetTCPConnection. Lets us stop/
   * restart an externally-started ("adopted") app for which we hold no pidfile,
   * by tracing the port back to its owner. Returns [] for a malformed port or
   * when nothing is found. Only called on the user-initiated kill path, never
   * the status path.
   * @returns {number[]}
   */
  pidsOnPort(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
    try {
      const out = execFileSync(
        'powershell',
        ['-NoProfile', '-Command', `Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`],
        { windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] },
      ).toString();
      return [...new Set(out.split(/\s+/).map((s) => parseInt(s, 10)).filter((n) => Number.isInteger(n) && n > 0))];
    } catch {
      return [];
    }
  }

  /**
   * Full status for a command: running if our pidfile PID is alive, otherwise
   * (fallback) if the configured port is listening -- in which case it was
   * started outside the dashboard and is marked `adopted` (we hold no PID we
   * launched; stop/restart fall back to killing the port owner).
   * @returns {Promise<{ running: boolean, pid: number|null, adopted: boolean }>}
   */
  async computeStatus(def) {
    const pid = this.getPid(def.id);
    if (pid !== null && isPidAlive(pid)) return { running: true, pid, adopted: false };
    if (def.port && await this.isPortUp(def.port)) return { running: true, pid: null, adopted: true };
    return { running: false, pid: null, adopted: false };
  }

  _pidFile(id) {
    return path.join(this.pidDir, `${id}.pid`);
  }

  _readRecord(id) {
    try {
      return parsePidFile(fs.readFileSync(this._pidFile(id), 'utf8'));
    } catch {
      return null;
    }
  }

  getPid(id) {
    const rec = this._readRecord(id);
    return rec ? rec.pid : null;
  }

  // Status path: intentionally cheap (liveness only). A PID recycled after a
  // stale pidfile can show a cosmetic false "running"; the destructive stop/
  // restart path below verifies identity before it kills anything.
  isRunning(id) {
    const pid = this.getPid(id);
    return pid !== null && isPidAlive(pid);
  }

  /**
   * Launch a command detached. No-ops (returns the existing pid, possibly null)
   * if the app is already up -- either ours (pidfile) or an externally-started
   * instance holding the configured port -- so we never spawn a duplicate that
   * would fail to bind.
   */
  async start(def) {
    if (this.isRunning(def.id)) return this.getPid(def.id);
    if (def.port && await this.isPortUp(def.port)) return this.getPid(def.id);

    fs.mkdirSync(this.pidDir, { recursive: true });
    fs.mkdirSync(this.logDir, { recursive: true });

    const { file, args, cwd } = resolveLaunch(def);
    const logPath = path.join(this.logDir, `${def.id}.log`);
    const logFd = fs.openSync(logPath, 'a');
    try {
      const child = spawn(file, args, {
        cwd,
        // NOT detached: see the file header. Detached hides grandchild (npm/node)
        // output in a private console; non-detached + unref captures the whole
        // tree to the logfile and still survives a dashboard restart.
        detached: false,
        windowsHide: true,
        env: def.env ? { ...process.env, ...def.env } : process.env,
        stdio: ['ignore', logFd, logFd],
      });
      child.unref();
      // Capture the creation time so a later stop/restart can prove this exact
      // process is still the one we launched (guards against PID reuse).
      const startedAt = getProcessStartTime(child.pid);
      fs.writeFileSync(this._pidFile(def.id), JSON.stringify({ pid: child.pid, startedAt }), 'utf8');
      return child.pid;
    } finally {
      // Child has its own dup of the fd; close the parent's copy to avoid a leak.
      fs.closeSync(logFd);
    }
  }

  /**
   * taskkill the whole tree rooted at pid. Returns true if it signalled a live
   * process. Throws on a real taskkill failure (exit != 128, e.g. access
   * denied); a process that already exited (128) is benign.
   */
  _killTree(pid) {
    if (!isPidAlive(pid)) return false;
    try {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      return true;
    } catch (err) {
      if (err.status !== 128) throw err;
      return false;
    }
  }

  /**
   * Stop a command. Kills the tree we launched (identity-guarded against PID
   * reuse). If we hold no live PID but the command has a configured port that is
   * up (externally started / "adopted"), kills whatever process owns that port
   * instead -- the user explicitly asked to control externally-started apps.
   * Clears the pidfile.
   * @param {{id: string, port?: number}} def
   * @returns {boolean} true if a live process was actually signalled.
   * @throws if taskkill fails for a real reason (e.g. access denied).
   */
  stop(def) {
    const id = def.id;
    const rec = this._readRecord(id);
    let signalled = false;
    if (rec && isPidAlive(rec.pid)) {
      // PID-reuse guard: only kill if the live process is still the one we
      // launched (start time matches); a mismatch means ours already exited.
      const liveStart = rec.startedAt ? getProcessStartTime(rec.pid) : null;
      const recycled = rec.startedAt && liveStart && liveStart !== rec.startedAt;
      if (!recycled) signalled = this._killTree(rec.pid);
    }
    // Adopted: no live owned PID, but a port we can trace to its owner.
    if (!signalled && def.port) {
      for (const p of this.pidsOnPort(def.port)) {
        if (this._killTree(p)) signalled = true;
      }
    }
    try { fs.rmSync(this._pidFile(id)); } catch { /* already gone */ }
    return signalled;
  }

  /**
   * Restart = stop (ours or the port owner), wait until it is actually down
   * (owned PID dead AND port free), then start fresh. Confirming down first
   * matters because these apps bind a port: starting before the old listener
   * releases it makes the new instance fail to bind. Restarting an
   * externally-started app adopts it into dashboard tracking.
   */
  async restart(def, { timeoutMs = 10000, intervalMs = 200 } = {}) {
    this.stop(def);
    const deadline = Date.now() + timeoutMs;
    while ((await this.computeStatus(def)).running && Date.now() < deadline) {
      await sleep(intervalMs);
    }
    if ((await this.computeStatus(def)).running) {
      throw new Error(`restart: '${def.id}' did not stop within ${timeoutMs}ms`);
    }
    return this.start(def);
  }
}
