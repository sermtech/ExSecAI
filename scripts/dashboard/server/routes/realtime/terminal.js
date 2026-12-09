import { Router } from 'express';
import { WebSocketServer } from 'ws';
import {
  terminalSessionManager,
  TerminalError,
  MAX_TERMINALS_PER_PROJECT,
  GENERAL_KEY,
} from '../../lib/terminal-session-manager.js';
import { safeSend } from '../../lib/ws-helpers.js';
import { withErrorHandler } from '../../lib/route-helpers.js';
import { TERMINAL_CONTROL_KEYS } from '../../../../core/terminal-dictation.js';
import { NUMBER_WORDS } from '../../../../core/voice-chat-number.js';
import { parseTerminalNumber, terminalByNumber, terminalCountLine } from '../../../../core/voice-terminal-number.js';
import { renderScrollback, speakableTail, READ_DEFAULTS } from '../../lib/terminal-read.js';
import { VIEW_RESET } from '../../lib/terminal-emulator.js';

/** Largest saved project layout, serialized. Contract: 413 past 64 KB. */
const LAYOUT_MAX_BYTES = 64 * 1024;

/** The agent read (`GET /terminals/:id/tail`): default and largest line count. */
const TAIL_DEFAULT_LINES = 60;
const TAIL_MAX_LINES = 400;

/** A chat key as the capability layer passes it: `<projectId>/<chatId>`. */
const isChatKey = (v) => typeof v === 'string' && v.length <= 200 && /^[^/\s]+\/[^/\s]+$/.test(v);

/**
 * Set up terminal REST endpoints + WebSocket handler.
 *
 * PTYs live in the terminal host (scripts/dashboard/terminal-host/), reached
 * through TerminalSessionManager; they survive WS disconnects and dashboard restarts.
 * Every connected client sees every terminal -- there is no per-session
 * sharing flag. Terminals are CREATED over REST only
 * (POST /projects/:wsKey/terminals); a socket attaches to an existing id and
 * never spawns one.
 *
 * @param {string} projectRoot - Absolute path to the DATA root (General's directory)
 * @param {{ wsManager?: { get: (id:string) => ({ directory?: string } | null) },
 *           getTerminalReadBounds?: () => ({ readLines: number, readMaxChars: number }),
 *           getTerminalAutoResume?: () => string,
 *           terminalsDir?: string,
 *           manager?: import('../../lib/terminal-session-manager.js').TerminalSessionManager }} [deps]
 *        Optional workspace manager so a terminal can be scoped to a workspace
 *        directory (the client names the project key; the server resolves the
 *        path -- the client never supplies an arbitrary cwd).
 *        `getTerminalReadBounds` is the injected-getter pattern (`isAllowed`,
 *        `getTurnThreshold`): index.js wires it to voice.json's `terminal`
 *        section, read PER REQUEST so a settings change lands on the next
 *        "read it" rather than the next restart. Absent = READ_DEFAULTS.
 *        `getTerminalAutoResume` returns the `terminal_auto_resume` setting, read per
 *        request; absent means 'off'.
 *        `terminalsDir` (from `workspace-context.js#terminalsDir`) turns on
 *        the persistent registry and the terminal host; absent means no
 *        shell can be created (the registry is memory-only).
 *        `manager` defaults to the process singleton; a test passes its own.
 * @returns {{ router: import('express').Router, wss: WebSocketServer, ready: Promise<void> }}
 *        `ready` settles when the registry has loaded and the terminal host
 *        is connected (and rejects on an unreadable registry or a host that
 *        will not start); index.js awaits it before listening, so no request
 *        sees a half-booted terminal list.
 */
export function setupTerminal(projectRoot, { wsManager, getTerminalReadBounds, getTerminalAutoResume, terminalsDir, manager = terminalSessionManager } = {}) {
  const terminalSessionManager = manager;
  const ready = terminalSessionManager.configure({ terminalsDir, getAutoResume: getTerminalAutoResume });

  /**
   * Where a project's terminals run -- the ONE place that is decided. `general` (or nothing)
   * is the data root with `workspaceId: null`; a workspace id resolves to its
   * directory. Null for an id that names no workspace: the client never
   * supplies a path.
   * @param {string | null | undefined} key
   * @returns {{ workspaceId: string | null, cwd: string } | null}
   */
  function resolveProject(key) {
    if (!key || key === GENERAL_KEY) return { workspaceId: null, cwd: projectRoot };
    const rec = wsManager ? wsManager.get(key) : null;
    if (rec && rec.directory) return { workspaceId: key, cwd: rec.directory };
    return null;
  }

  /**
   * The project a terminal is listed under: its workspace, or General when it
   * has none -- or when its workspace no longer exists, so a terminal is never
   * silently dropped (the chat-projects rule).
   */
  const projectKeyOf = (t) => (t.workspaceId && resolveProject(t.workspaceId) ? t.workspaceId : GENERAL_KEY);

  /** Answer a TerminalError with its own status and body; anything else becomes withErrorHandler's 500. */
  function refuse(res, err) {
    if (!(err instanceof TerminalError)) throw err;
    res.status(err.status).json(err.body);
  }

  /**
   * THE AGENT PATH (docs/plans/2026-11-04-gm-workspaces-terminals.md): a body that HAS a
   * `caller` key comes from the `terminal` capability; without one (the UI, voice) nothing
   * below applies. A null caller -- the exsecai CLI, a heartbeat task, any run with no chat --
   * is refused (403): no input, restart or close happens unattended. `caller` is a loopback
   * claim, as everywhere in the capability layer.
   * @returns {[number, object] | null} the refusal to answer, or null to go on
   */
  function callerRefusal(body) {
    if (!Object.hasOwn(body, 'caller')) return null;
    if (body.caller === null) {
      return [403, { error: 'Terminals are driven only from a chat with the owner in it; this request has no calling chat', code: 'no_caller' }];
    }
    if (!isChatKey(body.caller)) return [400, { error: 'caller must be a chat key (<projectId>/<chatId>) or null', code: 'bad_caller' }];
    return null;
  }

  /**
   * The line an agent must repeat when it acts on a terminal its chat did not open; null
   * for its own. Computed BEFORE the action (a close removes the row).
   * @param {string} verb - "typed into" | "restarted" | "closed"
   */
  function agentNotice(verb, id, caller) {
    const row = terminalSessionManager.getTerminalRow(id);
    if (!row || row.createdBy === caller) return null;
    return `${verb} ${row.name}, a terminal ${row.createdBy === null ? 'you' : 'another chat'} opened`;
  }

  /** @type {Set<import('ws').WebSocket>} Sockets subscribed to session-list broadcasts. */
  const subscribers = new Set();

  function broadcastSessionsUpdate() {
    const sessions = terminalSessionManager.list();
    const voiceTargetSessionId = terminalSessionManager.getVoiceTarget();
    const lastViewedSessionId = terminalSessionManager.getLastViewed();
    for (const ws of subscribers) {
      if (ws.readyState !== 1 /* WebSocket.OPEN */) continue;
      safeSend(ws, { type: 'sessions-updated', sessions, voiceTargetSessionId, lastViewedSessionId });
    }
  }
  terminalSessionManager.onChange(broadcastSessionsUpdate);

  // ---------- REST router ----------
  const router = Router();

  // GET /api/terminal/sessions
  router.get('/sessions', (_req, res) => {
    res.json({
      sessions: terminalSessionManager.list(),
      voiceTargetSessionId: terminalSessionManager.getVoiceTarget(),
      lastViewedSessionId: terminalSessionManager.getLastViewed(),
    });
  });

  // DELETE /api/terminal/sessions/:id -- CLOSE a terminal, live or stopped:
  // kills its PTY (if any), deletes its registry entry, its checkpoint folder
  // and its id from that project's layout. The only way a terminal goes away.
  // An agent (a body with `caller`) gets callerRefusal and, on success, `notice`.
  router.delete('/sessions/:id', withErrorHandler('close terminal', async (req, res) => {
    const body = req.body || {};
    const refusal = callerRefusal(body);
    if (refusal) return res.status(refusal[0]).json(refusal[1]);
    const agent = Object.hasOwn(body, 'caller');
    const notice = agent ? agentNotice('closed', req.params.id, body.caller) : null;
    if (!(await terminalSessionManager.closeTerminal(req.params.id))) {
      return res.status(404).json({ error: 'Session not found' });
    }
    res.json(agent ? { ok: true, notice } : { ok: true });
  }));

  // ---------- The terminal host (docs/plans/2026-10-16-terminal-survival-plan.md, Phase A) ----------

  // GET /api/terminal/host -> { running, pid, version, codeHash, stale, sessions: [{ id, pid }] }.
  // `stale` is true when the host's code differs from the code on disk now
  // (it keeps running: its shells live in it). No UI reads this yet.
  router.get('/host', withErrorHandler('terminal host info', async (_req, res) => {
    res.json(await terminalSessionManager.getHostInfo());
  }));

  // POST /api/terminal/host/restart -> the new host's info. ENDS EVERY SHELL:
  // the host writes each final checkpoint and exits (every terminal becomes a
  // stopped row with a cold restore), then a fresh host starts on current code.
  router.post('/host/restart', withErrorHandler('restart terminal host', async (_req, res) => {
    res.json(await terminalSessionManager.restartHost());
  }));

  // ---------- Project terminals (docs/plans/2026-10-14-project-terminals-spec.md) ----------

  // GET /api/terminal/projects/:wsKey -> { terminals: TerminalRow[], layout, max }
  router.get('/projects/:wsKey', withErrorHandler('list project terminals', async (req, res) => {
    const { wsKey } = req.params;
    if (!resolveProject(wsKey)) return res.status(404).json({ error: `No project ${wsKey}` });
    res.json({
      terminals: terminalSessionManager.list().filter((t) => projectKeyOf(t) === wsKey),
      layout: terminalSessionManager.getLayout(wsKey),
      max: MAX_TERMINALS_PER_PROJECT,
    });
  }));

  // POST /api/terminal/projects/:wsKey/terminals { name?, subdir? } -> 201 TerminalRow.
  // The PTY is spawned now, 120x30, resized on attach. 409 past the cap, 400
  // when the project directory is missing. `subdir` ("Open terminal here") is
  // PROJECT-RELATIVE and must name an existing folder inside the project, else
  // 400 `bad_subdir` and nothing is spawned (the manager decides; see resolveSubdir).
  // `createdBy` (optional) is the chat key of the agent chat opening it (the `terminal`
  // capability passes its caller); it decides whether a later agent send carries a notice.
  router.post('/projects/:wsKey/terminals', withErrorHandler('create project terminal', async (req, res) => {
    const project = resolveProject(req.params.wsKey);
    if (!project) return res.status(404).json({ error: `No project ${req.params.wsKey}` });
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const subdir = req.body && Object.hasOwn(req.body, 'subdir') ? req.body.subdir : undefined;
    const createdBy = req.body?.createdBy ?? null;
    if (createdBy !== null && !isChatKey(createdBy)) {
      return res.status(400).json({ error: 'createdBy must be a chat key (<projectId>/<chatId>) or null', code: 'bad_created_by' });
    }
    try {
      res.status(201).json(await terminalSessionManager.createTerminal({ ...project, name, subdir, createdBy }));
    } catch (err) { refuse(res, err); }
  }));

  // PUT /api/terminal/projects/:wsKey/layout { layout } -> 204. Opaque JSON:
  // the CLIENT validates it on load (isValidSplitState); the server never
  // imports client source. 413 past 64 KB.
  router.put('/projects/:wsKey/layout', withErrorHandler('save project layout', async (req, res) => {
    const { wsKey } = req.params;
    if (!resolveProject(wsKey)) return res.status(404).json({ error: `No project ${wsKey}` });
    const layout = req.body?.layout;
    if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
      return res.status(400).json({ error: 'Body must include `layout` (object)' });
    }
    if (Buffer.byteLength(JSON.stringify(layout), 'utf8') > LAYOUT_MAX_BYTES) {
      return res.status(413).json({ error: `layout is larger than ${LAYOUT_MAX_BYTES} bytes` });
    }
    await terminalSessionManager.setLayout(wsKey, layout);
    res.status(204).end();
  }));

  // PATCH /api/terminal/terminals/:id { name?, color? } -> TerminalRow, on disk first.
  router.patch('/terminals/:id', withErrorHandler('update terminal', async (req, res) => {
    const body = req.body || {};
    try {
      res.json(await terminalSessionManager.updateTerminal(req.params.id, {
        name: Object.hasOwn(body, 'name') ? body.name : undefined,
        color: Object.hasOwn(body, 'color') ? body.color : undefined,
      }));
    } catch (err) { refuse(res, err); }
  }));

  // POST /api/terminal/terminals/:id/start { resume?: true, auto?: true } -> TerminalRow. A
  // new shell for a STOPPED terminal under the SAME id and cwd, its saved
  // history shown above a divider; 409 if it is running. With `resume: true`
  // it then types the checkpoint's resume command (e.g. `claude --resume <id>`)
  // + Enter at the new prompt; 400 `no_resume` (nothing started) without one.
  // With `auto: true` (the tile's auto-resume) the eligibility rule is re-checked
  // (409 `not_eligible`), then it types the resume command when there is one.
  router.post('/terminals/:id/start', withErrorHandler('start terminal', async (req, res) => {
    const resume = req.body?.resume === true;
    const auto = req.body?.auto === true;
    try {
      res.json(await terminalSessionManager.startTerminal(req.params.id, { resume, auto }));
    } catch (err) { refuse(res, err); }
  }));

  // POST /api/terminal/terminals/:id/rerun -> as start, then types the
  // checkpoint's lastCommandLine + Enter (none known: only starts the shell).
  router.post('/terminals/:id/rerun', withErrorHandler('rerun terminal', async (req, res) => {
    try {
      res.json(await terminalSessionManager.startTerminal(req.params.id, { rerun: true }));
    } catch (err) { refuse(res, err); }
  }));

  // POST /api/terminal/terminals/:id/restart -> TerminalRow. A fresh shell
  // under the SAME id, cwd, name and colour: a live one is killed first, a
  // stopped one is started. The registry entry and layout leaf stay, so it
  // works at the cap.
  // An agent (a body with `caller`) gets callerRefusal and, on success, `notice` beside the row.
  router.post('/terminals/:id/restart', withErrorHandler('restart terminal', async (req, res) => {
    const body = req.body || {};
    const refusal = callerRefusal(body);
    if (refusal) return res.status(refusal[0]).json(refusal[1]);
    const agent = Object.hasOwn(body, 'caller');
    const notice = agent ? agentNotice('restarted', req.params.id, body.caller) : null;
    try {
      const row = await terminalSessionManager.restartTerminal(req.params.id);
      res.json(agent ? { ...row, notice } : row);
    } catch (err) { refuse(res, err); }
  }));

  // GET /api/terminal/terminals/:id/checkpoint
  //   -> { ok, scrollback, lastCommandLine, resume: {kind, command} | null, savedAt: number | null,
  //        autoResume: boolean }.
  // A STOPPED terminal's saved output for read-only replay, RENDERED to plain
  // lines at the saved geometry (the same emulator pass the voice read uses),
  // because the saved ANSI is full of escapes that a <pre> would print as
  // garbage. `resume` is set when Claude Code was running at shutdown/exit.
  // 404 for anything that is not a stopped terminal.
  router.get('/terminals/:id/checkpoint', withErrorHandler('read terminal checkpoint', async (req, res) => {
    const saved = await terminalSessionManager.getStoppedCheckpoint(req.params.id);
    if (saved === null) {
      return res.status(404).json({ error: 'No stopped terminal with that id' });
    }
    const lines = await renderScrollback(saved.ansi, { cols: saved.cols, rows: saved.rows });
    res.json({
      ok: true,
      lastCommandLine: saved.lastCommandLine,
      scrollback: lines.join('\n'),
      resume: saved.resume,
      savedAt: saved.savedAt,
      autoResume: saved.autoResume,
    });
  }));

  /**
   * Resolve a SPOKEN name to live sessions. Case-insensitive exact match on
   * the session name, with two spoken forms folded in: a leading "terminal "
   * is dropped ("terminal build" -> "build") and a bare number word becomes
   * the default label ("three" / "terminal three" -> "t3").
   * @param {string} name
   * @returns {Array<{ id: string, name: string }>} every live match
   */
  function resolveSessionsByName(name) {
    const spoken = String(name || '').trim().toLowerCase();
    if (!spoken) return [];
    const bare = spoken.replace(/^terminal\s+/, '');
    const candidates = new Set([spoken, bare]);
    // Spoken number words (core/voice-chat-number.js, shared with "chat N"), so
    // "switch terminal three" reaches the default "T3".
    const digits = NUMBER_WORDS[bare] ? String(NUMBER_WORDS[bare]) : (/^\d+$/.test(bare) ? bare : null);
    if (digits) candidates.add(`t${digits}`);
    return terminalSessionManager.list()
      .filter((s) => s.alive && candidates.has(s.name.trim().toLowerCase()))
      .map((s) => ({ id: s.id, name: s.name }));
  }

  // PUT /api/terminal/last-viewed  { sessionId } | { sessionId: null }
  // The terminal now on screen in some client; "switch to terminal" opens it. A
  // non-live id is 404 no_match and changes nothing; any other body is 400.
  router.put('/last-viewed', (req, res) => {
    const body = req.body || {};
    if (body.sessionId !== null && typeof body.sessionId !== 'string') {
      return res.status(400).json({ error: 'Body must include `sessionId` (string|null)' });
    }
    if (!terminalSessionManager.setLastViewed(body.sessionId)) {
      return res.status(404).json({ error: 'Session not found', code: 'no_match' });
    }
    return res.json({ ok: true, sessionId: body.sessionId });
  });

  // PUT /api/terminal/voice-target  { sessionId } | { sessionId: null } | { name, project? }
  // Points voice input at one PTY. By id (a UI click) or by SPOKEN name (the
  // "switch terminal" voice action's payload). With `project` (the project key on
  // screen) a spoken NUMBER means a position: "two" is the 2nd live terminal of
  // that project in creation order, not the name T2; out of range is 404
  // out_of_range with the count line to speak. Every 200 carries `project`: the
  // target's project key, null when the target is cleared. A miss answers 404 and NAMES
  // the live sessions so the caller can say what would have worked; a
  // duplicate name is 409 and sets nothing -- guessing between two terminals
  // is exactly the misroute this feature exists to avoid.
  router.put('/voice-target', (req, res) => {
    const body = req.body || {};

    if (typeof body.name === 'string') {
      const number = typeof body.project === 'string' ? parseTerminalNumber(body.name) : null;
      if (number !== null) {
        const rows = terminalSessionManager.list();
        const hit = terminalByNumber(rows, body.project, number, projectKeyOf);
        if (hit.error) {
          return res.status(404).json({ error: terminalCountLine(number, hit.count), code: hit.error, count: hit.count });
        }
        terminalSessionManager.setVoiceTarget(hit.id);
        const row = rows.find((r) => r.id === hit.id);
        return res.json({ ok: true, sessionId: hit.id, name: row.name, project: body.project });
      }
      const matches = resolveSessionsByName(body.name);
      const names = terminalSessionManager.list().filter((s) => s.alive).map((s) => s.name);
      if (matches.length === 0) {
        return res.status(404).json({ error: `No terminal named "${body.name}"`, code: 'no_match', names });
      }
      if (matches.length > 1) {
        return res.status(409).json({ error: `"${body.name}" names ${matches.length} terminals`, code: 'ambiguous', names });
      }
      terminalSessionManager.setVoiceTarget(matches[0].id);
      const matched = terminalSessionManager.getTerminalRow(matches[0].id);
      return res.json({ ok: true, sessionId: matches[0].id, name: matches[0].name, project: matched ? projectKeyOf(matched) : null });
    }

    if (body.sessionId === null) {
      terminalSessionManager.setVoiceTarget(null);
      return res.json({ ok: true, sessionId: null, name: null, project: null });
    }
    if (typeof body.sessionId === 'string') {
      if (!terminalSessionManager.setVoiceTarget(body.sessionId)) {
        return res.status(404).json({ error: 'Session not found', code: 'no_match' });
      }
      const info = terminalSessionManager.getSessionInfo(body.sessionId);
      return res.json({ ok: true, sessionId: body.sessionId, name: info?.name ?? null, project: info ? projectKeyOf(info) : null });
    }

    return res.status(400).json({ error: 'Body must include `sessionId` (string|null) or `name` (string)' });
  });

  // POST /api/terminal/input  { sessionId?, text?, key? }
  // The voice path's write. `sessionId` absent means the voice target; no
  // target is a 409, never a guess. `text` is dictation and goes through the
  // sanitiser (here AND in the manager -- idempotent); `key` is the enumerated
  // door (enter / ctrl-c) and the ONLY way this endpoint emits a control byte.
  // Text is written before the key, which is what lets one request stage a
  // command and run it.
  //
  // An agent (a body with `caller`, see callerRefusal) must name the terminal (no voice-target
  // fallback), and typing into a terminal its chat did not open answers `notice`, a line the
  // capability puts first so the agent repeats it to the owner.
  router.post('/input', (req, res) => {
    const body = req.body || {};
    const refusal = callerRefusal(body);
    if (refusal) return res.status(refusal[0]).json(refusal[1]);
    const agent = Object.hasOwn(body, 'caller');
    if (agent && typeof body.sessionId !== 'string') {
      return res.status(400).json({ error: 'An agent send must name its terminal (sessionId)', code: 'session_required' });
    }
    const explicit = typeof body.sessionId === 'string' ? body.sessionId : null;
    const sessionId = explicit ?? terminalSessionManager.getVoiceTarget();
    if (!sessionId) {
      return res.status(409).json({ error: 'No terminal is set as the voice target', code: 'no_target' });
    }
    if (!terminalSessionManager.hasSession(sessionId)) {
      return res.status(404).json({ error: 'Session not found', code: 'no_match' });
    }

    const key = body.key === undefined ? null : body.key;
    if (key !== null && !Object.hasOwn(TERMINAL_CONTROL_KEYS, key)) {
      return res.status(400).json({ error: `Unknown key ${JSON.stringify(key)}`, code: 'unknown_key' });
    }

    const rawText = typeof body.text === 'string' ? body.text : '';
    const typed = rawText ? terminalSessionManager.typeIntoSession(sessionId, rawText) : '';
    if (!typed && !key) {
      // Nothing survived sanitising and no key was asked for: a loud no-op.
      // Silence here would read as a paste that happened.
      return res.status(400).json({ error: 'Nothing to send after sanitising', code: 'nothing_to_send' });
    }
    if (key) terminalSessionManager.pressKey(sessionId, key);

    if (!agent) return res.json({ ok: true, sessionId, typed, key });
    res.json({ ok: true, sessionId, typed, key, notice: agentNotice('typed into', sessionId, body.caller) });
  });

  // GET /api/terminal/terminals/:id/tail?lines=60 -> { ok, id, name, lines }
  // The last `lines` (1..400, default 60) of a live terminal's rendered screen, UNABRIDGED --
  // what an agent reads to judge a command's output. voice-read stays the SPEECH read
  // (speakableTail trims for listening). 404 unknown, 409 `terminal_stopped`.
  router.get('/terminals/:id/tail', withErrorHandler('read terminal tail', async (req, res) => {
    const raw = req.query.lines;
    const lines = raw === undefined ? TAIL_DEFAULT_LINES : Number(raw);
    if (!Number.isInteger(lines) || lines < 1 || lines > TAIL_MAX_LINES) {
      return res.status(400).json({ error: `lines must be an integer 1..${TAIL_MAX_LINES}`, code: 'bad_lines' });
    }
    const row = terminalSessionManager.getTerminalRow(req.params.id);
    if (!row) return res.status(404).json({ error: 'Terminal not found', code: 'no_match' });
    const rendered = row.alive ? await terminalSessionManager.getRenderedLines(row.id) : null;
    if (rendered === null) {
      return res.status(409).json({ error: `Terminal ${row.name} is stopped; restart it first`, code: 'terminal_stopped' });
    }
    res.json({ ok: true, id: row.id, name: row.name, lines: rendered.slice(-lines) });
  }));

  // GET /api/terminal/voice-read?sessionId=
  // The tail of a terminal, rendered for speech. On demand only: "read it" is
  // the trigger, never a heuristic. (Command completion is now known from the
  // shell's OSC 133 markers -- the `terminal-activity` topic -- but nothing
  // reads aloud on it.)
  router.get('/voice-read', async (req, res) => {
    const explicit = typeof req.query.sessionId === 'string' ? req.query.sessionId : null;
    const sessionId = explicit ?? terminalSessionManager.getVoiceTarget();
    if (!sessionId) {
      return res.status(409).json({ error: 'No terminal is set as the voice target', code: 'no_target' });
    }
    const info = terminalSessionManager.getSessionInfo(sessionId);
    if (!info) {
      return res.status(404).json({ error: 'Session not found', code: 'no_match' });
    }
    try {
      // The session's own server-side screen: already the final rendered
      // state, so no replay of raw bytes is needed (or possible).
      const rendered = await terminalSessionManager.getRenderedLines(sessionId);
      if (rendered === null) {
        return res.status(404).json({ error: 'Session not found', code: 'no_match' });
      }
      let bounds = { lines: READ_DEFAULTS.lines, maxChars: READ_DEFAULTS.maxChars };
      if (getTerminalReadBounds) {
        // Inside the try on purpose (the getTurnThreshold posture): a config
        // read failing must degrade the bounds, not the read.
        try {
          const t = getTerminalReadBounds();
          bounds = { lines: t.readLines ?? READ_DEFAULTS.lines, maxChars: t.readMaxChars ?? READ_DEFAULTS.maxChars };
        } catch { /* fall back to READ_DEFAULTS */ }
      }
      const text = speakableTail(rendered, bounds);
      res.json({ ok: true, sessionId, name: info.name, text });
    } catch (err) {
      // Loud, never a silent empty read: an owner listening for output must
      // not hear silence and conclude the terminal is idle.
      res.status(500).json({ error: `Render failed: ${err.message}`, code: 'render_failed' });
    }
  });

  // ---------- WebSocket handler ----------
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws) => {
    console.log('[Terminal WS] Client connected');

    /** @type {string | null} */
    let boundSessionId = null;

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'subscribe-sessions') {
        // Lightweight subscription channel used by the rail to receive
        // `sessions-updated` broadcasts without attaching to a PTY.
        subscribers.add(ws);
        safeSend(ws, {
          type: 'sessions-updated',
          sessions: terminalSessionManager.list(),
        });
        return;
      }

      if (msg.type === 'attach') {
        const cols = typeof msg.cols === 'number' ? msg.cols : 80;
        const rows = typeof msg.rows === 'number' ? msg.rows : 24;
        const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : null;

        if (!sessionId || !terminalSessionManager.hasSession(sessionId)) {
          // A STOPPED terminal is started explicitly (POST /terminals/:id/start),
          // never by a reconnect: a silent blank shell here would replace the
          // stopped tile the client shows. An unknown id (or none) is refused
          // too: terminals are created over REST only. Nothing is spawned.
          const stopped = !!sessionId && terminalSessionManager.isStopped(sessionId);
          safeSend(ws, stopped
            ? { type: 'error', code: 'terminal_stopped', sessionId, error: 'This terminal is stopped; start it to open a new shell' }
            : { type: 'error', code: 'not_found', sessionId, error: 'No such terminal; create one with POST /api/terminal/projects/:wsKey/terminals' });
          return;
        }

        terminalSessionManager.attachClient(sessionId, cols, rows);
        boundSessionId = sessionId;

        // The replay is the SERIALIZED SCREEN (terminal-emulator.js), not raw
        // bytes, prefixed with VIEW_RESET: the client clears its xterm, but
        // clear() keeps the cursor's line and every mode an earlier app set.
        // Live output is held until this replay is sent, so none is lost or doubled.
        terminalSessionManager.replayAndSubscribe(sessionId, ws, (snapshot) => {
          const info = terminalSessionManager.getSessionInfo(sessionId);
          const data = VIEW_RESET + snapshot.ansi;
          safeSend(ws, {
            type: 'connected',
            sessionId,
            restored: true,
            // The restored content alone: counting VIEW_RESET made it never 0,
            // so the client's "Resumed session" toast showed on every attach.
            scrollbackBytes: snapshot.ansi.length,
            name: info?.name ?? null,
          });
          safeSend(ws, { type: 'scrollback', data });
        }).catch((err) => {
          console.error(`[Terminal WS] Replay failed for ${sessionId}:`, err.message);
          safeSend(ws, { type: 'error', code: 'replay_failed', sessionId, error: `Could not replay the terminal: ${err.message}` });
        });
        // The list socket (terminal-feed) delivers `sessions-updated` --
        // a pane socket is PTY-only, no need to subscribe it or seed a list here.
        return;
      }

      if (!boundSessionId) return;

      if (msg.type === 'input' && typeof msg.data === 'string') {
        terminalSessionManager.writeToSession(boundSessionId, msg.data);
        return;
      }

      if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
        terminalSessionManager.resizeSession(boundSessionId, msg.cols, msg.rows);
        return;
      }
    });

    ws.on('close', () => {
      console.log('[Terminal WS] Client disconnected');
      subscribers.delete(ws);
      if (boundSessionId) {
        terminalSessionManager.detachClient(boundSessionId, ws);
        boundSessionId = null;
      }
    });

    ws.on('error', (err) => {
      console.error('[Terminal WS] WebSocket error:', err.message);
      subscribers.delete(ws);
      if (boundSessionId) {
        terminalSessionManager.detachClient(boundSessionId, ws);
        boundSessionId = null;
      }
    });
  });

  console.log('[Terminal] REST + WebSocket handlers registered for /api/terminal and /ws/terminal');
  return { router, wss, ready };
}

/** @deprecated Use `setupTerminal` which returns both `router` and `wss`. Kept for any out-of-tree callers. */
export function setupTerminalWebSocket(projectRoot) {
  return setupTerminal(projectRoot);
}
