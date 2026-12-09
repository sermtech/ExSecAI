import fs from 'fs';
import path from 'path';

/**
 * The ONE place that knows the syntax of the shell a terminal test types into:
 * PowerShell on win32, bash everywhere else (what the dashboard's terminals run).
 * Every helper returns a command line WITHOUT the trailing Enter, so a test adds its own '\r'.
 */

export const IS_WIN = process.platform === 'win32';

/** Matches a rendered shell prompt line (PowerShell's "PS C:\\dir>", bash's "user@host:dir$ "). */
export const PROMPT_RE = IS_WIN ? /PS .*>/ : /[$#] *$/m;

/** `dir` in front of PATH, with the platform's separator. */
export const prependPath = (dir, oldPath = process.env.PATH) => `${dir}${path.delimiter}${oldPath}`;

/** Prints `ab`; the typed line never contains that text, only the shell's output does. */
export const computedEcho = (a, b) => (IS_WIN ? `echo ('${a}'+'${b}')` : `echo '${a}''${b}'`);

/** Prints `<prefix><x*y><suffix>`, the product computed by the shell. */
export const computedProduct = (prefix, x, y, suffix) => (IS_WIN
  ? `Write-Output ("${prefix}" + (${x}*${y}) + "${suffix}")`
  : `echo "${prefix}$((${x}*${y}))${suffix}"`);

/** How the shell spells an environment variable inside a double-quoted string. */
export const envRef = (name) => (IS_WIN ? `$env:${name}` : `$${name}`);

export const sleepMs = (ms) => (IS_WIN ? `Start-Sleep -Milliseconds ${ms}` : `sleep ${ms / 1000}`);
export const sleepSeconds = (s) => (IS_WIN ? `Start-Sleep ${s}` : `sleep ${s}`);

/** A command that fails with exit code `code` and leaves the shell running. */
export const failWith = (code) => (IS_WIN ? `cmd /c exit ${code}` : `sh -c 'exit ${code}'`);

/** Prints tick-0, tick-1, ... one every `ms`, for a long time. */
export const tickLoop = (ms) => (IS_WIN
  ? `for ($i = 0; $i -lt 100000; $i++) { "tick-$i"; Start-Sleep -Milliseconds ${ms} }`
  : `i=0; while [ $i -lt 100000 ]; do echo "tick-$i"; i=$((i+1)); sleep ${ms / 1000}; done`);

/** Prints 4000-character lines as fast as the shell can, until it is killed. */
export const floodLoop = () => (IS_WIN
  ? 'while ($true) { "x" * 4000 }'
  : "while :; do printf '%04000d\\n' 0; done");

/** Prints `<prefix>1` .. `<prefix><total>`, one per line, from the shell itself. */
export const numberedLines = (prefix, total) => (IS_WIN
  ? `1..${total} | ForEach-Object { "${prefix}$_" }`
  : `seq -f '${prefix}%.0f' 1 ${total}`);

/** A command that waits for a line typed into it WITHOUT the shell's line editor. */
export const readLine = () => (IS_WIN ? "$a = Read-Host 'q'" : "read -p q a");

/** Changes into `dir` (no single quote in it). */
export const changeDir = (dir) => (IS_WIN ? `Set-Location '${dir}'` : `cd '${dir}'`);

/**
 * Writes a fake agent CLI `name` into `bin`: runs `run` (a command line both shells' scripts
 * understand, optional), prints fake-<name>-running, then idles `seconds` and exits.
 * win32: <name>.cmd; else an executable #!/bin/sh script called <name>.
 */
export function writeFakeAgent(bin, name, { run = null, seconds }) {
  if (IS_WIN) {
    fs.writeFileSync(path.join(bin, `${name}.cmd`),
      `@echo off\r\n${run ? `${run}\r\n` : ''}echo fake-${name}-running\r\nping -n ${seconds} 127.0.0.1 >nul\r\n`);
  } else {
    fs.writeFileSync(path.join(bin, name),
      `#!/bin/sh\n${run ? `${run}\n` : ''}echo fake-${name}-running\nsleep ${seconds}\n`, { mode: 0o755 });
  }
}
