/**
 * terminal-agents.js -- the ONE definition site for which coding agents a
 * terminal can resume, and how: binary names, how to spot an agent in an
 * accepted command line, how to read a resume id already on it, how to build
 * the resume command, and the hook record (`agent-session.json`) a running
 * agent leaves behind. Pure; no I/O.
 */

/** @typedef {'claude' | 'codex' | 'opencode' | 'pi'} AgentName */
/**
 * The hook record at `<terminal dir>/agent-session.json`.
 * @typedef {{ agent: AgentName, sessionId: string, sessionFile: string | null, cwd: string, source: string, at: number }} AgentSessionRecord
 */
/**
 * @typedef {{
 *   binaries: Set<string>,
 *   npxPackage: string,
 *   validId: (v: string) => boolean,
 *   lineId: (args: string[]) => string | null,
 *   resume: (invocation: string, target: string) => string,
 * }} AgentRow
 */

/** A UUID (any version; Codex and Pi use v7). The id is TYPED into a shell, so nothing else passes. */
export const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPENCODE_ID = /^ses_[A-Za-z0-9]+$/;
// An absolute .jsonl path with no quote, backtick, `$` or control character (it is typed inside "...").
const ABSOLUTE_JSONL = /^(?:[A-Za-z]:[\\/]|\/)[^\0-\x1f"`$]*\.jsonl$/;
const NPX_BINARIES = new Set(['npx', 'npx.cmd', 'npx.exe', 'npx.ps1']);

const unquote = (raw) => raw.replace(/^["']|["']$/g, '');

/** @param {string} name */
const binaries = (name) => new Set([name, `${name}.exe`, `${name}.cmd`, `${name}.ps1`]);

/**
 * The validated value of an option given as `--long <v>`, `-s <v>` or
 * `--long=<v>` in `args`, or null.
 * @param {string[]} args
 * @param {string[]} flags - e.g. ['--resume', '-r']
 * @param {(v: string) => boolean} valid
 */
function optionValue(args, flags, valid) {
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    let v = null;
    if (flags.includes(a)) v = args[k + 1];
    else {
      const eq = flags.find((f) => f.startsWith('--') && a.startsWith(`${f}=`));
      if (eq) v = a.slice(eq.length + 1);
    }
    if (v != null) return valid(unquote(v)) ? unquote(v) : null;
  }
  return null;
}

/** @type {Record<AgentName, AgentRow>} */
export const AGENTS = {
  claude: {
    binaries: binaries('claude'),
    npxPackage: '@anthropic-ai/claude-code',
    validId: (v) => SESSION_UUID.test(v),
    lineId: (args) => optionValue(args, ['--resume', '-r'], (v) => SESSION_UUID.test(v)),
    resume: (invocation, id) => `${invocation} --resume ${id}`,
  },
  codex: {
    binaries: binaries('codex'),
    npxPackage: '@openai/codex',
    validId: (v) => SESSION_UUID.test(v),
    // `codex resume <id>`: a subcommand, not an option.
    lineId: (args) => {
      const k = args.indexOf('resume');
      return k >= 0 && args[k + 1] != null && SESSION_UUID.test(unquote(args[k + 1])) ? unquote(args[k + 1]) : null;
    },
    resume: (invocation, id) => `${invocation} resume ${id}`,
  },
  opencode: {
    binaries: binaries('opencode'),
    npxPackage: 'opencode-ai',
    validId: (v) => OPENCODE_ID.test(v),
    lineId: (args) => optionValue(args, ['--session', '-s'], (v) => OPENCODE_ID.test(v)),
    resume: (invocation, id) => `${invocation} --session ${id}`,
  },
  pi: {
    binaries: binaries('pi'),
    npxPackage: '@mariozechner/pi-coding-agent',
    // Pi resumes by session FILE (absolute .jsonl; may hold spaces) or by UUID id.
    validId: (v) => SESSION_UUID.test(v) || ABSOLUTE_JSONL.test(v),
    lineId: (args) => optionValue(args, ['--session'], (v) => SESSION_UUID.test(v) || ABSOLUTE_JSONL.test(v)),
    resume: (invocation, target) => (SESSION_UUID.test(target) ? `${invocation} --session ${target}` : `${invocation} --session "${target}"`),
  },
};

/** The record `source` values that may replace an earlier record inside ONE agent invocation. */
export const REPLACING_SOURCES = {
  claude: ['clear', 'resume', 'compact'],
  codex: ['clear', 'resume', 'compact'],
  pi: ['new', 'resume', 'fork'],
  // OpenCode records come only from root sessions (subsessions have a parentID and write none).
  opencode: ['switch'],
};

/**
 * Whether a record from `source` may replace the record already held for the
 * same agent invocation. Throws on an unknown agent.
 * @param {AgentName} agent
 * @param {string} source
 */
export function mayReplace(agent, source) {
  if (!Object.hasOwn(REPLACING_SOURCES, agent)) throw new Error(`unknown agent: ${agent}`);
  return REPLACING_SOURCES[agent].includes(source);
}

/**
 * A command line split into the commands it runs: on `;`, `|`, `&&` and `||`
 * outside quotes. A single `&` is PowerShell's call operator, not a separator.
 * @param {string} line
 * @returns {string[]}
 */
export function commandSegments(line) {
  const out = [];
  let cur = '';
  /** @type {string | null} */
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||') { out.push(cur); cur = ''; i++; continue; }
    if (ch === ';' || ch === '|') { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * If an accepted command line starts a known agent: which one, the part of the
 * ONE segment that does -- the executable (or `npx ... <package>`) as typed,
 * without the segment's other arguments (a resume must not repeat
 * `-p "<prompt>"`) and without the other commands on the line -- plus the
 * resume id the segment itself names (for Pi: a session file path or a UUID),
 * or null. The first segment that starts an agent wins. Null for any other line.
 * @param {string} line
 * @returns {{ agent: AgentName, invocation: string, sessionId: string | null } | null}
 */
export function agentCommand(line) {
  const base = (raw) => unquote(raw).split(/[\\/]/).pop().toLowerCase();
  for (const segment of commandSegments(String(line || ''))) {
    const raws = segment.match(/"[^"]*"|'[^']*'|\S+/g) || [];
    const i = raws[0] === '&' ? 1 : 0; // PowerShell's call operator
    if (i >= raws.length) continue;
    for (const [agent, row] of Object.entries(AGENTS)) {
      if (row.binaries.has(base(raws[i]))) {
        return { agent: /** @type {AgentName} */ (agent), invocation: raws.slice(0, i + 1).join(' '), sessionId: row.lineId(raws.slice(i + 1)) };
      }
    }
    if (NPX_BINARIES.has(base(raws[i]))) {
      for (let k = i + 1; k < raws.length; k++) {
        const v = unquote(raws[k]);
        for (const [agent, row] of Object.entries(AGENTS)) {
          if (v === row.npxPackage || v.startsWith(`${row.npxPackage}@`)) {
            return { agent: /** @type {AgentName} */ (agent), invocation: raws.slice(0, k + 1).join(' '), sessionId: row.lineId(raws.slice(k + 1)) };
          }
        }
      }
    }
  }
  return null;
}

/**
 * The command that reopens a session. Throws on an unknown agent or an id
 * (or Pi file) that fails the agent's validator: it is typed into a shell.
 * Pi prefers `sessionFile` over `sessionId`.
 * @param {AgentName} agent
 * @param {string} invocation - from agentCommand
 * @param {{ sessionId?: string | null, sessionFile?: string | null }} target
 * @returns {string}
 */
export function resumeCommand(agent, invocation, { sessionId, sessionFile } = {}) {
  if (!Object.hasOwn(AGENTS, agent)) throw new Error(`unknown agent: ${agent}`);
  const row = AGENTS[agent];
  const id = agent === 'pi' && sessionFile ? sessionFile : sessionId;
  if (typeof id !== 'string' || !row.validId(id)) throw new Error(`invalid ${agent} session id: ${JSON.stringify(id)}`);
  return row.resume(invocation, id);
}

/**
 * Validate a hook record read from `agent-session.json`. Null when anything
 * is missing or mistyped; `sessionFile` is optional (null when absent).
 * @param {unknown} obj
 * @returns {AgentSessionRecord | null}
 */
export function parseAgentSessionRecord(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const r = /** @type {Record<string, unknown>} */ (obj);
  if (typeof r.agent !== 'string' || !Object.hasOwn(AGENTS, r.agent)) return null;
  const agent = /** @type {AgentName} */ (r.agent);
  if (typeof r.sessionId !== 'string' || !AGENTS[agent].validId(r.sessionId)) return null;
  if (r.sessionFile != null && (typeof r.sessionFile !== 'string' || !r.sessionFile)) return null;
  if (typeof r.cwd !== 'string' || !r.cwd) return null;
  if (typeof r.source !== 'string' || !r.source) return null;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at)) return null;
  return { agent, sessionId: r.sessionId, sessionFile: /** @type {string | null} */ (r.sessionFile ?? null), cwd: r.cwd, source: r.source, at: r.at };
}
