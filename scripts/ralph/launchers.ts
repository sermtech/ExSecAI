/**
 * start.bat / stop.bat beside a command-line PRD or goal loop (owner's ruling,
 * 2026-09-27), so the loop can be restarted and stopped from its own folder.
 *
 *   - Written on EVERY command-line start (never a dry run), so they always
 *     match the flags last used; hand edits are overwritten, said in the file.
 *   - Never for a dashboard-owned folder (it has ralph-loop.json): the dashboard
 *     starts and stops those, and a second way in would put its status out of
 *     step. The caller checks that.
 *   - start.bat: clears a stale STOP (or the loop would halt at once), sets the
 *     data root (a CLI run without EXSECAI_DATA_DIR silently reads the CODE
 *     root, where no global guardrails live), titles the window, and runs the
 *     same command with `--log` so the output is on screen AND in the log.
 *   - stop.bat: writes STOP (both loops stop between iterations, the current one
 *     finishing and committing); `stop.bat now` kills the process tree -- after
 *     checking the recorded PID's command line is ralph, so a reused PID is
 *     never killed. Nothing is reverted, unlike the dashboard's Stop.
 *   - Everything here, plus the pid file, the log and STOP, is hidden from git:
 *     goal mode counts any working-tree change as progress.
 */

import * as fs from "fs";
import * as path from "path";
import { execFileSync, spawn } from "child_process";
import { excludeFromGit } from "./devin-memory.js";

export const PID_FILE = ".ralph.pid";
export const LOG_FILE = "ralph-loop.log";
// trace.jsonl and the pi runner are the RUNNER's too: a loop folder an agent
// created with a bare `git init` has no .gitignore, and every checkpoint then
// committed pi's raw trace (~8 MB per iteration, measured) -- found rehearsing
// an agent-started loop on the laptop.
const HIDDEN = ["start.bat", "stop.bat", PID_FILE, LOG_FILE, "STOP", "trace.jsonl", ".ralph-pi-runner.mjs"];

/**
 * One argument for a cmd line inside a .bat. A double quote cannot be written
 * safely inside cmd quoting, so it is refused rather than written broken; `%`
 * is doubled because a .bat expands it.
 */
export function batQuote(arg: string): string {
  if (arg.includes('"')) throw new Error(`start.bat cannot carry an argument with a double quote: ${arg}`);
  const escaped = arg.replace(/%/g, "%%");
  return /[\s&|<>^()]/.test(escaped) || escaped === "" ? `"${escaped}"` : escaped;
}

export interface LauncherOptions {
  loopDir: string;
  /** Shown as the window title. */
  name: string;
  /** Where the run was started; relative arguments are relative to it. */
  launchCwd: string;
  nodePath: string;
  tsxCli: string;
  ralphScript: string;
  /** The run's own arguments, exactly as given (no --log). */
  args: string[];
  /** EXSECAI_DATA_DIR to set, or null when the run had none. */
  dataRoot: string | null;
  /** The --prd/--goal value as typed: it is in the process's command line, so it identifies the loop. */
  modePath: string;
}

function crlf(lines: string[]): string {
  return lines.join("\r\n") + "\r\n";
}

export function writeLaunchers(o: LauncherOptions): void {
  const log = path.join(o.loopDir, LOG_FILE);
  const command = [o.nodePath, o.tsxCli, o.ralphScript].map((p) => `"${p}"`).join(" ") + " " +
    [...o.args, "--log", log].map(batQuote).join(" ");
  const title = o.name.replace(/[&|<>^%"]/g, " ").slice(0, 60);

  fs.writeFileSync(path.join(o.loopDir, "start.bat"), crlf([
    "@echo off",
    "rem Written by ralph at every command-line start; edits here are overwritten.",
    "rem Output shows in this window and is saved to ralph-loop.log. Stop: stop.bat",
    `cd /d "${o.loopDir}"`,
    "if exist STOP del STOP",
    `title ralph: ${title}`,
    ...(o.dataRoot ? [`set "EXSECAI_DATA_DIR=${o.dataRoot}"`] : []),
    `cd /d "${o.launchCwd}"`,
    command,
    "echo.",
    "echo ralph exited with code %ERRORLEVEL%.",
    "pause",
  ]), "utf-8");

  // The PID check matches the loop's own --prd/--goal argument and ralph.ts in
  // the command line, so a PID Windows has handed to another process is left alone.
  const check = `if ($env:RALPH_PID -notmatch '^\\d+$') { Write-Output 'The pid file does not hold a process id.'; exit 1 }; ` +
    `$p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $env:RALPH_PID); ` +
    `if ($p -and $p.CommandLine -like '*ralph.ts*' -and $p.CommandLine -like '*${o.modePath.replace(/'/g, "''")}*') ` +
    `{ taskkill /T /F /PID $env:RALPH_PID; exit 0 } else { Write-Output 'No running loop matches the recorded PID (it has probably exited).'; exit 1 }`;
  fs.writeFileSync(path.join(o.loopDir, "stop.bat"), crlf([
    "@echo off",
    "rem Written by ralph at every command-line start; edits here are overwritten.",
    "rem stop.bat      = stop after the current iteration (it finishes and commits)",
    "rem stop.bat now  = stop immediately (uncommitted work stays in the folder)",
    `cd /d "${o.loopDir}"`,
    'if /i "%~1"=="now" goto now',
    "echo stop> STOP",
    "echo Asked the loop to stop after its current iteration. Use \"stop.bat now\" to stop at once.",
    "exit /b 0",
    ":now",
    `if not exist ${PID_FILE} (`,
    "  echo No running loop is recorded in this folder.",
    "  exit /b 1",
    ")",
    `set /p RALPH_PID=<${PID_FILE}`,
    `powershell -NoProfile -Command "${check.replace(/%/g, "%%")}"`,
    // Explicit: a .bat run through `cmd /c` does not reliably return the last
    // command's code (measured: a refused kill came back as 0).
    "if errorlevel 1 exit /b 1",
    `del ${PID_FILE}`,
    "exit /b 0",
  ]), "utf-8");

  excludeFromGit(o.loopDir, HIDDEN);
}

/**
 * One argument on a Windows CreateProcess command line (no cmd.exe involved, so
 * `%` is literal). Quoted when it has whitespace; a trailing backslash inside
 * quotes is doubled so it cannot escape the closing quote. A `"` is refused,
 * as in batQuote.
 */
export function winQuote(arg: string): string {
  if (arg.includes('"')) throw new Error(`cannot pass an argument with a double quote: ${arg}`);
  if (arg !== "" && !/\s/.test(arg)) return arg;
  return `"${arg.replace(/(\\+)$/, "$1$1")}"`;
}

/**
 * Start `commandLine` so it outlives this process and whatever started it.
 * Windows: through WMI (Win32_Process.Create), which parents the new process to
 * the WMI service rather than to us -- so neither an SSH session closing nor an
 * agent host killing its child TREE (Butler disposes idle harness children)
 * takes the loop with it. Measured elsewhere on the same laptop: a plain
 * Start-Process from an SSH session returned 0 and started nothing lasting.
 * The window is hidden (ShowWindow 0); the loop logs to its --log file.
 * Elsewhere: a detached, unreferenced spawn. Returns the new process id.
 */
export function launchDetached(commandLine: string, cwd: string): number {
  if (process.platform !== "win32") {
    const child = spawn("/bin/sh", ["-c", commandLine], { cwd, detached: true, stdio: "ignore" });
    child.unref();
    return child.pid!;
  }
  const ps = [
    "$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }",
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${commandLine.replace(/'/g, "''")}'; CurrentDirectory = '${cwd.replace(/'/g, "''")}'; ProcessStartupInformation = $si }`,
    "if ($r.ReturnValue -ne 0) { Write-Error ('Win32_Process.Create returned ' + $r.ReturnValue); exit 1 }",
    "$r.ProcessId",
  ].join("; ");
  const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")],
    { encoding: "utf-8", windowsHide: true, timeout: 60000 });
  const pid = Number(out.trim().split(/\r?\n/).pop());
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`could not read the new process id from: ${out.trim()}`);
  return pid;
}

/** Record this process as the loop's; removed on a normal exit. */
export function writePidFile(loopDir: string): void {
  const file = path.join(loopDir, PID_FILE);
  fs.writeFileSync(file, String(process.pid), "utf-8");
  process.on("exit", () => {
    try {
      if (fs.readFileSync(file, "utf-8").trim() === String(process.pid)) fs.unlinkSync(file);
    } catch { /* already gone */ }
  });
}

/**
 * `--log <file>`: everything written to stdout/stderr also goes to the file,
 * so start.bat's window and the log show the same thing. Appends, so a restart
 * keeps the earlier runs.
 */
export function teeOutputTo(file: string): void {
  fs.appendFileSync(file, `\n===== ralph started ${new Date().toISOString()} =====\n`, "utf-8");
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write.bind(stream);
    (stream as any).write = (chunk: any, ...rest: any[]) => {
      try { fs.appendFileSync(file, typeof chunk === "string" ? chunk : Buffer.from(chunk)); } catch { /* the console still gets it */ }
      return original(chunk, ...rest);
    };
  }
}
