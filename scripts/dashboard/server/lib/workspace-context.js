import path from 'path';

/**
 * @typedef {Object} WorkspaceContext
 * @property {string} workspaceId
 * @property {string} projectRoot - legacy alias for dataRoot (kept for existing consumers)
 * @property {string} dataRoot - root for user-produced data
 * @property {string} codeRoot - root for shipped code/assets (repo)
 * @property {string} tasksDir
 * @property {string} memoryDir
 * @property {string} agentsDir
 * @property {string} configDir
 * @property {string} voiceCuesDir
 * @property {string} wakeHeadsDir - trained wake-word heads, one `<id>.onnx` each
 * @property {string} chatSessionsDir
 * @property {string} liveAssistDir
 * @property {string} ralphDir
 * @property {string} downloadsDir
 * @property {string} uploadsDir - files dropped into a surface that has no workspace (main chat)
 * @property {string} councilsDir
 * @property {string} roomsDir - shared conversations of agent packs, one `<slug>/` each (`core/room-store.js`)
 * @property {string} roomsDeletedDir - deleted rooms, one `<slug>__<stamp>/` each, restorable (`core/room-store.js#trashRoom`)
 * @property {string} capturesDir - long-form recordings: audio segments, transcripts and notes
 * @property {string} terminalsDir - terminal PTY checkpoints, one `<sessionId>/checkpoint.json` each
 * @property {string} capabilitiesDir - chat capability cards (`cards.json`): pending confirmations and job refs
 * @property {string} automationsDir - hand-authored automations, one `<name>.ts` module each
 * @property {string} workflowsDir - compiled host workflows, one `<name>/workflow.json` each
 * @property {string} workspacesDir - reserved slot for a workspace created with no external
 *   directory (matches the `workspaces/` name recorded in the 2026-09-08 data-root migration).
 *   `WorkspaceManager.create()` requires an explicit `directory` today, so nothing writes here yet.
 * @property {string} whatsappStorePath - SQLite archive of WhatsApp contacts, chats and messages
 * @property {string} whatsappAuditPath - JSONL of every outbound WhatsApp decision, sent or refused
 * @property {string} telegramAsksPath - every Telegram approval-button ask (`lib/telegram-ask-store.js`)
 * @property {string} homeCachePath - Home "Today"'s persisted morning read + weather (`lib/home-service.js`)
 * @property {string} chatActivityPath - chat unread/error marks kept across a restart (`lib/chat-activity-store.js`)
 * @property {string} bibleCacheDir - Bible chapters fetched once for a new chat's verse (`lib/bible-verses.js`)
 * @property {string} tasksExamplesDir - ships with code, anchored on codeRoot
 * @property {string[]} skillsDirs - project skills are code, anchored on codeRoot
 */

/**
 * Create a WorkspaceContext (DataContext) holding all resolved paths.
 * Splits two roots:
 *   - dataRoot (the first arg): user-produced data (TASKS, MEMORY, CONFIG, ...)
 *   - codeRoot (options.codeRoot): shipped code/assets (skills, templates).
 * When codeRoot is omitted it defaults to dataRoot (single-root legacy mode),
 * preserving today's behavior exactly.
 *
 * @param {string} dataRoot - Absolute path to the data root
 * @param {object} [options]
 * @param {string} [options.workspaceId='default'] - Workspace identifier
 * @param {string} [options.codeRoot] - Absolute path to the code root (defaults to dataRoot)
 * @returns {Readonly<WorkspaceContext>}
 */
export function createWorkspaceContext(dataRoot, options = {}) {
  const resolvedData = path.resolve(dataRoot);
  const resolvedCode = options.codeRoot ? path.resolve(options.codeRoot) : resolvedData;
  const ctx = {
    workspaceId: options.workspaceId || 'default',
    projectRoot: resolvedData,
    dataRoot: resolvedData,
    codeRoot: resolvedCode,
    tasksDir: path.join(resolvedData, 'TASKS'),
    memoryDir: path.join(resolvedData, 'MEMORY'),
    agentsDir: path.join(resolvedData, 'AGENTS'),
    configDir: path.join(resolvedData, 'CONFIG'),
    // Pre-rendered voice cue audio. DATA, not code: the lines are written by the
    // user and the WAV files are produced from them, so they cannot live in the
    // client's public/ (CODE_ROOT, and dist/ is rebuilt and gitignored).
    voiceCuesDir: path.join(resolvedData, 'CONFIG', 'voice-cues'),
    wakeHeadsDir: path.join(resolvedData, 'CONFIG', 'wake-heads'),
    chatSessionsDir: path.join(resolvedData, 'CHAT-SESSIONS'),
    liveAssistDir: path.join(resolvedData, 'LIVE-ASSIST-SESSIONS'),
    ralphDir: path.join(resolvedData, 'RALPH'),
    downloadsDir: path.join(resolvedData, 'DOWNLOADS'),
    uploadsDir: path.join(resolvedData, 'UPLOADS'),
    councilsDir: path.join(resolvedData, 'COUNCILS'),
    roomsDir: path.join(resolvedData, 'ROOMS'),
    // Where "Delete room" moves a room. Beside ROOMS/, not inside it: no room list or watcher sees it.
    roomsDeletedDir: path.join(resolvedData, 'ROOMS_DELETED'),
    capturesDir: path.join(resolvedData, 'CAPTURES'),
    // Terminal PTY checkpoints (Phase 4, 2026-09-27): scrollback + metadata
    // written every 5s and on graceful shutdown so a dashboard restart can
    // offer "restored" read-only sessions -- the shell itself is a child
    // process of the server and cannot survive, only its saved history can.
    terminalsDir: path.join(resolvedData, 'TERMINALS'),
    // Chat capability cards (`cards.json`, lib/capabilities/card-store.js): the pending
    // confirmations the owner is asked to tap and the job each card points at. Ids and
    // approved params only, never run output (plan 2026-09-28-chat-capabilities.md 6.3).
    capabilitiesDir: path.join(resolvedData, 'CAPABILITIES'),
    // Hand-authored automations, one `<name>.ts` module each. DATA: the owner
    // writes them, exactly as they write a task. The supervisor resolves the
    // same directory in `scripts/supervisor/automation-module.js`
    // (`resolveAutomationsDir`) because it never builds a DataContext;
    // `test/automation-module-loader.test.js` fails if the two disagree.
    automationsDir: path.join(resolvedData, 'AUTOMATIONS'),
    // Compiled host workflows: `<name>/workflow.json` + `workflow-state.json`. Matches the
    // existing inline literal `path.join(projectRoot, 'WORKFLOWS')` repeated in
    // ralph-loop-service.js, workflow-service.js and routes/orchestration/ralph-loops.js --
    // no dedicated resolver existed before this, so this is the first single definition site.
    workflowsDir: path.join(resolvedData, 'WORKFLOWS'),
    // See the typedef above: reserved, unread by any code today.
    workspacesDir: path.join(resolvedData, 'workspaces'),
    // The WhatsApp archive: contacts, chats and message history accumulated
    // from Baileys events (which keeps no state of its own). Under MEMORY
    // because it is what the assistant knows about the owner's conversations,
    // and safe there because the memory scanner only ingests .md and .csv.
    whatsappStorePath: path.join(resolvedData, 'MEMORY', 'whatsapp.db'),
    // Every outbound decision, sent or refused. Separate from the archive
    // because it answers a different question -- "what did the agent try to
    // do on my behalf" -- and must survive the archive being deleted.
    whatsappAuditPath: path.join(resolvedData, 'MEMORY', 'whatsapp-sent.jsonl'),
    // Telegram approval-button asks (lib/telegram-ask-store.js): the question, its
    // choices, the message id and the owner's tap. Beside cards.json in the existing
    // CAPABILITIES dir, so no new data dir and no seeder change
    // (plan 2026-10-02-telegram-approval-buttons.md).
    telegramAsksPath: path.join(resolvedData, 'CAPABILITIES', 'telegram-asks.json'),
    // Home "Today" (docs/plans/2026-10-28-home-today.md): the once-a-day Google
    // read and the last weather card, so a restart neither loses nor repeats them.
    // Beside the calendar cache, CONFIG/.calendar-cache.
    homeCachePath: path.join(resolvedData, 'CONFIG', '.home-cache.json'),
    // The chat navigator's unread and error marks (lib/chat-activity-store.js, plan
    // 2026-11-06-chat-nav-findability.md AC14), so a restart does not clear them.
    // Runtime state beside .home-cache.json; deleting it only forgets the marks.
    chatActivityPath: path.join(resolvedData, 'CONFIG', '.chat-activity.json'),
    // A new chat's random verse (docs/plans/2026-10-29-chat-empty-state-verses.md):
    // each chapter fetched once from bible.helloao.org, then read from here. A
    // cache -- deleting it costs one refetch per chapter. Beside .home-cache.json.
    bibleCacheDir: path.join(resolvedData, 'CONFIG', '.bible-cache'),
    tasksExamplesDir: path.join(resolvedCode, 'TASKS-EXAMPLES'),
    skillsDirs: [
      path.join(resolvedCode, '.pi', 'skills'),
      path.join(resolvedCode, '.claude', 'skills'),
    ],
  };
  return Object.freeze(ctx);
}
