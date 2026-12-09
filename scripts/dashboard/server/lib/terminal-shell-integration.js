/**
 * terminal-shell-integration.js -- what a terminal is DOING, from the shell itself.
 *
 * PowerShell has no completion signal, so the shell is asked to send one: a
 * bootstrap wraps whatever `prompt` the profile set and binds Enter through
 * PSReadLine, emitting OSC 133 markers (the FinalTerm / VS Code convention):
 *
 *   A  prompt starts      B  prompt ends (input begins)
 *   C  a command line was accepted (non-empty)      D;<code>  it finished
 *
 * Measured 2026-10-14 through node-pty/ConPTY on Windows PowerShell 5.1:
 * A,B,C,D;0,A,B,C,D;7 for `Start-Sleep` then `cmd /c exit 7`
 * (test/manual/terminal-shell-integration-smoke.mjs). Without the explicit
 * `Import-Module PSReadLine`, C never arrived. `pwsh` is untested here.
 *
 * The shell also SAYS what it accepted and where it is, VS Code style
 * (OSC 633): `E;<line>` right before C carries the exact accepted line (from
 * PSReadLine's buffer, so history recall, completion, multi-line paste and
 * type-ahead are all right), and `P;Cwd=<path>` with every prompt carries the
 * real working directory. Values are escaped: `\\` for a backslash, `\xHH` for
 * `;` and every control character (newlines included). There is NO
 * reconstruction from keystrokes: a shell without integration (bash) records
 * no command at all -- null beats garbage.
 *
 * Three pure pieces:
 *  - `shellLaunch(platform)` -- the shell and its args (bash on Linux with
 *    shell-integration/bash-integration.sh, same markers; bash elsewhere (macOS
 *    ships 3.2): no integration, so status stays 'unknown', never guessed);
 *  - `createOsc133Parser()` -- a STREAMING parser of the 133 and 633 markers:
 *    a marker can split across PTY chunks. The markers stay in the byte stream
 *    (xterm ignores unknown OSC); this only observes;
 *  - `reduceTerminalActivity` -- marker / exit / spawn events to a
 *    TerminalActivity, returning the SAME object when nothing changes.
 *
 * Plus whether an accepted line started Claude Code and how to resume it
 * (`claudeCommand`, `claudeSessionCandidates`, `pickClaudeResume`).
 */
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { agentCommand, SESSION_UUID } from '../../../core/terminal-agents.js';

/**
 * The bootstrap. D is sent only after a C (the Enter handler sets
 * `$global:__ex_ran` for a non-empty line), so Enter on an empty prompt
 * produces no command and no finish. `$?` must be read FIRST in `prompt`:
 * anything that runs before it overwrites it. A failed cmdlet after an earlier
 * failed native command reports that stale $LASTEXITCODE -- a known PowerShell
 * limitation, not a guess this code makes. `__ex_esc` is the 633 value
 * escaping (decodeOsc633Value is its inverse); the cwd is the FILESYSTEM
 * location even while the prompt sits on another provider (HKLM:).
 */
export const POWERSHELL_BOOTSTRAP = [
  '$global:__ex_orig = $function:prompt',
  'function global:__ex_esc([string]$s) {',
  '  $sb = New-Object System.Text.StringBuilder',
  '  foreach ($ch in $s.ToCharArray()) {',
  '    $c = [int]$ch',
  String.raw`    if ($c -eq 92) { [void]$sb.Append('\\') }`,
  String.raw`    elseif ($c -eq 59) { [void]$sb.Append('\x3b') }`,
  String.raw`    elseif ($c -lt 32 -or $c -eq 127 -or ($c -ge 128 -and $c -le 159)) { [void]$sb.Append('\x' + $c.ToString('x2')) }`,
  '    else { [void]$sb.Append($ch) }',
  '  }',
  '  $sb.ToString()',
  '}',
  'function global:prompt {',
  '  $ok = $?; $code = if ($ok) { 0 } else { if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 } }',
  '  $e = [char]27; $b = [char]7',
  "  $s = ''",
  '  if ($global:__ex_ran) { $s += "$e]133;D;$code$b"; $global:__ex_ran = $false }',
  '  $s += "$e]633;P;Cwd=$(__ex_esc $executionContext.SessionState.Path.CurrentFileSystemLocation.ProviderPath)$b"',
  '  $s += "$e]133;A$b" + (& $global:__ex_orig) + "$e]133;B$b"',
  '  $s',
  '}',
  'Import-Module PSReadLine -ErrorAction SilentlyContinue',
  'if (Get-Module PSReadLine) {',
  '  Set-PSReadLineKeyHandler -Chord Enter -ScriptBlock {',
  '    $line = $null; $cursor = $null',
  '    [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)',
  '    if ($line.Trim()) { $global:__ex_ran = $true; [Console]::Write("$([char]27)]633;E;$(__ex_esc $line)$([char]7)$([char]27)]133;C$([char]7)") }',
  '    [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()',
  '  }',
  '}',
].join('\n');

const BASH_INTEGRATION = fileURLToPath(new URL('./shell-integration/bash-integration.sh', import.meta.url));

/**
 * The shell to spawn and its args. `-EncodedCommand` takes UTF-16LE base64,
 * runs AFTER $PROFILE (so it wraps the profile's prompt), and `-NoExit` keeps
 * the shell interactive afterwards.
 * @param {string} [platform=process.platform]
 * @returns {{ shell: string, args: string[], integrated: boolean }}
 */
export function shellLaunch(platform = process.platform) {
  if (platform === 'win32') {
    const encoded = Buffer.from(POWERSHELL_BOOTSTRAP, 'utf16le').toString('base64');
    return { shell: 'powershell.exe', args: ['-NoLogo', '-NoExit', '-EncodedCommand', encoded], integrated: true };
  }
  if (platform === 'linux') return { shell: 'bash', args: ['--init-file', BASH_INTEGRATION, '-i'], integrated: true };
  return { shell: 'bash', args: [], integrated: false };
}

const OSC = '\x1b]';
/** Body limits: a 133 body is a letter and a short param; a 633 body can carry a long command line. */
const MARKER_FAMILIES = [
  { id: '133;', maxBody: 64 },
  { id: '633;', maxBody: 64 * 1024 },
];

/**
 * @typedef {{ kind: 'A'|'B'|'C'|'D'|'E'|'P', exitCode: number | null, commandLine?: string, cwd?: string }} Osc133Marker
 * E carries `commandLine` (the line the shell is about to run), P carries `cwd`.
 */

/**
 * The value of an OSC 633 field: `\\` is a backslash, `\xHH` the char HH.
 * Inverse of the bootstrap's `__ex_esc`.
 * @param {string} value
 */
export function decodeOsc633Value(value) {
  return String(value).replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_m, _what, hex) => (hex ? String.fromCharCode(parseInt(hex, 16)) : '\\'));
}

/** @returns {Osc133Marker | null} */
function parse133(body) {
  const m = /^([ABCD])(?:;(.*))?$/.exec(body);
  if (!m) return null;
  const kind = /** @type {'A'|'B'|'C'|'D'} */ (m[1]);
  let exitCode = null;
  if (kind === 'D' && m[2] !== undefined) {
    const first = m[2].split(';')[0];
    if (/^-?\d+$/.test(first)) exitCode = Number(first);
  }
  return { kind, exitCode };
}

/** @returns {Osc133Marker | null} */
function parse633(body) {
  // A raw ';' separates parameters (every ';' inside a value is escaped); only the first is ours.
  if (body.startsWith('E;')) return { kind: 'E', exitCode: null, commandLine: decodeOsc633Value(body.slice(2).split(';')[0]) };
  if (body.startsWith('P;Cwd=')) return { kind: 'P', exitCode: null, cwd: decodeOsc633Value(body.slice(6).split(';')[0]) };
  return null;
}

/**
 * Where the marker body starting at `from` ends.
 * @returns {{ end: number, next: number } | { incomplete: true } | { malformedAt: number }}
 */
function findTerminator(data, from, maxBody) {
  for (let k = from; k < data.length; k++) {
    if (k - from > maxBody) return { malformedAt: k };
    const ch = data[k];
    if (ch === '\x07') return { end: k, next: k + 1 };
    if (ch === '\x1b') {
      if (k + 1 >= data.length) return { incomplete: true };
      if (data[k + 1] === '\\') return { end: k, next: k + 2 };
      return { malformedAt: k };
    }
  }
  return { incomplete: true };
}

/**
 * A streaming parser of OSC 133 (A/B/C/D) and OSC 633 (E, P;Cwd=) markers.
 * `feed(chunk)` returns the markers completed by that chunk, in order; a
 * partial marker at a chunk's end is carried into the next call. Carry is
 * bounded: an unterminated body past its family's limit is dropped.
 * @returns {{ feed: (chunk: string) => Osc133Marker[] }}
 */
export function createOsc133Parser() {
  let carry = '';
  return {
    feed(chunk) {
      const data = carry + chunk;
      carry = '';
      /** @type {Osc133Marker[]} */
      const out = [];
      let i = 0;
      for (;;) {
        const start = data.indexOf(OSC, i);
        if (start === -1) {
          if (data.endsWith('\x1b')) carry = '\x1b';
          break;
        }
        const head = data.slice(start + OSC.length, start + OSC.length + 4);
        const family = MARKER_FAMILIES.find((f) => f.id === head);
        if (!family) {
          if (head.length < 4 && MARKER_FAMILIES.some((f) => f.id.startsWith(head))) {
            carry = data.slice(start); // could still become one of ours
            break;
          }
          i = start + OSC.length;
          continue;
        }
        const bodyStart = start + OSC.length + family.id.length;
        const t = findTerminator(data, bodyStart, family.maxBody);
        if ('incomplete' in t) {
          carry = data.slice(start);
          break;
        }
        if ('malformedAt' in t) {
          i = t.malformedAt;
          continue;
        }
        const body = data.slice(bodyStart, t.end);
        const marker = family.id === '133;' ? parse133(body) : parse633(body);
        if (marker) out.push(marker);
        i = t.next;
      }
      return out;
    },
  };
}

/**
 * @typedef {Object} TerminalActivity
 * @property {'unknown'|'idle'|'running'|'failed'|'stopped'} status
 * @property {number | null} exitCode         last command's code (D); null if none yet
 * @property {number | null} commandStartedAt set on C, kept while running
 * @property {{ at: number, durationMs: number, exitCode: number } | null} lastFinish set on a D that follows a C
 */

/** @returns {TerminalActivity} */
export function initialActivity() {
  return { status: 'unknown', exitCode: null, commandStartedAt: null, lastFinish: null };
}

/**
 * The one transition function. Events: `{type:'marker', marker}`,
 * `{type:'exit'}` (the PTY ended), `{type:'spawn'}` (a new shell for this id).
 * Returns the SAME object when nothing changes.
 *  - unknown until the first A/B: a shell that never sends a marker is never guessed at;
 *  - C -> running; D after a C -> idle (0) or failed (non-zero) with lastFinish;
 *    a D with no C before it (no command was accepted) changes nothing.
 * @param {TerminalActivity} a
 * @param {{ type: string, marker?: Osc133Marker }} event
 * @param {number} now
 * @returns {TerminalActivity}
 */
export function reduceTerminalActivity(a, event, now) {
  if (event.type === 'spawn') return initialActivity();
  if (event.type === 'exit') {
    if (a.status === 'stopped' && a.commandStartedAt === null) return a;
    return { ...a, status: 'stopped', commandStartedAt: null };
  }
  if (event.type !== 'marker' || !event.marker) return a;
  const { kind, exitCode } = event.marker;
  if (kind === 'A' || kind === 'B') {
    return a.status === 'unknown' ? { ...a, status: 'idle' } : a;
  }
  if (kind === 'C') {
    return { ...a, status: 'running', commandStartedAt: now };
  }
  if (kind === 'D') {
    if (a.commandStartedAt === null) return a;
    if (exitCode === null) return { ...a, status: 'idle', commandStartedAt: null };
    return {
      status: exitCode === 0 ? 'idle' : 'failed',
      exitCode,
      commandStartedAt: null,
      lastFinish: { at: now, durationMs: now - a.commandStartedAt, exitCode },
    };
  }
  return a;
}

/**
 * True when the shell is at an idle prompt (integration seen, no command running).
 * @param {TerminalActivity | undefined} activity
 */
export function isAtPrompt(activity) {
  return activity?.status === 'idle' || activity?.status === 'failed';
}

/**
 * The `terminal-activity` stream topic's snapshot. Pure.
 * @param {Array<{ id: string, activity: TerminalActivity }>} entries
 * @returns {{ terminals: Record<string, TerminalActivity> }}
 */
export function computeTerminalActivity(entries) {
  /** @type {Record<string, TerminalActivity>} */
  const terminals = {};
  for (const { id, activity } of entries) terminals[id] = activity;
  return { terminals };
}

// ---------------------------------------------------------------------------
// Claude Code resume
// ---------------------------------------------------------------------------

/** A Claude Code session id. The id is TYPED into a shell, so nothing else passes. */
const SESSION_ID = SESSION_UUID;

/**
 * If an accepted command line starts Claude Code: the part of the ONE segment
 * that does -- the executable (or `npx ... @anthropic-ai/claude-code`) as
 * typed, without the segment's other arguments, which a resume must not
 * repeat -- plus the session id the segment itself resumes, when it names
 * one. Null for a line that does not start Claude (another agent included).
 * The parser is `agentCommand` in terminal-agents.js.
 * @param {string} line
 * @returns {{ invocation: string, sessionId: string | null } | null}
 */
export function claudeCommand(line) {
  const found = agentCommand(line);
  return found && found.agent === 'claude' ? { invocation: found.invocation, sessionId: found.sessionId } : null;
}

/**
 * The folder name Claude Code keeps a working directory's transcripts under,
 * `~/.claude/projects/<slug>`: every character that is not a letter or digit
 * becomes '-'. Verified 2026-10-16 against the 168 folder names on this
 * machine (`E:\PROJECTS\exsecai` -> `E--PROJECTS-exsecai`; `_` and `.`
 * -> `-`). Very long paths, which Claude may shorten, are not handled.
 * @param {string} cwd
 */
export function claudeProjectSlug(cwd) {
  return String(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Session ids of `<projectsDir>/<slug of cwd>/<id>.jsonl` files CREATED at or
 * after `since`, oldest first. Created, not modified: any other Claude in the
 * same folder (an editor, another console, an agent) keeps appending to ITS
 * transcript, and a modification time would hand us that session. Null when
 * a file's creation time is unavailable (birthtime 0): the candidates are then
 * unknown and the caller must fall back to Claude's own picker. A folder that
 * does not exist yet means no candidates (Claude creates it on the first
 * prompt); any other failure throws.
 * @param {{ projectsDir: string, cwd: string, since: number, stat?: (p: string) => Promise<{ birthtimeMs: number }> }} q
 * @returns {Promise<string[] | null>}
 */
export async function claudeSessionCandidates({ projectsDir, cwd, since, stat = (p) => fsp.stat(p) }) {
  const dir = path.join(projectsDir, claudeProjectSlug(cwd));
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const found = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const id = name.slice(0, -'.jsonl'.length);
    if (!SESSION_ID.test(id)) continue;
    const st = await stat(path.join(dir, name));
    if (!(st.birthtimeMs > 0)) return null;
    if (st.birthtimeMs >= since) found.push({ id, at: st.birthtimeMs });
  }
  return found.sort((x, y) => x.at - y.at).map((f) => f.id);
}

/**
 * The resume record. The id the accepted line itself resumed wins; otherwise
 * exactly one candidate that no other live Claude terminal claims names the
 * session; zero, several, or unknown (null) hand the choice to Claude's own
 * picker (`--resume` with no id). Never `--continue`: it takes the folder's
 * most recent conversation, the wrong one with two Claude terminals in a project.
 * @param {string} invocation - from claudeCommand
 * @param {string[] | null} candidates - from claudeSessionCandidates
 * @param {Set<string>} claimed - ids other live Claude terminals in the same folder hold
 * @param {string | null} [direct] - the session id the accepted line resumed (claudeCommand)
 * @returns {{ kind: 'claude', command: string, sessionId: string | null }}
 */
export function pickClaudeResume(invocation, candidates, claimed, direct = null) {
  const free = direct ? [direct] : (candidates ?? []).filter((id) => !claimed.has(id));
  const sessionId = (direct || candidates) && free.length === 1 ? free[0] : null;
  return { kind: 'claude', command: sessionId ? `${invocation} --resume ${sessionId}` : `${invocation} --resume`, sessionId };
}
