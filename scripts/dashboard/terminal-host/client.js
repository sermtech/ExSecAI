/**
 * client.js -- the dashboard's side of the terminal host pipe.
 *
 * `HostClient.connect()` reaches the host for a terminals directory, starting
 * one when none answers, and completes the token hello. Afterwards
 * `request(op, params)` sends one request and resolves with its reply, and the
 * client emits:
 *   'event'      ({ event, id, ... })   output / activity / exit from the host
 *   'disconnect' ({ expected })         the pipe closed; `expected` when close() asked for it
 *   'stuck'      ({ timeouts })         STUCK_AFTER_TIMEOUTS requests in a row got no reply (once)
 *
 * The hello is a mutual proof of the token (protocol.js); the token itself is
 * never written to the pipe.
 *
 * "The host is gone" is decided ONLY by ENOENT / ECONNREFUSED on connect (the
 * pipe does not exist / nobody listens). Every other connect error is thrown:
 * guessing that a host is gone and starting a second one is how two hosts end
 * up fighting over one data root. A host that is THERE but cannot be reached --
 * the connect times out (every pipe instance busy: its thread is blocked) or it
 * sends no hello reply -- is UNRESPONSIVE: running but stuck. The manager ends
 * one only after isTerminalHostProcess confirms the pid is this directory's host.
 */
import { execFile, spawn } from 'child_process';
import { EventEmitter } from 'events';
import fsp from 'fs/promises';
import net from 'net';
import path from 'path';
import { promisify } from 'util';
import {
  PROTOCOL_VERSION,
  HOST_ENTRY,
  HOST_LOG_MAX_BYTES,
  MAX_LINE_BYTES,
  hostPaths,
  encode,
  createLineDecoder,
  newNonce,
  isNonce,
  proof,
  proofMatches,
} from './protocol.js';

/** Total time connect() keeps retrying after starting a host. */
export const CONNECT_BUDGET_MS = 5000;
/** A request with no reply after this long is failed (the host is wedged or gone). */
export const REQUEST_TIMEOUT_MS = 30_000;
/**
 * Requests in flight at once. Past it a request is refused at once rather
 * than queued: something is sending without waiting, and an unbounded map
 * would hide that until memory ran out.
 */
export const MAX_PENDING = 1000;

/** The only connect errors that mean "no host is there". */
export const GONE = new Set(['ENOENT', 'ECONNREFUSED']);
/** The code of a host that is running but stuck (see the header). */
export const UNRESPONSIVE = 'host_unresponsive';
/** A host that sends no hello reply within this long is UNRESPONSIVE (stuck). */
const HELLO_REPLY_MS = 5000;
/** Requests in a row with no reply (REQUEST_TIMEOUT_MS each) before the client reports the host stuck. */
export const STUCK_AFTER_TIMEOUTS = 3;
/**
 * Hello failures worth retrying within the connect budget: right after a
 * host starts, the token file can be missing or still hold the previous
 * host's token (a host writes it only after it wins the pipe).
 */
const RETRY_HELLO = new Set(['bad_token', 'bad_host_proof', 'ENOENT']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const execFileAsync = promisify(execFile);
/** How spawnHost names the terminals directory on the host's command line. @param {string} terminalsDir */
const hostDirArg = (terminalsDir) => `--terminals-dir=${path.resolve(terminalsDir)}`;
/** @param {string} what @param {string} log */
const unresponsive = (what, log) => Object.assign(new Error(`${what}: it is running but stuck; see ${log}`), { code: UNRESPONSIVE });

/** A failure the host reported for one request; `code` is the host's. */
export class HostRequestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HostRequestError';
    this.code = code;
  }
}

/**
 * Start a detached host for `terminalsDir`. Its stdout/stderr go to
 * `<terminalsDir>/host.log` (truncated first when past HOST_LOG_MAX_BYTES),
 * NEVER to this process's stdio: run_dashboard.bat pipes the server's output
 * into a log sink, and a child holding that pipe would keep the sink open
 * after the server is gone. DETACHED alone (with windowsHide): on Windows
 * CREATE_NEW_CONSOLE | DETACHED_PROCESS is an invalid combination.
 * @param {{ terminalsDir: string, claudeProjectsDir?: string }} opts
 * @returns {Promise<number>} the host's pid
 */
export async function spawnHost({ terminalsDir, claudeProjectsDir }) {
  const { log } = hostPaths(terminalsDir);
  await fsp.mkdir(terminalsDir, { recursive: true });
  const size = await fsp.stat(log).then((s) => s.size, (err) => { if (err.code === 'ENOENT') return 0; throw err; });
  const fh = await fsp.open(log, size > HOST_LOG_MAX_BYTES ? 'w' : 'a');
  try {
    const args = [HOST_ENTRY, hostDirArg(terminalsDir)];
    if (claudeProjectsDir) args.push(`--claude-projects-dir=${claudeProjectsDir}`);
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: ['ignore', fh.fd, fh.fd],
      windowsHide: true,
      cwd: path.dirname(HOST_ENTRY),
    });
    child.unref();
    console.log(`[TerminalHost] Started a terminal host (pid ${child.pid}) for ${terminalsDir}`);
    return /** @type {number} */ (child.pid);
  } finally {
    // The child holds its own handle; ours is no longer needed.
    await fh.close();
  }
}

/**
 * Whether `pid` is the terminal host for `terminalsDir`: its command line
 * names HOST_ENTRY and that directory as whole arguments, as spawnHost passes
 * them. The check before a stuck host is ended: the pid in an info file may
 * have been reused, or the pipe squatted.
 * @param {number} pid
 * @param {string} terminalsDir
 * @returns {Promise<{ matches: boolean, commandLine: string | null }>}
 */
export async function isTerminalHostProcess(pid, terminalsDir) {
  const commandLine = await processCommandLine(pid);
  if (commandLine === null) return { matches: false, commandLine };
  const norm = (/** @type {string} */ s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const line = norm(commandLine);
  return { matches: hasArg(line, norm(HOST_ENTRY)) && hasArg(line, norm(hostDirArg(terminalsDir))), commandLine };
}

/** `needle` occurs in `line` as a whole argument (bounded by a space, a quote or an end). @param {string} line @param {string} needle */
function hasArg(line, needle) {
  const edge = (/** @type {string | undefined} */ c) => c === undefined || c === ' ' || c === '"';
  for (let i = line.indexOf(needle); i !== -1; i = line.indexOf(needle, i + 1)) {
    if (edge(line[i - 1]) && edge(line[i + needle.length])) return true;
  }
  return false;
}

/** A running process's command line, or null when there is no such process. @param {number} pid @returns {Promise<string | null>} */
async function processCommandLine(pid) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`not a pid: ${pid}`);
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { windowsHide: true, encoding: 'utf8' });
    return stdout.trim() || null;
  }
  if (process.platform === 'linux') {
    try {
      return (await fsp.readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0').filter(Boolean).join(' ') || null;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return null;
      throw err;
    }
  }
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    return stdout.trim() || null;
  } catch (err) {
    if (/** @type {{ code?: unknown }} */ (err).code === 1) return null; // ps: no such process
    throw err;
  }
}

/**
 * Report (never touch) a host of ANOTHER protocol version for the same
 * terminals directory: it serves its own pipe, and its shells are its own.
 * @param {string} terminalsDir
 */
async function reportOtherVersions(terminalsDir) {
  let names;
  try { names = await fsp.readdir(terminalsDir); } catch (err) { if (err.code === 'ENOENT') return; throw err; }
  for (const name of names) {
    const m = /^host-v(\d+)\.json$/.exec(name);
    if (!m || Number(m[1]) === PROTOCOL_VERSION) continue;
    let info;
    try { info = JSON.parse(await fsp.readFile(path.join(terminalsDir, name), 'utf8')); } catch { continue; }
    let alive = false;
    try { process.kill(info.pid, 0); alive = true; } catch { /* not running */ }
    if (alive) {
      console.warn(`[TerminalHost] A protocol v${m[1]} terminal host (pid ${info.pid}) is still running for ${terminalsDir}; it keeps its own pipe and shells and is left alone`);
    }
  }
}

export class HostClient extends EventEmitter {
  /**
   * @param {{ terminalsDir: string, claudeProjectsDir?: string }} opts
   */
  constructor({ terminalsDir, claudeProjectsDir }) {
    super();
    this.terminalsDir = terminalsDir;
    this.claudeProjectsDir = claudeProjectsDir;
    this.paths = hostPaths(terminalsDir);
    /** @type {net.Socket | null} */
    this._sock = null;
    /** @type {Map<number, { resolve: Function, reject: Function, timer: ReturnType<typeof setTimeout>, op: string }>} */
    this._pending = new Map();
    this._nextId = 1;
    this._closing = false;
    /** @type {{ hostPid: number, version: number, codeHash: string, sessions: any[] } | null} */
    this.hello = null;
    /** requests that timed out since the host last sent anything ('stuck' at STUCK_AFTER_TIMEOUTS) */
    this._timeoutsInARow = 0;
    /** pid of a host THIS client started, if it did */
    this.spawnedPid = null;
    /** @type {any[] | null} events held until startEvents() */
    this._queued = [];
  }

  get connected() { return this._sock !== null; }

  /**
   * Connect and hello. When the pipe is absent, start a host once and retry
   * with backoff for up to CONNECT_BUDGET_MS; a refused token right after a
   * start is retried too (the host writes its token only after it wins the
   * pipe, so a connect can briefly beat the file).
   * @param {{ spawnIfAbsent?: boolean }} [opts]
   */
  async connect({ spawnIfAbsent = true } = {}) {
    await reportOtherVersions(this.terminalsDir);
    let deadline = Date.now() + CONNECT_BUDGET_MS;
    let delay = 50;
    let lastErr = null;
    for (;;) {
      let sock;
      try {
        sock = await this._open();
      } catch (err) {
        if (err.code === 'ETIMEDOUT') throw unresponsive(`Terminal host on ${this.paths.pipeLabel} accepts no connection (connect timed out: every pipe instance is busy)`, this.paths.log);
        if (!GONE.has(err.code)) throw err;
        lastErr = err;
        if (this.spawnedPid === null) {
          if (!spawnIfAbsent) throw err;
          this.spawnedPid = await spawnHost({ terminalsDir: this.terminalsDir, claudeProjectsDir: this.claudeProjectsDir });
          deadline = Date.now() + CONNECT_BUDGET_MS;
        }
      }
      if (sock) {
        try {
          this.hello = await this._hello(sock);
          return this.hello;
        } catch (err) {
          sock.destroy();
          // Only a token race is worth retrying, and only within the budget.
          if (!RETRY_HELLO.has(err.code)) throw err;
          lastErr = err;
        }
      }
      if (Date.now() >= deadline) {
        throw new Error(`Terminal host for ${this.terminalsDir} did not answer within ${CONNECT_BUDGET_MS} ms (${lastErr?.code || lastErr?.message}); see ${this.paths.log}`);
      }
      await sleep(delay);
      delay = Math.min(delay * 2, 500);
    }
  }

  /** @private @returns {Promise<net.Socket>} */
  _open() {
    return new Promise((resolve, reject) => {
      const sock = net.connect(this.paths.pipe);
      const fail = (err) => { sock.destroy(); reject(err); };
      sock.once('error', fail);
      sock.once('connect', () => { sock.off('error', fail); resolve(sock); });
    });
  }

  /**
   * The hello on a fresh socket (protocol.js): send a nonce, check the host's
   * proof BEFORE sending anything else -- a process squatting the pipe gets a
   * nonce and nothing more -- then prove ourselves. Keeps the SAME decoder
   * for the socket's life: event lines can follow hello_ok in the very same
   * chunk, and a second decoder would lose them (and any half line). Events
   * are QUEUED until the caller has reconciled hello's session list and calls
   * startEvents(), so an activity change that raced the reconcile is applied
   * after it, not lost.
   * @private
   */
  async _hello(sock) {
    const token = (await fsp.readFile(this.paths.token, 'utf8')).trim();
    const nonce = newNonce();
    return new Promise((resolve, reject) => {
      /** @type {'challenge' | 'auth' | 'open' | 'failed'} */
      let phase = 'challenge';
      const fail = (err) => {
        if (phase === 'open' || phase === 'failed') return;
        phase = 'failed';
        clearTimeout(timer);
        reject(err);
      };
      const refused = (msg) => Object.assign(new Error(`terminal host refused hello: ${msg.message}`), { code: msg.code });
      const started = Date.now();
      let extended = false;
      const onTimeout = () => {
        // Fired late: THIS process was blocked, and the reply may be sitting unread. One more window.
        if (!extended && Date.now() - started > HELLO_REPLY_MS + 1000) {
          extended = true;
          timer = setTimeout(onTimeout, HELLO_REPLY_MS);
          return;
        }
        fail(unresponsive(`Terminal host on ${this.paths.pipeLabel} sent no hello reply within ${HELLO_REPLY_MS / 1000} s`, this.paths.log));
      };
      let timer = setTimeout(onTimeout, HELLO_REPLY_MS);
      sock.on('close', () => fail(Object.assign(new Error('terminal host closed the connection during hello'), { code: 'closed' })));
      sock.on('data', createLineDecoder((msg) => {
        if (phase === 'challenge') {
          if (msg.type === 'error') return fail(refused(msg));
          if (msg.type !== 'challenge' || !isNonce(msg.nonce) || !proofMatches(msg.proof, proof(token, 'host', nonce))) {
            // Nothing more is sent: whatever answered cannot prove it holds the token.
            sock.destroy();
            return fail(Object.assign(new Error(`the process on ${this.paths.pipeLabel} could not prove it holds the token in ${this.paths.token} (bad host proof): not this data root's terminal host, or a stale token file; nothing was sent to it`), { code: 'bad_host_proof' }));
          }
          phase = 'auth';
          sock.write(encode({ type: 'auth', proof: proof(token, 'client', msg.nonce) }));
          return;
        }
        if (phase === 'auth') {
          if (msg.type !== 'hello_ok') return fail(refused(msg));
          phase = 'open';
          clearTimeout(timer);
          this._adopt(sock);
          resolve(msg);
          return;
        }
        if (phase === 'open') this._onMessage(sock, msg);
      }, (err) => {
        if (phase !== 'open') fail(err);
        else {
          console.error('[TerminalHost] Protocol error from the host, disconnecting:', err.message);
          sock.destroy();
        }
      }));
      sock.write(encode({ type: 'hello', version: PROTOCOL_VERSION, nonce }));
    });
  }

  /** @private */
  _onMessage(sock, msg) {
    if (sock !== this._sock) return;
    this._timeoutsInARow = 0; // the host's thread is running
    if (msg.type === 'reply') {
      const p = this._pending.get(msg.rid);
      if (!p) return;
      this._pending.delete(msg.rid);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new HostRequestError(msg.error?.code ?? 'failed', `terminal host ${p.op}: ${msg.error?.message}`));
    } else if (msg.type === 'event') {
      if (this._queued) this._queued.push(msg);
      else this.emit('event', msg);
    }
  }

  /** Deliver the events queued since hello, then every later one as it arrives. */
  startEvents() {
    const queued = this._queued;
    this._queued = null;
    for (const msg of queued ?? []) this.emit('event', msg);
  }

  /** @private The authenticated socket becomes this client's. */
  _adopt(sock) {
    this._sock = sock;
    sock.on('error', (err) => {
      if (!this._closing) console.error('[TerminalHost] Pipe error:', err.message);
    });
    sock.on('close', () => {
      if (this._sock !== sock) return;
      this._sock = null;
      const err = new HostRequestError('host_disconnected', 'terminal host disconnected');
      for (const p of this._pending.values()) { clearTimeout(p.timer); p.reject(err); }
      this._pending.clear();
      this.emit('disconnect', { expected: this._closing });
    });
  }

  /**
   * One request. Rejects with HostRequestError: the host's own refusal, or
   * `host_disconnected`, `host_busy` (MAX_PENDING), `host_timeout`, or
   * `request_too_large` -- a line past MAX_LINE_BYTES is never sent, because
   * the host would close the pipe on it (callers split big input first,
   * protocol.js#splitForWrite).
   * @param {string} op
   * @param {Record<string, unknown>} [params]
   * @param {{ timeoutMs?: number }} [opts]
   */
  request(op, params = {}, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    if (!this._sock) return Promise.reject(new HostRequestError('host_disconnected', 'terminal host is not connected'));
    if (this._pending.size >= MAX_PENDING) {
      return Promise.reject(new HostRequestError('host_busy', `${MAX_PENDING} terminal host requests already in flight`));
    }
    const id = this._nextId++;
    // The envelope last: a param named `rid`/`type`/`op` can never override it.
    const line = encode({ ...params, type: 'request', rid: id, op });
    const bytes = Buffer.byteLength(line);
    if (bytes > MAX_LINE_BYTES) {
      return Promise.reject(new HostRequestError('request_too_large', `terminal host ${op} request is ${bytes} bytes, past the ${MAX_LINE_BYTES} byte line limit; not sent`));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new HostRequestError('host_timeout', `terminal host did not answer ${op} within ${timeoutMs} ms`));
        if (++this._timeoutsInARow === STUCK_AFTER_TIMEOUTS) this.emit('stuck', { timeouts: this._timeoutsInARow });
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer, op });
      this._sock.write(line);
    });
  }

  /** The next disconnect is expected (the host was asked to exit): report it as such. */
  expectClose() {
    this._closing = true;
  }

  /** Disconnect on purpose. The host and its shells keep running. */
  close() {
    this._closing = true;
    if (this._sock) this._sock.end();
  }
}
