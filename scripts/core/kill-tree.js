import fsp from 'fs/promises';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const POLL_MS = 50;

/**
 * Windows: end a process and every process it started (`taskkill /T /F`) without
 * blocking the caller's thread. Resolves true when it was ended, false when it
 * was already gone (exit 128); rejects on any other taskkill failure.
 * @param {number} pid
 * @returns {Promise<boolean>}
 */
export function taskkillTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.reject(new Error(`taskkillTree: not a pid: ${pid}`));
  return new Promise((resolve, reject) => {
    execFile('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, (err, _stdout, stderr) => {
      if (!err) return resolve(true);
      if (/** @type {{ code?: unknown }} */ (err).code === 128) return resolve(false);
      reject(new Error(`taskkill /T /F /PID ${pid} failed (exit ${/** @type {{ code?: unknown }} */ (err).code}): ${String(stderr).trim()}`));
    });
  });
}

/**
 * Linux/macOS only (Windows: taskkillTree above): stop a process AND everything it started.
 * Signalling the root alone leaves the processes it spawned running, re-parented to init.
 * The tree is walked first, every process gets SIGTERM (a chance to save and clean up), and
 * those still running after `graceMs` are frozen (SIGSTOP, so they cannot start anything new),
 * the tree below them is walked again to catch a late child, and all of it gets SIGKILL.
 * @param {number} rootPid
 * @param {{ graceMs?: number }} [opts]
 * @returns {Promise<void>}
 */
export async function killTree(rootPid, { graceMs = 5000 } = {}) {
  const tree = [rootPid, ...await descendantPids(rootPid)];
  for (const pid of tree) signal(pid, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  let left = await stillRunning(tree);
  while (left.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    left = await stillRunning(left);
  }
  if (!left.length) return;
  for (const pid of left) signal(pid, 'SIGSTOP');
  const all = new Set(left);
  for (const pid of left) for (const kid of await descendantPids(pid)) all.add(kid);
  for (const pid of all) signal(pid, 'SIGKILL');
}

/**
 * Every process started, directly or not, by `rootPid`, read from the OS:
 * /proc/<pid>/stat on Linux (the 4th field is the parent pid), `pgrep -P` on macOS.
 * @param {number} rootPid
 * @returns {Promise<number[]>}
 */
export async function descendantPids(rootPid) {
  const childrenOf = process.platform === 'linux' ? await linuxChildrenMap() : null;
  const found = [];
  const queue = [rootPid];
  while (queue.length) {
    const pid = /** @type {number} */ (queue.shift());
    for (const kid of childrenOf ? (childrenOf.get(pid) || []) : await pgrepChildrenOf(pid)) {
      found.push(kid);
      queue.push(kid);
    }
  }
  return found;
}

/** @param {number[]} pids @returns {Promise<number[]>} those still running (a zombie has ended) */
async function stillRunning(pids) {
  const out = [];
  for (const pid of pids) if (await isRunning(pid)) out.push(pid);
  return out;
}

/** @param {number} pid @returns {Promise<boolean>} */
async function isRunning(pid) {
  try {
    process.kill(pid, 0);
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (code === 'ESRCH') return false;
    if (code !== 'EPERM') throw err;
  }
  if (process.platform !== 'linux') return true;
  try {
    const stat = await fsp.readFile(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (code === 'ENOENT' || code === 'ESRCH') return false;
    throw err;
  }
}

/** @returns {Promise<Map<number, number[]>>} parent pid -> child pids, one scan of /proc */
async function linuxChildrenMap() {
  /** @type {Map<number, number[]>} */
  const map = new Map();
  for (const name of await fsp.readdir('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    let stat;
    try {
      stat = await fsp.readFile(`/proc/${name}/stat`, 'utf8');
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err).code;
      if (code === 'ENOENT' || code === 'ESRCH') continue; // exited during the scan
      throw err;
    }
    // "pid (comm) state ppid ...": comm may hold spaces and parens, so read after the last ')'.
    const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    const kids = map.get(ppid) || [];
    kids.push(Number(name));
    map.set(ppid, kids);
  }
  return map;
}

/** @param {number} parentPid @returns {Promise<number[]>} */
async function pgrepChildrenOf(parentPid) {
  try {
    const { stdout } = await execFileAsync('pgrep', ['-P', String(parentPid)], { encoding: 'utf8' });
    return stdout.split('\n').filter(Boolean).map(Number);
  } catch (err) {
    if (/** @type {{ code?: unknown }} */ (err).code === 1) return []; // pgrep: no match
    throw err;
  }
}

/** @param {number} pid @param {NodeJS.Signals} sig */
function signal(pid, sig) {
  try {
    process.kill(pid, sig);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ESRCH') throw err; // ESRCH: already gone
  }
}
