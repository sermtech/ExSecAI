/**
 * Test harness for the playwright-cli browser E2E tests.
 * The fixture server runs in a SEPARATE child process (fork) so its event loop
 * never competes with the playwright-cli child processes spawned by the tests.
 *
 * playwright-cli is run headless (its default) by calling its node entry point
 * directly with execFile: no .cmd shim, no shell, so no argument quoting.
 * Every command runs with a throwaway cwd because playwright-cli writes its
 * .playwright-cli/ output (snapshots, console logs, screenshots) into the cwd.
 */
import { execFile, fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Default timeout for a playwright-cli command (cold browser start included)
const CMD_TIMEOUT = 60_000;

/** Absolute path of the playwright-cli node entry point, found next to its shim on PATH. */
function resolveCliEntry() {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    if (!fs.existsSync(path.join(dir, 'playwright-cli.cmd'))) continue;
    const entry = path.join(dir, 'node_modules', '@playwright', 'cli', 'playwright-cli.js');
    if (fs.existsSync(entry)) return entry;
  }
  throw new Error('playwright-cli is not installed (npm install -g @playwright/cli): playwright-cli.cmd not found on PATH');
}

const CLI_ENTRY = resolveCliEntry();
const WORK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pwcli-test-'));
process.on('exit', () => {
  try { fs.rmSync(WORK_DIR, { recursive: true, force: true }); } catch { /* best effort temp cleanup */ }
});

/**
 * Creates a fixture server running in a separate child process.
 */
export function createFixtureServer() {
  let child = null;
  let port = null;

  return {
    /** Start the fixture server in a child process, returns the base URL. */
    async start() {
      return new Promise((resolve, reject) => {
        const workerPath = path.join(__dirname, 'fixture-server-worker.js');
        child = fork(workerPath, [], {
          stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
        });

        const timer = setTimeout(() => {
          if (child) child.kill();
          reject(new Error('Fixture server failed to start within 10s'));
        }, 10_000);

        child.on('message', (msg) => {
          if (msg && msg.type === 'listening') {
            clearTimeout(timer);
            port = msg.port;
            resolve(`http://127.0.0.1:${port}`);
          }
        });

        child.on('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });

        child.on('exit', (code) => {
          if (port === null) {
            clearTimeout(timer);
            reject(new Error(`Fixture server exited with code ${code} before listening`));
          }
        });
      });
    },

    /** Stop the fixture server child process. */
    async stop() {
      if (!child) return;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (child) child.kill('SIGKILL');
          resolve();
        }, 5000);

        child.on('exit', () => {
          clearTimeout(timer);
          resolve();
        });

        try {
          child.send({ type: 'shutdown' });
        } catch {
          // Already disconnected
          child.kill();
          clearTimeout(timer);
          resolve();
        }
      });
    },
  };
}

/**
 * Runs a playwright-cli command ASYNCHRONOUSLY and returns its trimmed stdout.
 *
 * @param {string[]} args - Command and arguments, one array element each
 *   (e.g. ['goto', url] or ['eval', 'document.title'])
 * @param {object} opts
 * @param {string} opts.session - Named session (-s=<name>); required, so a test can never touch another session
 * @param {boolean} opts.raw - Pass --raw: only the result value, no page status or generated code
 * @param {number} opts.timeout - Timeout in ms (default: CMD_TIMEOUT)
 * @param {boolean} opts.expectFailure - If true, resolve with stdout + stderr instead of throwing on a non-zero exit
 * @returns {Promise<string>} stdout output
 */
export function pwRun(args, opts = {}) {
  if (!opts.session) throw new Error('pwRun requires opts.session (never run against the default session)');
  const timeout = opts.timeout || CMD_TIMEOUT;
  const fullArgs = [CLI_ENTRY, `-s=${opts.session}`, ...(opts.raw ? ['--raw'] : []), ...args];
  const cmdStr = 'playwright-cli ' + fullArgs.slice(1).join(' ');

  return new Promise((resolve, reject) => {
    execFile(process.execPath, fullArgs, {
      timeout,
      maxBuffer: 10 * 1024 * 1024,
      cwd: WORK_DIR,
      env: { ...process.env },
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const out = (stdout || '').trim();
      const err = (stderr || '').trim();

      if (error) {
        if (opts.expectFailure) {
          resolve(out + (err ? '\n' + err : ''));
          return;
        }
        if (error.killed) {
          reject(new Error(
            `playwright-cli command timed out after ${timeout}ms: ${cmdStr}\n` +
            `stdout so far: ${out}\n` +
            `stderr so far: ${err}`
          ));
        } else {
          reject(new Error(
            `playwright-cli command failed: ${cmdStr}\n` +
            `Exit code: ${error.code}\n` +
            `stdout: ${out}\n` +
            `stderr: ${err}`
          ));
        }
        return;
      }

      // playwright-cli reports a failed command on stdout with exit code 0 ("### Error" or "Error: ...")
      if (!opts.expectFailure && /^(### Error|Error:)/.test(out)) {
        reject(new Error(`playwright-cli command failed: ${cmdStr}\nstdout: ${out}`));
        return;
      }

      resolve(out);
    });
  });
}

/**
 * Runs a page expression with playwright-cli eval and returns its JSON-decoded value.
 * The expression is wrapped so any value (string, number, boolean, object) round-trips.
 */
export async function pwEval(expr, opts) {
  const out = await pwRun(['eval', `JSON.stringify(${expr})`], { ...opts, raw: true });
  return JSON.parse(JSON.parse(out));
}

/**
 * Runs an async Playwright snippet with playwright-cli run-code and returns its JSON-decoded
 * return value. `body` is the function body; `page` is in scope
 * (e.g. 'return await page.locator("#x").isVisible()').
 */
export async function pwCode(body, opts) {
  const out = await pwRun(['run-code', `async page => { ${body} }`], { ...opts, raw: true });
  return out === '' ? undefined : JSON.parse(out);
}

/** Path of the throwaway cwd playwright-cli runs in (its .playwright-cli/ output lands here). */
export function pwWorkDir() {
  return WORK_DIR;
}

/**
 * Closes one named playwright-cli session. Call in after() hooks.
 * Only the named session is closed; other sessions (possibly the owner's) are left alone.
 * @param {string} session - Session name
 */
export async function pwClose(session) {
  await pwRun(['close'], { session, timeout: 15_000, expectFailure: true });
}

/**
 * Generates a unique session name for test isolation.
 * @param {string} prefix - Prefix for the session name
 * @returns {string}
 */
export function uniqueSession(prefix = 'test') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
