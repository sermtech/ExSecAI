import { fetchJSON, BASE, JSON_HEADERS, ApiError } from './base';

/**
 * Project terminals (docs/plans/2026-10-14-project-terminals-spec.md, "Contract").
 * The SERVER owns every terminal: its id, name, colour, project and the layout
 * of a project's terminals. A terminal outlives its shell -- after a dashboard
 * restart it is listed with `alive: false` and is started again under the SAME
 * id. The client never names an absolute path: `cwd` is display only, and the
 * one path it sends (`subdir` on create) is relative to the project.
 */

/** What the last shell markers said. `unknown` means no marker ever arrived. */
export interface TerminalActivity {
  status: 'unknown' | 'idle' | 'running' | 'failed' | 'stopped';
  /** The last command's exit code (D marker); null before any. */
  exitCode: number | null;
  /** Set when a command starts (C marker), kept while it runs. */
  commandStartedAt: number | null;
  /** Set when a command that was seen starting finishes. */
  lastFinish: { at: number; durationMs: number; exitCode: number } | null;
}

export interface TerminalRow {
  /** Stable for the terminal's whole life, across restarts. */
  id: string;
  /** "T{n}" until renamed; at most 40 characters. */
  name: string;
  /** One of TERMINAL_COLORS, or null. */
  color: string | null;
  workspaceId: string | null;
  /** Display only. */
  cwd: string;
  createdAt: number;
  /** A shell is running for it now. */
  alive: boolean;
  activity: TerminalActivity;
}

/**
 * The colours a terminal may carry. The SERVER is the one definition and
 * validates every PATCH; this mirror only lists what the picker offers, and a
 * colour the server refuses comes back as a 400 the caller toasts.
 */
export const TERMINAL_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as const;

/** Most characters a terminal name may hold (server-validated). */
export const TERMINAL_NAME_MAX = 40;

/** A project's terminals, as GET /projects/:wsKey answers them. `layout` is opaque
 *  JSON: validate it (`isValidSplitState`) before trusting it. */
export interface ProjectTerminalsResponse {
  terminals: TerminalRow[];
  layout: unknown;
  max: number;
}

const projectUrl = (wsKey: string, suffix = '') =>
  `${BASE}/terminal/projects/${encodeURIComponent(wsKey)}${suffix}`;
const terminalUrl = (id: string, suffix = '') =>
  `${BASE}/terminal/terminals/${encodeURIComponent(id)}${suffix}`;

export const getProjectTerminals = (wsKey: string) =>
  fetchJSON<ProjectTerminalsResponse>(projectUrl(wsKey));

/** Spawns the shell now. Rejects with ApiError 409 `{ error: 'terminal_cap', max }`
 *  past the per-project cap, 400 when the project directory is missing.
 *  `subdir` ("Open terminal here") is a folder RELATIVE to the project, never an
 *  absolute path; the server refuses one outside the project, or one that is
 *  not an existing folder, with 400 `bad_subdir` and spawns nothing. */
export const createProjectTerminal = (wsKey: string, body: { name?: string; subdir?: string } = {}) =>
  fetchJSON<TerminalRow>(projectUrl(wsKey, '/terminals'), {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body),
  });

export const putProjectLayout = async (wsKey: string, layout: object): Promise<void> => {
  const res = await fetch(projectUrl(wsKey, '/layout'), {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ layout }),
  });
  // 204 carries no body, so fetchJSON (which parses one) cannot be used here.
  if (!res.ok) throw new ApiError(res.status, await res.text());
};

export const patchTerminal = (id: string, patch: { name?: string; color?: string | null }) =>
  fetchJSON<TerminalRow>(terminalUrl(id), {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch),
  });

/** A new shell for a STOPPED terminal, same id and cwd. 409 `terminal_alive` if it is alive.
 *  `{ resume: true }` also types the checkpoint's resume command; 400
 *  `no_resume` when the checkpoint has none. `{ auto: true }` is the tile's
 *  auto-resume: the server re-checks eligibility (409 `not_eligible`) and types
 *  the resume command only when there is one. Without options: no body. */
export const startTerminal = (id: string, opts?: { resume?: boolean; auto?: boolean }) =>
  fetchJSON<TerminalRow>(terminalUrl(id, '/start'), opts?.resume || opts?.auto
    ? { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...(opts.resume && { resume: true }), ...(opts.auto && { auto: true }) }) }
    : { method: 'POST' });

/** As start, then types the checkpoint's last command line. */
export const rerunTerminal = (id: string) =>
  fetchJSON<TerminalRow>(terminalUrl(id, '/rerun'), { method: 'POST' });

/** A fresh shell under the SAME id, cwd, name and colour: a live one is
 *  killed first, a stopped one started. Creates nothing, so it works at the cap. */
export const restartTerminal = (id: string) =>
  fetchJSON<TerminalRow>(terminalUrl(id, '/restart'), { method: 'POST' });

/** Close a terminal: kills its shell (if any) and deletes it everywhere. */
export const deleteTerminalSession = (id: string) =>
  fetchJSON<{ ok: boolean }>(
    `${BASE}/terminal/sessions/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );

/** Every terminal, plus which one voice addresses and which was viewed last. Read
 *  once, to seed the voice-target badge before the first socket broadcast. */
export const listTerminalSessions = () =>
  fetchJSON<{ sessions: TerminalRow[]; voiceTargetSessionId: string | null; lastViewedSessionId: string | null }>(
    `${BASE}/terminal/sessions`,
  );

/** The coding agents a stopped terminal can be resumed into (scripts/core/terminal-agents.js). */
export type TerminalAgent = 'claude' | 'codex' | 'opencode' | 'pi';

/** The button label for each agent's resume. */
export const AGENT_LABEL: Record<TerminalAgent, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', pi: 'Pi' };

/** What a stopped terminal can be resumed with (an agent session). */
export interface TerminalResume { kind: TerminalAgent; command: string }

/** A stopped terminal's saved output, last command line and resume command,
 *  read from its checkpoint. The project contract has no other scrollback source. */
export const getTerminalCheckpoint = (id: string) =>
  fetchJSON<{
    ok: true;
    scrollback: string;
    lastCommandLine: string | null;
    resume: TerminalResume | null;
    savedAt: number | null;
    /** The server's one eligibility rule: stopped, interrupted (not `exit`ed), setting on. */
    autoResume: boolean;
  }>(terminalUrl(id, '/checkpoint'));

/**
 * The voice-terminal REST trio (docs/plans/2026-08-28-voice-terminal-control-design.md).
 * All three resolve "which terminal" against the SERVER-held voice target --
 * the mic-holding tab (a phone) and the terminal-showing desktop must agree,
 * and a server-side PTY is the one thing they both see.
 */

/** Type dictated text and/or press one enumerated key at the voice target
 *  (or an explicit session). Text is sanitised server-side; `key` is the only
 *  way a control byte travels. Rejects (ApiError) on 409 no_target, 404, 400. */
export const postTerminalInput = (input: {
  sessionId?: string;
  text?: string;
  key?: 'enter' | 'ctrl-c';
}) =>
  fetchJSON<{ ok: true; sessionId: string; typed: string; key: string | null }>(
    `${BASE}/terminal/input`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(input) },
  );

/** Point the voice target at a session by id (a UI click), by SPOKEN name
 *  (the terminalSelect payload), or at nobody (`{ sessionId: null }`). A spoken
 *  number ("two") with `project` set is the Nth live terminal of that project.
 *  Rejects on 404 no_match (body carries the live `names`), 404 out_of_range
 *  (body carries `count` and the sentence to speak as `error`) and 409 ambiguous. */
export const putTerminalVoiceTarget = (
  body: { sessionId: string | null } | { name: string; project?: string },
) =>
  fetchJSON<{ ok: true; sessionId: string | null; name: string | null; project: string | null }>(
    `${BASE}/terminal/voice-target`,
    { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(body) },
  );

/** Record the terminal VIEWED last (server-held, global); `null` clears it.
 *  Rejects on 404 no_match for an id with no live session. */
export const putTerminalLastViewed = (sessionId: string | null) =>
  fetchJSON<{ ok: true; sessionId: string | null }>(
    `${BASE}/terminal/last-viewed`,
    { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ sessionId }) },
  );

/** The rendered tail, bounded for speech, of the given session or else the voice
 *  target. '' is a real answer (an empty terminal); failures reject. */
export const getTerminalVoiceRead = (sessionId?: string) =>
  fetchJSON<{ ok: true; sessionId: string; name: string; text: string }>(
    `${BASE}/terminal/voice-read${sessionId === undefined ? '' : `?sessionId=${encodeURIComponent(sessionId)}`}`,
  );
