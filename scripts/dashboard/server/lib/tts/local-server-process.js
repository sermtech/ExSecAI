/**
 * Supervisor for "a local executable that serves HTTP on loopback" (layer L2).
 * Generic: it knows nothing about pocket, so the next sidecar reuses it. Every
 * side effect goes through injected seams (local-server-seams.js in production).
 *
 * It carries the process rules this repo learned the hard way:
 *   - IPv4 loopback only (`127.0.0.1`, never `localhost`);
 *   - the port's LISTENING PID must be our child -- Windows lets a second
 *     listener take a port already in use and neither side errors (the OCBridge
 *     8765 incident), so a health check alone could be answered by a stranger;
 *   - kill by PID only (never by image name);
 *   - a pid file, so a server that outlived a crashed dashboard (~584 MB and a
 *     port) is reaped at the next boot -- but only if that pid is still OUR exe;
 *   - a start breaker: a crash loop stops spawning and says so.
 */
import { TtsError } from '../../../../core/tts-engines.js';

/**
 * @typedef {Object} ServerSpec
 * @property {string} name
 * @property {string} command
 * @property {(port: number) => string[]} args
 * @property {Record<string, string>} [env]
 * @property {string} [healthPath]
 * @property {string} pidFile
 * @property {string} [logFile]
 * @property {number} [startTimeoutMs]
 * @property {number} [maxStarts] - starts allowed inside startWindowMs
 * @property {number} [startWindowMs]
 */

export class LocalServerProcess {
  /**
   * @param {ServerSpec} spec
   * @param {any} seams
   */
  constructor(spec, seams) {
    this.spec = { healthPath: '/', startTimeoutMs: 60_000, maxStarts: 3, startWindowMs: 60_000, ...spec };
    this.seams = seams;
    /** @type {{ pid: number, on: Function } | null} */
    this._child = null;
    /** @type {string | null} */
    this._url = null;
    /** @type {Promise<string> | null} */
    this._starting = null;
    /** @type {number[]} */
    this._starts = [];
  }

  /** @returns {Promise<string>} base URL of a healthy server we own */
  ensure() {
    if (this._child && this._url) return Promise.resolve(this._url);
    if (!this._starting) {
      this._starting = this._start().finally(() => { this._starting = null; });
    }
    return this._starting;
  }

  async _start() {
    const { name, command, args, env, healthPath, pidFile, logFile, startTimeoutMs, maxStarts, startWindowMs } = this.spec;
    const now = this.seams.now();
    this._starts = this._starts.filter((t) => now - t < startWindowMs);
    if (this._starts.length >= maxStarts) {
      throw new TtsError('ENGINE_CRASHED',
        `${name} started ${this._starts.length} times in ${startWindowMs / 1000}s and keeps dying; it will try again once that window has passed`);
    }
    this._starts.push(now);

    const port = await this.seams.findFreePort();
    const url = `http://127.0.0.1:${port}`;
    const child = this.seams.spawn(command, args(port), { env, logFile });
    /** @type {{ code: number | null, signal: string | null } | null} */
    let exited = null;
    child.on('exit', (code, signal) => {
      exited = { code, signal };
      if (this._child === child) { this._child = null; this._url = null; }
    });
    // A spawn that fails (exe missing, replaced or quarantined) emits 'error' and
    // no 'exit'; unheard, it is an uncaught exception that ends the dashboard.
    child.on('error', (err) => {
      exited = { code: null, signal: err.code || err.message };
      if (this._child === child) { this._child = null; this._url = null; }
    });
    this._child = child;
    if (child.pid) {
      this.seams.applyQos(child.pid).catch((e) => console.error(`[${name}] QoS opt-out failed for pid ${child.pid}: ${e.message}`));
      await this.seams.writePidFile(pidFile, child.pid);
    }

    const deadline = now + startTimeoutMs;
    const fail = async (msg) => {
      await this.kill('failed start');
      throw new TtsError('ENGINE_CRASHED', `${name}: ${msg}${logFile ? ` (log: ${logFile})` : ''}`);
    };
    for (;;) {
      if (exited) return fail(`exited during start (code ${exited.code}, signal ${exited.signal})`);
      if (await this.seams.probe(`${url}${healthPath}`)) break;
      if (this.seams.now() > deadline) return fail(`did not answer on ${url} within ${startTimeoutMs / 1000}s`);
      await this.seams.sleep(100);
    }
    const owner = await this.seams.listeningPid(port);
    if (this._child !== child) {
      throw new TtsError('ENGINE_CRASHED', `${name}: stopped while starting`);
    }
    if (owner !== child.pid) {
      return fail(`port ${port} is answered by pid ${owner}, not by our server pid ${child.pid}`);
    }
    this._url = url;
    console.log(`[${name}] ready on ${url} (pid ${child.pid})`);
    return url;
  }

  /** Stop our child (by pid) and forget it; the next ensure() starts a fresh one. */
  async kill(reason) {
    const child = this._child;
    this._child = null;
    this._url = null;
    if (child) {
      console.log(`[${this.spec.name}] stopping pid ${child.pid} (${reason})`);
      this.seams.killPid(child.pid);
    }
    await this.seams.removePidFile(this.spec.pidFile);
  }

  /** At boot: kill a server that outlived a crashed dashboard, if that pid is still our exe. */
  async reapStale() {
    const pid = await this.seams.readPidFile(this.spec.pidFile);
    if (!pid) return;
    if (await this.seams.isOurExe(pid, this.spec.command)) {
      console.log(`[${this.spec.name}] reaping stale pid ${pid} from ${this.spec.pidFile}`);
      this.seams.killPid(pid);
    }
    // Only the file we judged: a server started meanwhile has written its own pid.
    if (await this.seams.readPidFile(this.spec.pidFile) === pid) await this.seams.removePidFile(this.spec.pidFile);
  }
}
