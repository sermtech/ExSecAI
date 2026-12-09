/**
 * The real side effects behind LocalServerProcess (Windows; the app runs here).
 * Every one is async: this sits on request paths, and the sync-IO ratchet
 * (test/no-new-sync-io.test.js) holds the line on that.
 */
import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { applyHighQos } from '../win-qos.js';

const run = promisify(execFile);

/**
 * @param {{ applyQos?: (pid: number) => Promise<boolean> }} [over]
 */
export function realServerSeams({ applyQos = applyHighQos } = {}) {
  if (process.platform !== 'win32') {
    throw new Error('local-server-seams: listeningPid/isOurExe are implemented for Windows (netstat, tasklist) only');
  }
  return {
    /**
     * stdout/stderr go to `logFile` (truncated per start) so a failed start can be read.
     * @param {string} command
     * @param {string[]} args
     * @param {{ env?: Record<string, string>, logFile?: string }} [opts]
     */
    spawn(command, args, { env, logFile } = {}) {
      const child = spawn(command, args, {
        env: env ? { ...process.env, ...env } : process.env,
        stdio: ['ignore', logFile ? 'pipe' : 'ignore', logFile ? 'pipe' : 'ignore'],
        windowsHide: true,
      });
      if (logFile) {
        const log = createWriteStream(logFile, { flags: 'w' });
        child.stdout.pipe(log);
        child.stderr.pipe(log);
      }
      return child;
    },

    findFreePort() {
      return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.once('error', reject);
        s.listen(0, '127.0.0.1', () => {
          const { port } = /** @type {net.AddressInfo} */ (s.address());
          s.close(() => resolve(port));
        });
      });
    },

    async probe(url) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
        await res.arrayBuffer();
        return res.ok;
      } catch {
        return false;
      }
    },

    /** The pid LISTENING on 127.0.0.1:<port> (or 0.0.0.0), from netstat; null if none. */
    async listeningPid(port) {
      const { stdout } = await run('netstat', ['-ano', '-p', 'TCP'], { windowsHide: true });
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.trim().match(/^TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)$/);
        if (m && Number(m[2]) === port && (m[1] === '127.0.0.1' || m[1] === '0.0.0.0')) return Number(m[3]);
      }
      return null;
    },

    /** Is `pid` running the image named by `command`? (tasklist, by pid) */
    async isOurExe(pid, command) {
      const { stdout } = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true });
      const image = (stdout.match(/^"([^"]+)"/m) || [])[1];
      return !!image && image.toLowerCase() === path.basename(command).toLowerCase();
    },

    killPid(pid) {
      try { process.kill(pid); } catch (e) { if (e.code !== 'ESRCH') throw e; }
    },

    applyQos,

    async writePidFile(file, pid) { await fs.writeFile(file, String(pid)); },
    async readPidFile(file) {
      try {
        const n = Number((await fs.readFile(file, 'utf8')).trim());
        return Number.isInteger(n) && n > 0 ? n : null;
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    async removePidFile(file) { await fs.rm(file, { force: true }); },

    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}
