import { resolveServerRoots } from './lib/server-roots.js';
import { refreshAppMap } from './lib/app-map-refresh.js';
import { monitorEventLoopDelay } from 'node:perf_hooks';

import express from 'express';
import { makeCompression } from './lib/compression.js';
import { makePrecompressedAssets, makePrecompressedVoiceFiles, staticOptions } from './lib/static-assets.js';
import { resolveBootExposure } from './lib/bind-hosts.js';
import { createDashboardAuth } from './lib/dashboard-auth.js';
import { createRequestGuard } from './lib/request-guard.js';
import { generateLocalToken, writeLocalToken } from '../../core/local-token.js';
import http from 'http';
import https from 'https';
import path from 'path';
import { fileURLToPath, URL } from 'url';
import fs from 'fs';
import fsp from 'fs/promises';
import tasksRouter from './routes/task/tasks.js';
import logsRouter from './routes/content/logs.js';
import eventsRouter from './routes/content/events.js';
import memoryRouter from './routes/content/memory.js';
import favoritesRouter from './routes/content/favorites.js';
import voiceRouter from './routes/content/voice.js';
import { createCueRenderer } from './lib/voice-cue-render.js';
import { createVoiceConfigCache } from './lib/voice-config-cache.js';
import agentsRouter from './routes/agent/agents.js';
import skillsRouter from './routes/agent/skills.js';
import filesRouter from './routes/content/files.js';
import { setupChatWebSocket, createChatRestRouter } from './routes/realtime/chat.js';
import { createChatActivityPersister, heldMarks, loadChatActivityMarks } from './lib/chat-activity-store.js';
import { createChatAutoTitler } from './lib/chat-auto-title.js';
import { createLlmRunner } from '../../supervisor/automation-llm.js';
import { setupTerminal } from './routes/realtime/terminal.js';
import { terminalSessionManager } from './lib/terminal-session-manager.js';
import { MainChatPool } from './lib/main-chat-pool.js';
import { setupTelegram } from './channels/telegram.js';
import { setupWhatsApp } from './channels/whatsapp.js';
import { parseTaskField, updateFieldInContent } from '../../core/parse-task.js';
import { atomicWrite, atomicWriteAsync, readAdvancedSettings } from '../../core/file-ops.js';
import { isProcessAlive } from '../../core/locks.js';
import { findSkill } from '../../core/skill-agent-catalog.js';
import { killProcess, getAllProcessNames } from './lib/process-registry.js';
import { cleanupAllBrowserSessions } from '../../core/browser-cleanup.js';
import { computeNextRun } from '../../core/schedule-parser.js';
import { readVoiceConfig, resolveSttBackend } from '../../core/voice-config.js';
import { isRRuleSchedule, rruleToHumanLabel } from '../../core/rrule-adapter.js';
import { createScheduler } from './lib/scheduler.js';
import { createTriggerDaemon } from './lib/trigger-daemon.js';
import { syncAgentWakeTasks } from '../../core/agent-wake-sync.js';
import { recoveredStuckContent } from '../../core/task-eligibility.js';
import { runOutboxDir } from '../../core/run-outbox.js';
import { WAKE_PROJECT } from '../../core/agent-wake.js';
import { createSubscriptionStore, createWorkerDelivery } from './lib/trigger-subscriptions.js';
import { readThread } from './lib/thread-store.js';
import { scanTasks } from '../../core/task-scanner.js';
import { EventEmitter } from 'events';
import { setupSnapshotSSE } from './lib/snapshot-sse.js';
import { StreamHub, descriptorOptions } from './lib/stream-hub.js';
import { clientBuildDescriptor } from './lib/client-build.js';
import schedulerRouter from './routes/system/scheduler.js';
import triggersRouter, { triggersHookRouter } from './routes/realtime/triggers.js';
import channelsRouter from './routes/realtime/channels.js';
import settingsRouter from './routes/system/settings.js';
import phoenixDiagRouter from './routes/system/phoenix-diag.js';
import voiceTraceRouter from './routes/system/voice-trace.js';
import { configureVoiceTrace } from './lib/voice-trace.js';
import projectsRouter from './routes/system/projects.js';
import commandsRouter from './routes/system/commands.js';
import { CommandRunner } from './lib/command-runner.js';
import { autoStartCommands } from './lib/auto-start-commands.js';
import heartbeatRouter from './routes/system/heartbeat.js';
import locationRouter from './routes/system/location.js';
import homeRouter from './routes/system/home.js';
import { HomeService } from './lib/home-service.js';
import { runGoogleBatch } from './lib/google-cli.js';
import { fetchWeather } from './lib/home-weather.js';
import { readTodos, writeTodo } from './lib/home-todos.js';
import { findPythonBinary } from './lib/python-binary.js';
import revealRouter from './routes/system/reveal.js';
import templatesRouter from './routes/content/templates.js';
import registryRouter from './routes/agent/registry.js';
import ralphLoopsRouter from './routes/orchestration/ralph-loops.js';
import liveAssistRouter from './routes/realtime/live-assist.js';
import notificationsRouter from './routes/system/notifications.js';
import chainsRouter from './routes/task/chains.js';
import workflowsRouter from './routes/orchestration/workflows.js';
import councilsRouter from './routes/orchestration/councils.js';
import roomsRouter from './routes/orchestration/rooms.js';
import { createRoomService, createBackendTurnRunner } from './lib/room-service.js';
import automationsRouter from './routes/orchestration/automations.js';
import icmRouter from './routes/orchestration/icm.js';
import { createIcmCli } from './lib/icm-cli.js';
import modelsRouter from './routes/system/models.js';
import agentHarnessesRouter from './routes/system/agent-harnesses.js';
import aiExpandRouter from './routes/system/ai-expand.js';
import promptsRouter from './routes/content/prompts.js';
import versesRouter from './routes/content/verses.js';
import { createVerseSource } from './lib/bible-verses.js';
import downloadsRouter, { sweepDownloads } from './routes/content/downloads.js';
import capturesRouter from './routes/content/captures.js';
import { sweepLiveness, sweepRetention, adoptOnBoot, isLive as captureIsLive } from './lib/capture-sweeper.js';
import {
  CaptureWorkerPool, createCapturePoolManager, runTranscriptionTick,
} from './lib/capture-worker-pool.js';
import { listCapturesAsync } from './lib/capture-store.js';
import { createOrganizerAgent } from './lib/capture-agent.js';
import { createCaptureScheduler } from './lib/capture-scheduler.js';
import { summarizeCapturesAsync } from './lib/capture-summary.js';
import { createCaptureLock } from './lib/capture-lock.js';
import {
  transcribeCapture, nextCaptureForTranscription, captureNeedsTranscription,
} from './lib/capture-transcriber.js';
import { probeDurationMs, decodeWindow } from './lib/capture-media.js';
import youtubeRouter from './routes/content/youtube.js';
import hooksRouter from './routes/system/hooks.js';
import { spawnSupervisorForTask } from './lib/task-trigger.js';
import calendarsRouter from './routes/system/calendars.js';
import workspacesRouter from './routes/system/workspaces.js';
import chatProjectsRouter from './routes/workspace/chat-projects.js';
import chatSearchRouter from './routes/workspace/chat-search.js';
import fleetRouter from './routes/workspace/fleet.js';
import { ServiceError } from '../../core/service-error.js';
import workspaceScheduleRouter, { loadAllWorkspaceSchedules } from './routes/workspace/schedule.js';
import workspaceThreadsRouter, { allThreadsRouter } from './routes/workspace/threads.js';
import workspaceLessonRouter from './routes/workspace/lessons.js';
import workspaceDrawingsRouter from './routes/workspace/drawings.js';
import { makeBlockGenerator } from './lib/lesson-generator.js';
import { makeRunAgentTurn } from './lib/run-agent-turn.js';
import { resolveWorkspaceAgent } from './lib/resolve-workspace-agent.js';
import { setupWorkspaceThreadsWebSocket } from './routes/realtime/workspace-threads.js';
import { setupWorkspaceAgentWebSocket } from './routes/realtime/workspace-agent.js';
import { ThreadManager } from './lib/thread-manager.js';
import { WorkspaceAgentManager } from './lib/workspace-agent-manager.js';
import { createGeneralChatKind, createWorkspaceChatKind, createAgentChatKind, GENERAL_PROJECT_ID } from './lib/chat-kinds.js';
import { WorkspaceBusyRegistry } from './lib/workspace-busy.js';
import { computeWorkspaceActivity } from './lib/workspace-activity.js';
import { computeChatActivity } from './lib/chat-activity.js';
import { createFleetUpdates, FLEET_UPDATE_TAG } from './lib/fleet-updates.js';
import { activeGeneralManagerChatId, spendNeedsConfirmCard } from './lib/general-manager.js';
import { createGmOutbox } from './lib/owner-outbox.js';
import { onWorkerFinished, emitWorkerFinished } from './lib/worker-events.js';
import { createProgressWatchdog, listRunningWorkers, readEvents } from './lib/progress-watchdog.js';
import { computeTerminalActivity } from './lib/terminal-shell-integration.js';
import { createCapabilityRegistry } from './lib/capabilities/index.js';
import { CAPABILITY_MODULES } from './lib/capabilities/modules.js';
import { createLoopbackApi } from './lib/capabilities/api.js';
import { createCardStore } from './lib/capabilities/card-store.js';
import capabilitiesRouter from './routes/system/capabilities.js';
import { routingFilePath } from '../../core/workspace-owners.js';
import { WorkspaceManager } from './lib/workspace-manager.js';
import { CalendarService } from './lib/calendar-service.js';
import { initModelCatalog } from '../../core/model-catalog.js';
import { getSharedSDKInfra } from '../../core/pi-sdk-adapter.js';
import { setupLiveAssistWebSocket } from './ws/live-assist-handler.js';
import { TurnService } from './lib/turn-service.js';
import { setupTaskStreamWebSocket } from './ws/task-stream-handler.js';
import { STTService, isSTTAvailable, DEFAULT_STT_MODEL } from './lib/stt-service.js';
import { createDeskDictation } from './lib/desk-dictation-service.js';
import { createDeskChat } from './lib/desk-chat.js';
import { readShortcuts } from '../../core/desk-shortcuts.js';
import { TTSService } from './lib/tts-service.js';
import { createSpeechService } from './lib/tts/speech-service.js';
import { createKokoroEngine } from './lib/tts/engines/kokoro.js';
import { createPocketEngine } from './lib/tts/engines/pocket/engine.js';
import { pocketExePath, checkPocketBinary } from './lib/tts/engines/pocket/binary.js';
import { pocketServerSpec } from './lib/tts/engines/pocket/server-spec.js';
import { hfHubCacheDir } from './lib/tts/engines/pocket/hf-cache.js';
import { homedir } from 'node:os';
import { LocalServerProcess } from './lib/tts/local-server-process.js';
import { realServerSeams } from './lib/tts/local-server-seams.js';
import { ttsThreadBudget } from './lib/tts/policies/thread-budget.js';
import { resolveServerEngine, isServerTts, POCKET_MODEL_IDS } from '../../core/tts-engines.js';
import ttsRouter from './routes/realtime/tts.js';
import { WebSocketServer, WebSocket } from 'ws';
import chokidar from 'chokidar';
import { NotificationService } from './lib/notification-service.js';
import { createAskStore } from './lib/telegram-ask-store.js';
import { createTelegramAskService } from './lib/telegram-ask-service.js';
import telegramAsksRouter from './routes/realtime/telegram-asks.js';
import { TelegramAdapter, WhatsAppAdapter } from './lib/channel-adapters/index.js';
import { attachWatcherDiagnostic } from './lib/watcher-diagnostic.js';
import { shutdownSharedMemoryIndex, getSharedMemoryIndexManager, configureMemoryIndexRole } from './lib/memory-index-singleton.js';
import { logFatal, logHealth } from './lib/crash-log.js';
import { startStallWatchdog } from './lib/stall-watchdog.js';
import { TASKS_WATCH_IGNORED } from './lib/task-watch.js';
import { createLedgerProjection } from '../../core/ledger-projection.js';
import { ledgerPath } from '../../core/cost-tracking.js';
import { createTaskCatalog } from './lib/task-catalog.js';
import { watchPromptCatalog } from '../../core/prompt-catalog.js';
import { attachWsKeepalive } from './lib/ws-keepalive.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// CODE_ROOT (repo, shipped code/assets) vs DATA_ROOT (user data). resolveServerRoots
// loads DATA_ROOT/.env, seeds the data workspace, and builds the DataContext.
// PROJECT_ROOT stays aliased to DATA_ROOT so every DATA-classified consumer is
// unchanged; only CODE consumers (SDK infra, templates, skill dirs) use CODE_ROOT.
const { codeRoot: CODE_ROOT, dataRoot: PROJECT_ROOT, ctx } = resolveServerRoots();
// BEFORE ANY SIDE EFFECT (memory index child, terminal host, STT prewarm, watchers): a
// non-loopback bind with no DASHBOARD_PASS exits non-zero here. This boot's local token is
// made now but written to the data root only after every listener is up (see listen below):
// a second start that dies on EADDRINUSE must not replace the running instance's token.
const bootExposure = await resolveBootExposure({ dataRoot: PROJECT_ROOT, env: process.env });
const LOCAL_TOKEN = generateLocalToken();
const TASKS_DIR = ctx.tasksDir;
const MEMORY_DIR = ctx.memoryDir;
const AGENTS_DIR = ctx.agentsDir;
const CONFIG_DIR = ctx.configDir;
// BIND THE MEMORY INDEX TO DATA_ROOT BEFORE ANYTHING CAN ASK FOR IT.
// Personal memory is DATA_ROOT-scoped, but the shared index used to bind to
// whichever caller arrived first -- and `bootstrapAgentSession` asks with the
// WORKSPACE directory, so opening a workspace rebound the whole of memory to
// that folder and served an empty index to chat, tasks, live-assist and every
// subagent. Claiming the binding here, before any router or workspace manager
// exists, removes the race rather than warning about it.
// THE ONE BOOT SITE that makes a process the memory index's single writer: the
// dashboard's memory host child takes the writer lease. Every other process that
// imports the singleton (pi-mcp-server, supervisor, automation steps) stays a reader.
configureMemoryIndexRole('writer-host');
getSharedMemoryIndexManager(PROJECT_ROOT);
// Point the voice trace at CONFIG/voice-trace.log before anything can serve a
// turn. Unconfigured, traceVoice() is a no-op that warns once -- so a missing
// wire-up shows up as a loud line rather than as an empty file that reads like
// "nothing happened", which is the failure mode this instrument exists to end.
configureVoiceTrace(CONFIG_DIR);
const SKILLS_DIRS = ctx.skillsDirs;
const CLIENT_DIST = path.join(__dirname, '..', 'client', 'dist');
const DOWNLOADS_DIR = ctx.downloadsDir;
const CAPTURES_DIR = ctx.capturesDir;

const app = express();
const PORT = Number(process.env.PORT || 3001);
// Bind hosts are resolved at listen time -- they depend on whether the SSL cert
// pair loaded, which is not known until further down. See lib/bind-hosts.js.

// Middleware
// Compress before anything that produces a body. Nothing was compressed at all
// until 2026-07-28: the entry chunk shipped as 2.2 MB raw and first load was
// 9020 KB. SSE is excluded inside makeCompression -- buffering an event stream
// would silently stop live updates.
app.use(makeCompression());
// Cross-site and DNS-rebinding guard (Origin vs Host, Host allowlist); no CORS is served.
const requestGuard = createRequestGuard({ env: process.env });
app.use(requestGuard.middleware);
app.use(express.json({ limit: '5mb' }));

// Required for SharedArrayBuffer (ONNX WASM threading in STT worker)
app.use((req, res, next) => {
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
});

// Hooks endpoints (own bearer-token auth, mounted before dashboard Basic Auth)
app.use('/hooks', hooksRouter(PROJECT_ROOT, TASKS_DIR, CONFIG_DIR, MEMORY_DIR));

// Trigger daemon (event-driven sibling of the scheduler). Its PUBLIC webhook
// endpoint must mount BEFORE Basic Auth so external services can reach it -- the
// per-task token is its only credential (mirrors /hooks above). The protected
// status/reload routes mount after auth, below.
// PASS-THROUGH (plan 2026-11-02-gm-super-agent-router.md, P4): a trigger task the GM
// subscribed to a LIVE worker hands its event to that worker instead of spawning a run.
// The delivery reads chat kinds and the thread manager, built further down; the daemon
// only calls it after start() (below, once the server listens).
const triggerSubscriptions = await createSubscriptionStore({ dir: ctx.capabilitiesDir });
const triggerDelivery = {
  isLive: (handle) => workerDelivery.isLive(handle),
  deliver: (handle, text) => workerDelivery.deliver(handle, text),
};
const triggerDaemon = createTriggerDaemon(PROJECT_ROOT, TASKS_DIR, CONFIG_DIR, {
  subscriptions: triggerSubscriptions, delivery: triggerDelivery,
});
app.use('/api/triggers/hook', triggersHookRouter(triggerDaemon));

// Basic auth for remote access (shared by REST middleware and WebSocket upgrade)
const DASHBOARD_USER = process.env.DASHBOARD_USER || 'admin';
const DASHBOARD_PASS = process.env.DASHBOARD_PASS;

if (!DASHBOARD_PASS && process.env.NODE_ENV === 'production') {
  console.error('FATAL: DASHBOARD_PASS must be set in production. Exiting.');
  process.exit(1);
}

// With DASHBOARD_PASS set, every request below (REST, /api/stream, static) and every
// WebSocket upgrade needs Basic credentials; no loopback exemption. Unset = no auth,
// which assertNetworkExposureAllowed() only lets through on loopback or by opt-in.
const dashboardAuth = createDashboardAuth({ user: DASHBOARD_USER, pass: DASHBOARD_PASS, localToken: LOCAL_TOKEN });
app.use(dashboardAuth.middleware);

// Request logging (after auth, before routes)
import { requestLogger } from './lib/request-logger.js';
// A request over SLOW_REQUEST_MS also goes to the health log with its START
// time, so it can be laid against the [Stall] line that delayed it.
app.use(requestLogger({ onSlow: ({ line }) => logHealth(line, PROJECT_ROOT) }));

// Scheduler
const scheduler = createScheduler(PROJECT_ROOT, TASKS_DIR, CONFIG_DIR);
// (triggerDaemon is created earlier, before Basic Auth, so its public webhook
// endpoint can mount unauthenticated.)

// Agent wake-ups follow the packs: regenerate TASKS/AGENTS/agent-*.md from every valid agent.md,
// then reload what changed the way a task edit does (scheduler.reloadTask / reloadAll when the
// AGENTS project was just registered, and the trigger daemon's reloadAll). Called after an agent
// is created, edited, deleted or restored, and once at boot.
const syncAgentWake = () => syncAgentWakeTasks({ dataRoot: PROJECT_ROOT, agentsDir: AGENTS_DIR, tasksDir: TASKS_DIR, configDir: CONFIG_DIR, memoryDir: MEMORY_DIR });
const reportSkippedWake = (res) => {
  for (const s of res.skipped) console.error(`[AgentWake] ${s.slug} skipped (its wake tasks are left as they are; it cannot run until fixed): ${s.errors.join('; ')}`);
  for (const k of res.kept) console.error(`[AgentWake] ${k.name} kept: ${k.reason}`);
};
async function syncAgentWakeAndReload() {
  const res = await syncAgentWake();
  reportSkippedWake(res);
  if (res.projectAdded) scheduler.reloadAll();
  else for (const f of [...res.written, ...res.removed]) scheduler.reloadTask(`${WAKE_PROJECT}/${f}`);
  if (res.written.length || res.removed.length) await triggerDaemon.reloadAllAsync();
  return res;
}

// After a pause or play flipped wake task Statuses: re-read each in the scheduler (Paused registers
// inert, a restored status re-arms it) and re-prime the trigger daemon. Nothing is spawned here.
async function reloadWakeTasks(names) {
  for (const n of names) scheduler.reloadTask(n);
  await triggerDaemon.reloadAllAsync();
}

// Model catalog (must be ready before any /api/models request).
// SDK infra loads .pi/ skills+extensions+settings -> CODE_ROOT (see project-root audit).
await initModelCatalog(CODE_ROOT);

// Pre-warm the Pi SDK infra (skills/extensions/registry) so the first in-process
// agent session does not block the event loop loading them on demand (~1s stall
// that otherwise lags page navigation). Non-blocking -- boot does not wait on it.
getSharedSDKInfra(CODE_ROOT, { logPrefix: '[SDK warmup]' })
  .then(() => console.log('[SDK] infra pre-warmed (skills/extensions cached)'))
  .catch((e) => console.warn('[SDK] pre-warm failed:', e.message));

// Multiplexed snapshot-SSE hub. A browser allows six HTTP/1.1 connections per
// origin; the client used to hold six EventSources open at once, exhausting the
// pool so every later request (lazy route chunks included) queued. Every
// snapshot stream now ALSO rides one connection at GET /api/stream?topics=...
// The per-topic `/stream` routes stay as a public API surface (curl, skills).
const streamHub = new StreamHub();
app.get('/api/stream', (req, res) => streamHub.handle(req, res));
// Which client bundle is served now, so a tab running an older one can say so.
streamHub.register(clientBuildDescriptor(CLIENT_DIST));

// API routes
// ONE cached task list for the polled readers (/api/status, /api/projects,
// /api/schedule), invalidated by the TASKS/ watcher below; its `events` drive
// the `tasks` and `schedule` topics (docs/plans/2026-10-07-read-model.md).
const taskCatalog = createTaskCatalog({ tasksDir: TASKS_DIR, configDir: CONFIG_DIR });
// The chat catalog's prompt list stays in memory, refreshed async on each task change.
watchPromptCatalog(TASKS_DIR, taskCatalog.events);
app.use('/api/tasks', tasksRouter(TASKS_DIR, CONFIG_DIR, scheduler, { hub: streamHub, taskChanges: taskCatalog.events }));
app.use('/api/logs', logsRouter(PROJECT_ROOT, TASKS_DIR));
// ONE read model over MEMORY/events.jsonl for every ledger query this process
// serves (docs/plans/2026-10-07-read-model.md). Warmed now so the first request
// does not pay the initial read; it is async and sliced either way.
const ledger = createLedgerProjection(ledgerPath(MEMORY_DIR));
ledger.catchUp().catch((err) => {
  const line = `[Ledger] initial read of ${ledgerPath(MEMORY_DIR)} failed: ${err && err.message ? err.message : err}`;
  console.error(line);
  logHealth(line, PROJECT_ROOT);
});
app.use('/api/events', eventsRouter(MEMORY_DIR, CONFIG_DIR, TASKS_DIR, ledger));
app.use('/api/memory', memoryRouter(MEMORY_DIR));
app.use('/api/favorites', favoritesRouter(CONFIG_DIR));
// The `captures` topic rides the ONE multiplexed SSE connection (see the
// StreamHub note above): the REC indicator has to render on every surface,
// including a phone that is not the device recording, and a per-page
// EventSource for that would spend one of the six connections the whole origin
// shares. It is poked in process rather than file-watched -- a chunk upload
// rewrites capture.json every 10 seconds per lane, and watching CAPTURES/
// recursively would also watch every audio file being appended to.
const captureEvents = new EventEmitter();
// Named, so a burst of lane uploads coalesces into one snapshot rather than one
// per lane. The payload is the SUMMARY (capture-summary.js), never the full
// records: those carry a segment entry per rolled segment.
const capturesStreamDescriptor = streamHub.register({
  name: 'captures',
  compute: () => summarizeCapturesAsync(CAPTURES_DIR),
  watch: captureEvents,
  debounceMs: 500,
});
app.get('/api/captures/stream', (req, res) => {
  setupSnapshotSSE(req, res, descriptorOptions(capturesStreamDescriptor, undefined));
});

// The organizer runs with ZERO tools and one session per call -- see
// capture-agent.js. PROJECT_ROOT (data) is right here: it reads the user's
// memory context, not shipped code.
const captureOrganizerAgent = createOrganizerAgent(PROJECT_ROOT, { memoryDir: MEMORY_DIR });
// ONE lock per kind, across every caller of that kind: organizing has the
// route and the scheduled pass; transcribing has the route and the tick.
const captureOrganizeLock = createCaptureLock();
const captureTranscribeLock = createCaptureLock();
/**
 * Set once the transcription machinery is built, inside the listen() callback.
 *
 * The captures router is mounted long before that, so it cannot be handed the
 * function itself -- it is handed a thunk that reads this. Before boot finishes
 * there is genuinely nothing to run, and the route says so with a 500 rather
 * than pretending it worked.
 */
let _captureTranscribeNow = null;
app.use('/api/captures', capturesRouter({
  capturesDir: CAPTURES_DIR,
  configDir: CONFIG_DIR,
  organizerAgent: captureOrganizerAgent,
  organizeLock: captureOrganizeLock,
  transcribeLock: captureTranscribeLock,
  transcribeNow: (id) => {
    if (!_captureTranscribeNow) throw new Error('transcription is still starting up');
    return _captureTranscribeNow(id);
  },
  onChange: () => captureEvents.emit('change'),
}));
// The `voice` topic rides the ONE multiplexed SSE connection: `wake.listener`
// names the single device that listens for the wake word, so the device that
// LOST the lease has to learn it from the server rather than from its own click.
// It also tells the SERVER, not just the browsers: turning the shared speech
// switch off has to FREE the kokoro worker (~700 MB resident), which used to
// live until the process exited. `ttsService` is constructed further down; this
// closure only runs on a PUT, long after that line has evaluated.
// Constructed here, ahead of its own /api/workspaces mount further down, because
// the agents router below also needs it -- an expert's `directory:` resolves to a
// registered workspace through this ONE reader of CONFIG/workspaces.json.
const wsConfigPath = path.join(CONFIG_DIR, 'workspaces.json');
// Migrate: rename folder-workspaces.json -> workspaces.json if needed
const oldWsConfigPath = path.join(CONFIG_DIR, 'folder-workspaces.json');
if (fs.existsSync(oldWsConfigPath) && !fs.existsSync(wsConfigPath)) {
  fs.renameSync(oldWsConfigPath, wsConfigPath);
}
const wsManager = new WorkspaceManager(wsConfigPath, { agentsDir: AGENTS_DIR, routingFile: routingFilePath(MEMORY_DIR) });
// Mounted AFTER wsManager (it was above, before cues existed) because a voice
// ROSTER entry names a workspace id, and an id that names nothing would become a
// call phrase that cancels every turn it hears. This route is the only place
// with both the patch and the registry, so it is the only place that can refuse.
//
// ALL cue work goes through this ONE renderer: boot, every save, and the
// per-agent renders the client asks for. Measured 2026-10-08: each save used to
// start its own full reconcile (258 files with 48 agents) that nothing
// superseded, all on the kokoro worker live replies share. The renderer
// debounces saves, aborts a superseded render, and logs results itself.
// `ttsService` is bound late (it is constructed further down); these closures
// only run after boot has finished evaluating.
const cueRenderer = createCueRenderer({
  cuesDir: ctx.voiceCuesDir,
  ttsService: {
    start: (...args) => ttsService.start(...args),
    synthesize: (...args) => ttsService.synthesize(...args),
  },
  readConfig: () => readVoiceConfig(CONFIG_DIR),
});
// Speech calls read the voice config on every request; this keeps that off disk.
// Created HERE, before the voice router that invalidates it is mounted.
const voiceConfigCache = createVoiceConfigCache(CONFIG_DIR);
app.use('/api/voice', voiceRouter(CONFIG_DIR, {
  hub: streamHub,
  voiceConfigCache,
  cuesDir: ctx.voiceCuesDir,
  wakeHeadsDir: ctx.wakeHeadsDir,
  cueRenderer,
  wsManager,
  // Bound late like `ttsService` above: the service is built beside
  // `sttService` further down, and these closures only run after boot.
  deskDictation: {
    status: () => deskDictation.status(),
    reconcileShortcuts: (doc) => deskDictation.reconcileShortcuts(doc),
    claim: (id, tab) => deskDictation.claim(id, tab),
    settle: (id, outcome, detail) => deskDictation.settle(id, outcome, detail),
  },
  onChange: (cfg) => {
    if (!cfg.output.enabled) ttsService.release('voice output disabled');
    // Arms, re-configures or stops the hold-to-dictate helper, so the toggle
    // and the hotkey apply on save rather than on the next restart.
    void deskDictation.reconcile(cfg);
    // Re-render the spoken cues whenever the lines, the voice or the roster
    // change. NEVER on a play path: a synthesis round trip would deliver a cue
    // about the time the user has started their next sentence. A missing cue
    // degrades to the beep, which is not worth failing a settings save over.
    cueRenderer.request(cfg);
  },
}));
// memoryDir + projectRoot feed the expert surface: insights come from
// MEMORY/evolution/insights.md and the resolved profile checks
// MEMORY/knowledge/<domain> against CONFIG/advanced-settings.json.
app.use('/api/agents', agentsRouter(AGENTS_DIR, {
  configDir: CONFIG_DIR,
  memoryDir: MEMORY_DIR,
  projectRoot: PROJECT_ROOT,
  skillsDirs: SKILLS_DIRS,
  onAgentsChanged: syncAgentWakeAndReload,
  tasksDir: TASKS_DIR,
  onWakeChanged: reloadWakeTasks,
  // "Run now": the supervisor for the agent's one-off wake task (core/agent-run-now.js).
  startWakeRun: (taskName, handlers) => spawnSupervisorForTask(taskName, PROJECT_ROOT, handlers),
}));
app.use('/api/skills', skillsRouter(SKILLS_DIRS, { configDir: CONFIG_DIR }));
app.use('/api/files', filesRouter(PROJECT_ROOT));
app.use('/api/scheduler', schedulerRouter(scheduler, PROJECT_ROOT, TASKS_DIR, { hub: streamHub }));
app.use('/api/triggers', triggersRouter(triggerDaemon));
// `whatsapp` is created further down (it needs channelRouter), so the pairing
// routes reach it through a lazy accessor rather than the mount order.
// Telegram approval-button asks: the service needs the bot, built further down, so
// the routes and the bot's tap handler reach it lazily (plan 2026-10-02-telegram-approval-buttons.md).
let telegramAsks = null;
app.use('/api/channels/telegram/asks', telegramAsksRouter({ getTelegramAsks: () => telegramAsks }));
app.use('/api/channels', channelsRouter(PROJECT_ROOT, CONFIG_DIR, { getWhatsApp: () => whatsapp }));
app.use('/api/settings', settingsRouter(CONFIG_DIR, {
  // homeService is constructed further down; this runs only on a request, long after boot.
  onHomeSaved: () => homeService.settingsChanged().catch((err) => console.error('[home] settings apply failed:', err.message)),
}));
app.use('/api/location', locationRouter({ projectRoot: PROJECT_ROOT, memoryDir: MEMORY_DIR }));
// App capabilities callable from the chat (docs/plans/2026-09-28-chat-capabilities.md):
// ONE registry over the existing REST routes (loopback), its cards, and ONE job topic
// on the shared stream hub. The agent tools are generated from the same module list
// (lib/capabilities/tools.js, opted in by chat surfaces only).
const capabilityRegistry = createCapabilityRegistry({
  modules: CAPABILITY_MODULES,
  api: createLoopbackApi({ baseUrl: `http://127.0.0.1:${PORT}`, dataRoot: PROJECT_ROOT }),
  cardStore: createCardStore({ dir: ctx.capabilitiesDir }),
  projectRoot: PROJECT_ROOT,
  dataRoot: PROJECT_ROOT,
  // A General Manager chat's spend runs without a confirm card while gm_confirm_cards
  // is off (owner decision 2026-11-03); every other caller always gets one.
  confirmRequired: (caller) => spendNeedsConfirmCard(PROJECT_ROOT, CONFIG_DIR, caller),
});
streamHub.register(capabilityRegistry.jobTopicDescriptor());
app.use('/api/capabilities', capabilitiesRouter({ registry: capabilityRegistry }));
app.use('/api/phoenix-diag', phoenixDiagRouter(CONFIG_DIR));
app.use('/api/voice-trace', voiceTraceRouter(CONFIG_DIR));
app.use('/api/projects', projectsRouter(TASKS_DIR, CONFIG_DIR, scheduler, taskCatalog));
app.use('/api/commands', commandsRouter(CONFIG_DIR, { hub: streamHub }));
app.use('/api/heartbeat', heartbeatRouter(TASKS_DIR, CONFIG_DIR, scheduler));
app.use('/api/reveal-outputs', revealRouter(TASKS_DIR));
app.use('/api/templates', templatesRouter(CODE_ROOT)); // TASKS-EXAMPLES ships with code
app.use('/api/registry', registryRouter(PROJECT_ROOT, SKILLS_DIRS[0], CONFIG_DIR));
app.use('/api/ralph-loops', ralphLoopsRouter(CONFIG_DIR, PROJECT_ROOT, { hub: streamHub }));
app.use('/api/live-assist', liveAssistRouter(PROJECT_ROOT));
app.use('/api/notifications', notificationsRouter(PROJECT_ROOT));
app.use('/api/chains', chainsRouter(CONFIG_DIR, TASKS_DIR));
app.use('/api/workflows', workflowsRouter(CONFIG_DIR, PROJECT_ROOT));
app.use('/api/councils', councilsRouter(PROJECT_ROOT, { hub: streamHub }));
// Rooms of real agents (packs); councils above seat disposable personas and are untouched.
app.use('/api/rooms', roomsRouter({
  service: createRoomService({ roomsDir: ctx.roomsDir, roomsTrashDir: ctx.roomsDeletedDir, agentsDir: AGENTS_DIR, memoryDir: MEMORY_DIR, deps: { runTurn: createBackendTurnRunner(PROJECT_ROOT) } }),
  roomsDir: ctx.roomsDir,
  hub: streamHub,
}));
// PROJECT_ROOT is the DATA root (where AUTOMATIONS/ lives); CODE_ROOT is the
// repo, which is what the generated engine shim has to point at.
// `scheduler` so an arming task created or edited from the canvas is registered now.
app.use('/api/automations', automationsRouter(PROJECT_ROOT, CODE_ROOT, { hub: streamHub, scheduler }));
app.use('/api/icm', icmRouter(createIcmCli({ skillDir: process.env.EXSECAI_ICM_SKILL_DIR || path.join(homedir(), '.pi', 'agent', 'skills', 'exsecai-ralph-icm'), dataRoot: PROJECT_ROOT })));
app.use('/api/models', modelsRouter(CODE_ROOT));
app.use('/api/agent-harnesses', agentHarnessesRouter());
// The council form's "expand with AI" buttons have been calling POST
// /api/ai/expand since they shipped; the router existed and was never mounted,
// so every press got a 404. Built capability behind a missing control -- the
// defect this codebase repeats most.
app.use('/api/ai', aiExpandRouter(PROJECT_ROOT));
app.use('/api/prompts', promptsRouter(TASKS_DIR, CONFIG_DIR));
app.use('/api/verses', versesRouter(createVerseSource({ cacheDir: ctx.bibleCacheDir })));
app.use('/api/youtube', youtubeRouter(PROJECT_ROOT));
// The main chat: one runtime per chat (lib/main-chat-pool.js). Built here because the
// REST router needs it; the chat socket (below) adds the settings adapter.
const mainChats = new MainChatPool(PROJECT_ROOT);
mainChats.startIdleSweep();
let chatSettingsManager = null;
let chatControl = null;
// The chat socket's requestShow (fleet `show`), set once the socket below is built.
let requestChatShow = null;
app.use('/api/chat', createChatRestRouter(PROJECT_ROOT, { mainChats, getChatSettingsManager: () => chatSettingsManager, getChatControl: () => chatControl, getWorkspaceControl: () => ({ request: (body) => workspaceAgentManager.requestControl(body) }) }));

// Self-hosted muxed-mp4 downloads (NOT under /api). Skill writes files into
// DOWNLOADS_DIR and hands the user ${PUBLIC_BASE_URL}/dl/<file> links.
app.use('/dl', downloadsRouter(DOWNLOADS_DIR));

app.use('/api/workspaces', workspacesRouter(wsManager, PROJECT_ROOT));
// Terminal REST + WS setup. Must be mounted here (before the static catch-all)
// so PATCH/DELETE on /api/terminal/sessions/:id reach the router. The `wss`
// is referenced later in the upgrade-routing block. wsManager lets a terminal
// be scoped to a workspace directory (client sends workspaceId on attach).
const terminal = setupTerminal(PROJECT_ROOT, {
  wsManager,
  // The injected-getter pattern (isAllowed / getTurnThreshold): read PER
  // REQUEST so a read-bounds change lands on the next "read it", not the next
  // restart.
  getTerminalReadBounds: () => readVoiceConfig(CONFIG_DIR).terminal,
  getTerminalAutoResume: () => readAdvancedSettings(PROJECT_ROOT).terminal_auto_resume,
  // The terminal host's directory: its pipe is keyed by it, its token/log and
  // every checkpoint live in it (terminal-host/protocol.js). ctx.terminalsDir
  // is the ONE sanctioned definition site (workspace-context.js).
  terminalsDir: ctx.terminalsDir,
});
// The terminal registry (TERMINALS/registry.json) loads and the terminal host
// is reached (started if absent; its live shells adopted) before anything can
// list, attach or create a terminal. An unreadable registry or a host that
// will not start stops the boot here, naming the cause.
await terminal.ready;
app.use('/api/terminal', terminal.router);
// Shared per-workspace busy registry (M7 collision guard): coordinates the live
// agent's edits with spin-off worktree squash-merges into the same workspace.
const busyRegistry = new WorkspaceBusyRegistry();
const threadManager = new ThreadManager({ wsManager, projectRoot: PROJECT_ROOT, busyRegistry });
// Workspace agent chats: one live runtime per chat, several at once, capped by
// max_parallel_chats (Pi backend by default; spin-off tasks go through threadManager).
// Skill-gated soft-default: only ground the agent on the drawings-folder convention when the
// Excalidraw skill is actually installed (findSkill respects quarantine). The skill itself is
// untouched/portable; this only adds a per-turn workspace-context note. Computed once at boot.
const hasDrawingSkill = !!findSkill('excalidraw-skill');
const workspaceAgentManager = new WorkspaceAgentManager({ wsManager, threadManager, projectRoot: PROJECT_ROOT, busyRegistry, hasDrawingSkill });
// The chat panel's left pane: General + every workspace, with chats and terminals,
// plus REST create/rename/pin/archive/delete for workspace chats. Mounted HERE,
// after the manager exists, because those row actions go through it.
// The chat-kind adapters (lib/chat-kinds.js): one per kind, over the main chat pool
// and the workspace agent manager.
const chatKinds = {
  general: createGeneralChatKind({ dataRoot: PROJECT_ROOT, mainChats }),
  workspace: createWorkspaceChatKind({ wsManager, agents: workspaceAgentManager }),
  agent: createAgentChatKind({ dataRoot: PROJECT_ROOT, mainChats }),
};
const workerDelivery = createWorkerDelivery({ kinds: chatKinds, threadManager, readThread });
app.use('/api/chat-projects', chatProjectsRouter({
  kinds: chatKinds, terminals: terminalSessionManager, agents: workspaceAgentManager, ledger,
  // A chat moved to another workspace: the trigger subscriptions that name it follow it.
  onChatMoved: ({ from, to, chatId }) => triggerSubscriptions.rewriteWorker(`workspace/${from}/${chatId}`, `workspace/${to}/${chatId}`, Date.now()),
}));
app.use('/api/chat-search', chatSearchRouter({ dataRoot: PROJECT_ROOT, wsManager }));
// What every chat is doing right now (in memory): the `chat-activity` topic's
// payload, and the live state of the fleet view's rows.
const chatActivitySnapshot = () => computeChatActivity([workspaceAgentManager.activityRows(), mainChats.getLaneActivityRows()]);
// The General Manager's view of every chat (plan 2026-10-21-general-manager.md, A3).
// bootedAt = this process's start: activity before it is gone, so rows read
// `unknown` for the first minutes.
// `taskFinished` reaches `fleetUpdates`, built further down beside the chat-activity
// events it observes; the supervisor only calls it once the server is listening.
// Every finished run is delivered from the run outbox (core/run-outbox.js): when the
// supervisor rings POST /task-finished, and once at boot (`fleetApi.drainRunOutbox()`, below)
// for the runs that finished while this server was down.
const fleetApi = fleetRouter({
  kinds: chatKinds, activity: chatActivitySnapshot, ledger, bootedAt: Math.round(performance.timeOrigin),
  taskFinished: (run) => fleetUpdates.taskFinished(run),
  runOutboxDir: runOutboxDir(TASKS_DIR),
  subscriptions: triggerSubscriptions,
  delivery: workerDelivery,
  hasTrigger: (task) => triggerDaemon.hasTrigger(task),
  show: (chatId, key) => {
    if (!requestChatShow) throw new ServiceError('the chat socket is not up yet; nothing was shown', 503);
    requestChatShow(chatId, key);
  },
});
app.use('/api/fleet', fleetApi);
// Reconcile persisted thread state with the (empty) live map: fail interrupted
// threads, prune orphan worktrees, keep needs_review/conflict worktrees.
threadManager.recoverOnBoot(wsManager.list().map(w => w.id));

// `workspace-activity`: which workspaces have something WORKING, for the live
// badge on the Workspaces page. Both sources feed one adapter emitter because
// the busy registry is not an EventEmitter (it has its own onChange) and the
// descriptor contract takes emitters -- one adapter is fewer moving parts than
// teaching the registry a second notification shape. Debounced because a turn
// boundary fires several times in a row and the page only needs the settled
// answer; the payload is small by construction (idle workspaces are absent).
const workspaceActivityEvents = new EventEmitter();
busyRegistry.onChange(() => workspaceActivityEvents.emit('change'));
threadManager.events.on('change', () => workspaceActivityEvents.emit('change'));
streamHub.register({
  name: 'workspace-activity',
  compute: () => computeWorkspaceActivity({ wsManager, busyRegistry, threadManager }),
  emitters: [{ emitter: workspaceActivityEvents, event: 'change' }],
  debounceMs: 300,
});
app.use('/api/workspaces/:id/schedule', workspaceScheduleRouter(wsManager, scheduler, threadManager));
app.use('/api/workspaces/:id/threads', workspaceThreadsRouter(wsManager, threadManager));
// Threads across every workspace in one read (Home), CROSS-16.
app.use('/api/threads', allThreadsRouter(wsManager));
app.use('/api/workspaces/:id/lessons', workspaceLessonRouter(wsManager, {
  blockGenerator: makeBlockGenerator({ runAgentTurn: makeRunAgentTurn({ projectRoot: PROJECT_ROOT }) }),
  // Generation follows the workspace's live Agent-tab backend/model.
  resolveAgent: (ws) => resolveWorkspaceAgent(ws.directory, { agent: ws.agent, model: ws.model }),
}));
app.use('/api/workspaces/:id/drawings', workspaceDrawingsRouter(wsManager));

// Calendar service (Google Calendar integration)
const calendarService = new CalendarService(CONFIG_DIR, path.join(CODE_ROOT, '.pi', 'skills', 'google-all'));
app.use('/api/calendars', calendarsRouter(calendarService));

// Home "Today" (docs/plans/2026-10-28-home-today.md): Google read once a day at
// the owner's morning time + on demand, weather every 30 min, TODO.md through
// the manager CLI. Every rule is in lib/home-service.js; these are the real deps.
/** A JSON file, or null when it does not exist. Any other failure is thrown (fail fast). */
async function readJsonOrNull(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}
const homeService = new HomeService({
  loadSettings: async () => (await readJsonOrNull(path.join(CONFIG_DIR, 'advanced-settings.json')))?.home,
  calendarAccounts: () => calendarService.getConfig().layers.filter((l) => l.type === 'google').map((l) => l.account),
  runBatch: (reqs) => runGoogleBatch(path.join(CODE_ROOT, '.pi', 'skills', 'google-all'), reqs),
  fetchWeather: (loc, units) => fetchWeather(loc, units),
  readLastLocation: () => readJsonOrNull(path.join(MEMORY_DIR, 'last-location.json')),
  readTodos: async (cli) => readTodos({ cli, memoryDir: MEMORY_DIR, dataRoot: ctx.dataRoot, python: await findPythonBinary() }),
  writeTodo: async (args) => writeTodo({ ...args, memoryDir: MEMORY_DIR, python: await findPythonBinary() }),
  loadCache: () => readJsonOrNull(ctx.homeCachePath),
  saveCache: (obj) => atomicWriteAsync(ctx.homeCachePath, JSON.stringify(obj)),
});
app.use('/api/home', homeRouter({ homeService }));
streamHub.register({
  name: 'home',
  compute: () => homeService.snapshot(),
  emitters: [{ emitter: homeService.events, event: 'change' }],
  debounceMs: 200,
});

// Shared TTS service instance (lazy-loaded on first use)
// Created early so routes are mounted before the SPA catch-all.
// Honor optional tts_worker_pool_size from advanced-settings.json by exposing
// it to the pool manager via TTS_WORKER_POOL_SIZE before any start() call.
// How long a warm pool may sit unused before it is released. Unlike the two
// settings above this one is NOT an env var: it is handed to the constructor,
// because releasing is the service's own behaviour rather than a worker's. The
// DEFAULT lives in core/default-settings.js and nowhere else -- and it always
// arrives, because readAdvancedSettings spreads DEFAULT_SETTINGS over a file
// read that cannot throw. So 0 here is reached only when the owner writes a 0
// (or a non-number) into advanced-settings.json, and it means "never unload",
// i.e. exactly the behaviour that shipped before this.
let _ttsIdleMs = 0;
try {
  const _ttsSettings = readAdvancedSettings(PROJECT_ROOT);
  if (_ttsSettings && typeof _ttsSettings.tts_worker_pool_size === 'number') {
    process.env.TTS_WORKER_POOL_SIZE = String(_ttsSettings.tts_worker_pool_size);
  }
  // dtype (default fp32) reaches the pool via TTS_DTYPE, same env-var plumbing
  // as pool size, so the 5 ttsService.start() call sites stay untouched.
  if (_ttsSettings && typeof _ttsSettings.tts_dtype === 'string') {
    process.env.TTS_DTYPE = _ttsSettings.tts_dtype;
  }
  if (_ttsSettings && typeof _ttsSettings.tts_idle_shutdown_min === 'number') {
    _ttsIdleMs = _ttsSettings.tts_idle_shutdown_min * 60_000;
  }
} catch { /* advanced-settings.json is optional */ }
// THE COMPOSITION ROOT of speech (docs/plans/2026-10-29-pocket-tts-rust-engine.md):
// the only place that names concrete engines. Every caller gets `ttsService`,
// the facade, which picks the engine voice.json selects on each call.
//
// ONE gate, injected into both engines at the only place each can come into
// existence, rather than a check at each start() call site. `output.enabled` is
// the shared switch in CONFIG/voice.json, so every browser and every channel
// obeys one answer.
const ttsIsAllowed = () => voiceConfigCache.get().output.enabled;
const kokoroEngine = createKokoroEngine(new TTSService({ isAllowed: ttsIsAllowed, idleMs: _ttsIdleMs }));
const pocketExe = pocketExePath(CODE_ROOT);
// Built on first use: realServerSeams() refuses off Windows, and nothing here
// should fail a boot for an engine nobody has asked to speak.
let _pocketSeams = null;
const pocketSeams = () => (_pocketSeams ??= realServerSeams());
const pocketServer = (model) => new LocalServerProcess(
  pocketServerSpec({
    exePath: pocketExe, model, configDir: CONFIG_DIR, threads: ttsThreadBudget(),
    hubCache: hfHubCacheDir(process.env, homedir()),
  }),
  pocketSeams(),
);
/** @type {Promise<void> | null} the binary is checked once, and again after a failure */
let _pocketBinaryChecked = null;
const pocketEngine = createPocketEngine({
  ensureBinary: () => (_pocketBinaryChecked ??= checkPocketBinary(pocketExe).catch((err) => {
    _pocketBinaryChecked = null;
    throw err;
  })),
  makeServer: pocketServer,
  isAllowed: ttsIsAllowed,
  idleMs: _ttsIdleMs,
});
const ttsService = createSpeechService({
  engines: { kokoro: kokoroEngine, pocket: pocketEngine },
  settings: () => {
    const cfg = voiceConfigCache.get();
    return resolveServerEngine(cfg.output, cfg.language);
  },
  isAllowed: ttsIsAllowed,
});
// A pocket server outlives a crashed dashboard (a spawned exe is not killed with
// its parent on Windows). Reap any whose pid file still names our exe.
if (process.platform === 'win32') {
  for (const model of POCKET_MODEL_IDS) {
    pocketServer(model).reapStale().catch((err) => console.error(`[TTS] reaping a stale pocket-${model} server failed:`, err.message));
  }
}
app.use('/api/tts', ttsRouter(ttsService, {
  // Narrower than the service gate on purpose, and it answers a different
  // question: not "may the pool run" but "would a browser ever hear it". The
  // voices prefetch fires on every page load, and on the default `browser`
  // backend the device speaks, so warming for it would load a model nothing
  // is going to use.
  shouldWarm: () => {
    const output = voiceConfigCache.get().output;
    return output.enabled && isServerTts(output.backend);
  },
}));

// Phase C: event-loop lag monitor. TTS load before Phase A used to stall the
// main thread for hundreds of ms during synthesis, starving LLM streaming and
// WebSocket I/O. This histogram catches regressions before users report them.
const _eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
_eventLoopHistogram.enable();
const _eventLoopInterval = setInterval(() => {
  if (_eventLoopHistogram.max === 0) return;
  const p99Ms = (_eventLoopHistogram.percentile(99) / 1e6).toFixed(1);
  const maxMs = (_eventLoopHistogram.max / 1e6).toFixed(1);
  const meanMs = (_eventLoopHistogram.mean / 1e6).toFixed(1);
  const mem = process.memoryUsage();
  const line = `[EventLoop] p99=${p99Ms}ms max=${maxMs}ms mean=${meanMs}ms`
    + ` rss=${Math.round(mem.rss / 1048576)}MB heapUsed=${Math.round(mem.heapUsed / 1048576)}MB`;
  console.log(line);
  // ALSO to disk. stdout is a console window nobody keeps: when the owner
  // reports "the UI wedged and I restarted it", this line is the difference
  // between knowing the loop was blocked and guessing. The histogram keeps
  // recording THROUGH a block, so the sample written after one carries its
  // full magnitude in `max`.
  logHealth(line, PROJECT_ROOT);
  _eventLoopHistogram.reset();
}, 60_000);
if (typeof _eventLoopInterval.unref === 'function') _eventLoopInterval.unref();

// Stall watchdog: the histogram above says THAT the loop blocked (and for how
// long); this names WHAT blocked it, by capturing the main thread's JS stack
// from a worker while it is stuck. One `[Stall]` line per stall, to stdout and
// to CONFIG/dashboard-health.log beside the [EventLoop] samples; each carries
// the GC time inside it, and every GC pause >= GC_LOG_THRESHOLD_MS gets its own
// [GC] line, so a stall that was garbage collection says so.
const _stallWatchdog = startStallWatchdog({
  onStall: ({ line }) => { console.log(line); logHealth(line, PROJECT_ROOT); },
  onGc: ({ line }) => { console.log(line); logHealth(line, PROJECT_ROOT); },
  onError: (err) => {
    const line = `[Stall] watchdog worker failed: ${err && err.message ? err.message : err}`;
    console.error(line);
    logHealth(line, PROJECT_ROOT);
  },
});

// Captured at server.listen() time so shutdown() can clear it.
let _browserCleanupInterval = null;
let _downloadsSweepInterval = null;
let _capturesLivenessInterval = null;
let _capturesRetentionInterval = null;
let _capturesTranscribeInterval = null;
// Owns the live transcription pool AND its replacement when capture.model or
// capture.device changes. See createCapturePoolManager: the swap lands between
// passes, because a pool killed mid-window loses audio.
const _capturesPools = createCapturePoolManager({
  create: ({ device, model, python }) => {
    console.log(`[captures] transcription pool starting (device=${device}, ` +
      `model=${model}) -- first use loads the model, which takes a while`);
    return new CaptureWorkerPool({ device, model, python });
  },
});
const _capturesScheduler = createCaptureScheduler({
  capturesDir: CAPTURES_DIR,
  configDir: CONFIG_DIR,
  agent: captureOrganizerAgent,
  organizeLock: captureOrganizeLock,
});

// GET /api/status
app.get('/api/status', async (req, res) => {
  const fsp = await import('fs/promises');
  let isRunning = false;
  try { await fsp.access(path.join(PROJECT_ROOT, 'supervisor.lock')); isRunning = true; } catch {}

  // Count tasks by status (across all projects), excluding prompt templates
  const counts = { pending: 0, inProgress: 0, completed: 0, failed: 0 };
  const allTasks = await taskCatalog.list();
  for (const t of allTasks) {
    if (t.type === 'prompt') continue;
    if (t.status === 'Pending') counts.pending++;
    else if (t.status === 'In Progress') counts.inProgress++;
    else if (t.status === 'Completed') counts.completed++;
    else if (t.status === 'Failed') counts.failed++;
  }

  // Get last run from best available source (most recent mtime wins)
  let lastRun = null;
  const lastRunSources = [
    path.join(PROJECT_ROOT, 'supervisor.log'),
    path.join(MEMORY_DIR, 'events.jsonl'),
  ];
  for (const src of lastRunSources) {
    try {
      const stat = await fsp.stat(src);
      const mtime = stat.mtime.toISOString();
      if (!lastRun || mtime > lastRun) lastRun = mtime;
    } catch {}
  }
  // If daily_cost.json is from today and has sessions, ensure lastRun is at least today
  if (!lastRun) {
    try {
      const dc = JSON.parse(await fsp.readFile(path.join(MEMORY_DIR, 'daily_cost.json'), 'utf8'));
      if (dc.date === new Date().toISOString().slice(0, 10) && dc.session_count > 0) {
        lastRun = new Date().toISOString();
      }
    } catch {}
  }

  // Get daily cost
  let dailyCost = { today: 0, budgetEnabled: true, remaining: 0, sessionCount: 0 };
  const guardrails = readAdvancedSettings(PROJECT_ROOT);
  dailyCost.budget = guardrails.daily_cost_budget_usd;
  dailyCost.budgetEnabled = guardrails.daily_cost_budget_enabled;
  try {
    const data = JSON.parse(await fsp.readFile(path.join(MEMORY_DIR, 'daily_cost.json'), 'utf8'));
    const todayStr = new Date().toISOString().slice(0, 10);
    if (data.date === todayStr) {
      dailyCost.today = data.total_usd;
      dailyCost.sessionCount = data.session_count;
      dailyCost.remaining = dailyCost.budgetEnabled ? Math.max(0, dailyCost.budget - data.total_usd) : -1;
    }
  } catch {}

  res.json({ lastRun, isRunning, taskCounts: counts, dailyCost });
});

// Shared compute for /api/schedule and /api/schedule/stream
async function computeScheduleEntries() {
  const allTasks = await taskCatalog.list();
  const schedulerStatus = scheduler.getStatus();
  const entries = [];
  for (const t of allTasks) {
    if (!t.schedule) continue;
    const lastRun = t.lastRun;

    let nextRun;
    let lastFired;
    const schedulerJob = schedulerStatus.enabled
      ? schedulerStatus.jobs.find(j => j.taskName === t.name)
      : null;
    if (schedulerJob) {
      nextRun = schedulerJob.nextRun;
      lastFired = schedulerJob.lastFired;
    }
    // A HALTED task has no next run, and saying otherwise is the same class of
    // fiction as computing one from the wall clock. `scheduler.js` already
    // registers Paused/Cancelled jobs with `nextRun: undefined` for this exact
    // reason; this path is what disagreed with it.
    const halted = t.status === 'Paused' || t.status === 'Cancelled';
    if (!nextRun && !halted) {
      nextRun = computeNextRun(t.schedule, lastRun);
    }

    const entry = {
      taskName: t.name,
      schedule: t.schedule,
      lastRun: lastRun || undefined,
      nextRun: halted ? undefined : nextRun,
      status: t.status,
      // WILL THIS FIRE ON ITS SCHEDULE? Not "is it running right now". A
      // healthy recurring task RESTS at Completed between runs -- that is the
      // state `shouldRunRecurring` re-arms from -- so keying on
      // Pending||In Progress reported almost every working recurring task as
      // disabled, and the UI hides `nextRun` behind this flag. Measured before
      // the change: 2 of 14 entries said enabled.
      enabled: !halted,
      lastFired,
      project: t.project,
    };
    if (isRRuleSchedule(t.schedule)) {
      entry.rrule = t.schedule;
      entry.humanLabel = rruleToHumanLabel(t.schedule);
    }
    entries.push(entry);
  }
  entries.sort((a, b) => {
    if (a.nextRun && b.nextRun) return new Date(a.nextRun).getTime() - new Date(b.nextRun).getTime();
    if (a.nextRun) return -1;
    return 1;
  });
  return entries;
}

// GET /api/schedule
app.get('/api/schedule', async (req, res) => {
  const entries = await computeScheduleEntries();
  res.json(entries);
});

// ONE definition of the schedule snapshot stream: refreshes on TASKS/ file
// changes OR scheduler state changes. Feeds the single-topic route below and
// the multiplexed GET /api/stream.
const scheduleStreamDescriptor = streamHub.register({
  name: 'schedule',
  compute: () => computeScheduleEntries(),
  watch: taskCatalog.events,
  emitters: [{ emitter: scheduler.events, event: 'change' }],
});

// GET /api/schedule/stream - SSE snapshot stream
app.get('/api/schedule/stream', (req, res) => {
  setupSnapshotSSE(req, res, descriptorOptions(scheduleStreamDescriptor, undefined));
});

// Global Express error handler (must be 4-arg to catch errors that slip through routes)
app.use((err, req, res, _next) => {
  console.error('[Express] Unhandled route error:', err.message);
  if (!res.headersSent) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Serve static client files in production
if (fs.existsSync(CLIENT_DIST)) {
  // Hashed /assets/ files: pre-compressed copies + immutable caching (lib/static-assets.js).
  app.use('/assets', makePrecompressedAssets(CLIENT_DIST));
  app.use(makePrecompressedVoiceFiles(CLIENT_DIST));
  app.use(express.static(CLIENT_DIST, staticOptions(CLIENT_DIST)));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws/')) return res.status(404).json({ error: 'Not found' });
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

// Node's default `requestTimeout` is 300s, which kills a request whose BODY is
// still arriving. That is fine for JSON, and fatal for POST /dl/upload: the
// portal accepts 500MB per file, so anything under a sustained 1.7 MB/s gets
// cut off mid-upload -- ordinary over wifi. Raised to 30 minutes.
//
// `headersTimeout` is deliberately left at its 60s default: that is the one
// carrying the slowloris protection worth having, and headers are never slow.
// The residual exposure is a client that dribbles a request BODY for up to 30
// minutes, which on a LAN/tailnet-only server is an acceptable trade for
// uploads that actually complete.
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000;

// Always use HTTP as primary server (backwards compatible for local callers)
const server = http.createServer(app);
server.requestTimeout = REQUEST_TIMEOUT_MS;

// Optional HTTPS: auto-detect SSL certs for LAN/mobile access
const { sslKey: SSL_KEY, sslCert: SSL_CERT, httpsEnabled: useHttps } = bootExposure;
let httpsServer;
if (useHttps) {
  httpsServer = https.createServer({
    key: fs.readFileSync(SSL_KEY),
    cert: fs.readFileSync(SSL_CERT),
  }, app);
  httpsServer.requestTimeout = REQUEST_TIMEOUT_MS;
  console.log('[Server] HTTPS enabled with certificates from ssl/');
}

// Channels (web, Telegram, WhatsApp, webhooks) reach the main chats through the pool:
// each chat has its own router, and each channel drives its own chat.
const channelRouter = mainChats;
app.locals.channelRouter = channelRouter;

// Shared STT service instance (lifecycle managed here, injected into WS handlers).
// The compute backend is a USER setting (voice.json input.sttDevice, default
// 'cpu' -- owner decision 2026-08-27), read per start() rather than captured
// here, so flipping it applies at the next worker (re)start instead of the next
// boot. Same injection shape as getTurnThreshold below.
const sttService = new STTService({
  getBackend: () => resolveSttBackend(readVoiceConfig(CONFIG_DIR).input.sttDevice),
});

// Desk dictation: Numpad * or the headset button anywhere in Windows, speak,
// and the transcript is pasted at the cursor or handed to a dashboard composer
// (docs/plans/2026-10-16-desk-dictation.md, 2026-10-21-headset-button.md). Off
// unless voice.json `desk.enabled` or `desk.headsetEnabled`; it shares the warm
// recognizer above rather than loading a second model. Smart Turn and the end
// phrases decide the endword / smartturn stop modes: `turnService` is bound
// late (it is built below) and the endpoint is read per pause, like
// getTurnThreshold, so a settings change applies at the next pause.
// Desk chat (`desk.chatEnabled`, docs/plans/2026-10-21-desk-chat-hotkey.md) is
// a third dictate binding whose 'agent' output sends the transcript to the main
// chat or a project agent; the reply is spoken through the same helper. The
// speaker closures reach `deskDictation` only when a reply plays, after boot.
const deskChat = createDeskChat({
  mainChats,
  workspaceAgents: workspaceAgentManager,
  tts: ttsService,
  readConfig: () => readVoiceConfig(CONFIG_DIR),
  speaker: {
    speak: (pcm, rate) => deskDictation.speak(pcm, rate),
    stop: () => deskDictation.stopSpeaking(),
  },
});
const deskDictation = createDeskDictation({
  sttService,
  chat: deskChat,
  turnService: { score: (pcm16) => turnService.score(pcm16) },
  readEndpoint: () => {
    const { endpoint } = readVoiceConfig(CONFIG_DIR);
    return { phrases: endpoint.phrases, threshold: endpoint.threshold };
  },
});
void deskDictation.reconcile(readVoiceConfig(CONFIG_DIR));
// `desk-dictation`: the helper's live status, PUSHED. The key-down that starts
// a dictation happens in some other Windows app while the agent's reply plays
// in the browser; `hooks/useDeskDictationStream.ts` (mounted once in Layout)
// stops every speaking surface on the transition into `recording`, which the
// settings panel's 3 s poll could never do in time (2026-10-18). Debounce is
// the minimum that still coalesces the spawn's status burst: every ms here is
// the app's own voice reaching the open desk microphone. In-memory state, no
// REST twin needed (GET /api/voice/desk-dictation remains the panel's read).
// A bundle subscribing to this topic against a server that predates it gets a
// 400 for the WHOLE /api/stream connection -- restart the server first.
streamHub.register({
  name: 'desk-dictation',
  compute: () => deskDictation.status(),
  emitters: [{ emitter: deskDictation.events, event: 'change' }],
  debounceMs: 10,
});
// `desk-delivery`: composer deliveries no tab has claimed yet
// (`{pending:[{id,text,output,createdAt}]}`). Every open tab sees one and
// races POST /api/voice/desk-delivery/:id/claim; the hub replays the last
// snapshot on connect, and a tab ignores an id it already handled. Same
// restart-first rule as the topic above.
streamHub.register({
  name: 'desk-delivery',
  compute: () => deskDictation.deliveries(),
  emitters: [{ emitter: deskDictation.events, event: 'delivery' }],
  debounceMs: 10,
});
// The same helper arms the desk TERMINAL shortcuts
// (docs/plans/2026-10-16-desk-terminal-shortcuts.md). A bad hand-edited row is
// skipped and named; an unreadable file is logged loudly and arms none, rather
// than refusing to boot the dashboard over a hotkey.
readShortcuts(CONFIG_DIR, (({ desk }) => ({
  dictationHotkey: desk.enabled ? desk.hotkey : null,
  chatHotkey: desk.chatEnabled ? desk.chatHotkey : null,
}))(readVoiceConfig(CONFIG_DIR))).then((doc) => {
  for (const p of doc.problems) console.warn(`[DeskShortcuts] ${p}`);
  return deskDictation.reconcileShortcuts(doc);
}).catch((err) => console.error(`[DeskShortcuts] not armed: ${err.message}`));

// Smart Turn (end-of-turn detection). Runs in its OWN child process -- sharing
// one with streaming STT starves it via the GIL (see lib/turn-service.js). It is
// warmed lazily on first voice use rather than at boot so a machine without the
// model/python still starts normally; a failure disables ONLY smart endpointing,
// leaving the client's fixed-silence cap in charge.
const turnService = new TurnService();
let _turnStarting = null;
function ensureTurnService() {
  if (turnService.isReady || _turnStarting) return _turnStarting;
  _turnStarting = findPythonBinary().then((bin) => turnService.start(bin)).catch((err) => {
    console.warn('[TurnService] unavailable, falling back to fixed-silence endpointing:', err.message);
  });
  return _turnStarting;
}
ensureTurnService();

// WARM THE STT WORKER AT BOOT, for the same reason Smart Turn is warmed above.
//
// Nothing used to, so the Python spawn and the GGUF load happened INSIDE the
// first voice turn -- the documented "~2 minute cold start", open since
// 2026-07-23. The client streams from the moment a turn opens, so those words
// went to a session that did not exist yet and the first "Hey Phoenix" after
// every restart simply failed, silently: `start()` had not errored, it was slow.
//
// Fire-and-forget and fail-soft, matching ensureTurnService: a machine without
// transcribe_cpp still boots, it just has no voice. The cost is only MOVED --
// any machine that uses voice pays this load exactly once either way, and boot
// is the moment when nobody is waiting on it.
void (async () => {
  try {
    if (!await isSTTAvailable()) {
      console.log('[STT] transcribe_cpp not available -- voice input disabled');
      return;
    }
    const model = readVoiceConfig(CONFIG_DIR).model || DEFAULT_STT_MODEL;
    console.log(`[STT] pre-warming ${model} so the first voice turn does not pay for it`);
    await sttService.start(model);
    console.log(`[STT] pre-warmed and ready: ${model}`);
  } catch (err) {
    console.warn(`[STT] pre-warm failed (voice will load on first use): ${err.message}`);
  }
})();

// The end-of-turn threshold is a USER setting (voice.json endpoint.threshold), so it
// is read per check rather than captured here -- moving the slider must apply at the
// next pause, not at the next reconnect. One definition, shared by all three voice
// sockets, so they cannot disagree about where the number comes from.
const getTurnThreshold = () => readVoiceConfig(CONFIG_DIR).endpoint.threshold;

// ttsService is created earlier (before catch-all) alongside other API route mounts

// Set up WebSocket handlers (each returns { wss })
// Terminal is created earlier (before static catch-all) because its `router`
// must be mounted under /api/terminal before the SPA fallback.
const chat = setupChatWebSocket(PROJECT_ROOT, mainChats, { sttService, ttsService, turnService, getTurnThreshold, capturesDir: CAPTURES_DIR });
chatSettingsManager = chat.chatSettingsManager;
chatControl = chat.chatControl;
requestChatShow = chat.requestShow;
// `chat-activity`: which agent CHATS are running / queued / errored / unread,
// for the chat rows' status dots. Two holders feed one adapter emitter, the
// workspace-activity pattern above: the workspace agent chats
// (WorkspaceAgentManager.events) and the General project's main chats
// (MainChatPool#onLaneActivity, which keeps rows across a chat's idle release).
// Idle chats are absent.
const chatActivityEvents = new EventEmitter();
workspaceAgentManager.events.on('change', () => chatActivityEvents.emit('change'));
mainChats.onLaneActivity(() => chatActivityEvents.emit('change'));
// Unread and error marks survive a restart (lib/chat-activity-store.js; plan
// 2026-11-06-chat-nav-findability.md AC14): read back into both holders before
// anything reads the topic, then rewritten (debounced) on every change. A corrupt
// file refuses the boot, naming the file.
// A mark whose workspace folder cannot be reached right now is HELD, not dropped
// (heldMarks): rewritten into the file until a later boot can restore it.
const savedChatMarks = await loadChatActivityMarks(ctx.chatActivityPath);
const heldChatMarks = await heldMarks(savedChatMarks, { wsManager });
const chatActivityMarks = createChatActivityPersister({ file: ctx.chatActivityPath, snapshot: chatActivitySnapshot, held: heldChatMarks });
{
  const restored = workspaceAgentManager.restoreActivityMarks(savedChatMarks) + mainChats.restoreActivityMarks(savedChatMarks);
  if (savedChatMarks.length) {
    console.log(`[ChatActivity] restored ${restored} of ${savedChatMarks.length} saved unread/error mark(s); held ${heldChatMarks.length} whose workspace folder is unreachable; the rest name a chat that is gone`);
  }
}
chatActivityEvents.on('change', () => chatActivityMarks.schedule());
// Auto-titles (lib/chat-auto-title.js; plan 2026-11-06-chat-nav-findability.md AC15):
// an untitled chat is named in 2-4 words once it has been quiet after a reply. ONE
// model turn through the automation llm runner, so the model is the configured
// default and the cost is banked. A title reaches every open window as the main
// socket's chat_list_updated, which refetches the chat panel's project list.
const titleLlm = createLlmRunner({ dataRoot: PROJECT_ROOT, memoryDir: MEMORY_DIR, log: (m) => console.warn(m) });
const chatTitler = createChatAutoTitler({
  dataRoot: PROJECT_ROOT,
  wsManager,
  ask: (prompt) => titleLlm.ask(prompt, { timeoutMs: 120_000 }),
  // Never mid-turn: a running or queued chat waits for its turn end to ask again.
  isBusy: ({ workspaceId, chatId }) => {
    const state = chatActivitySnapshot().chats[`${workspaceId}/${chatId}`]?.state;
    return state === 'running' || state === 'queued';
  },
  onTitled: (ref, title) => {
    console.log(`[AutoTitle] ${ref.workspaceId}/${ref.chatId} -> "${title}"`);
    const msg = JSON.stringify({ type: 'chat_list_updated' });
    for (const client of chat.wss.clients) if (client.readyState === 1) client.send(msg);
  },
});
mainChats.onLaneActivity((row) => chatTitler.settled({ workspaceId: row.workspaceId, chatId: row.chatId }));
workspaceAgentManager.events.on('change', ({ workspaceId, chatId }) => chatTitler.settled({ workspaceId, chatId }));
// News about other chats (errored, stopped running, asks the owner) into the ACTIVE
// General Manager chat, batched per minute (lib/fleet-updates.js; plan 2026-10-21 A5).
// Off while no chat is the General Manager.
// Notes reach the GM through the owner outbox (lib/owner-outbox.js): a note that needs
// the owner prompts the GM, any other lands in its transcript with no turn.
const managerChatId = () => activeGeneralManagerChatId(PROJECT_ROOT);
const fleetUpdates = createFleetUpdates({
  snapshot: chatActivitySnapshot,
  kinds: chatKinds,
  outbox: createGmOutbox({ kinds: chatKinds, managerChatId, tag: FLEET_UPDATE_TAG }),
  managerChatId,
});
chatActivityEvents.on('change', () => fleetUpdates.observe());
// Threads, Ralph loops and councils report their end through the worker-events hub;
// a main chat's subagents through its trace events (Pi lane only: the Claude lane has
// no spawn_subagent).
onWorkerFinished(fleetUpdates.workerFinished);
mainChats.onSubagentEvent((chatId, e) => {
  if (e.type !== 'subtask_complete' && e.type !== 'subtask_error') return;
  emitWorkerFinished({
    kind: 'subagent', name: String(e.subagentId), handle: `subagent/${GENERAL_PROJECT_ID}/${chatId}/${e.subagentId}`,
    status: e.type === 'subtask_complete' ? 'done' : 'failed', detail: e.type === 'subtask_error' ? String(e.error || '') : '',
  });
});
// Report-only progress watchdog (lib/progress-watchdog.js): looping or silent workers
// become a line in the next fleet note. Started once the server listens.
const progressWatchdog = createProgressWatchdog({
  listWorkers: () => listRunningWorkers({ workspaces: wsManager.list(), tasksDir: TASKS_DIR, configDir: CONFIG_DIR }),
  readEvents,
  onFlag: (f) => fleetUpdates.workerFlag(f),
});
streamHub.register({
  name: 'chat-activity',
  compute: chatActivitySnapshot,
  emitters: [{ emitter: chatActivityEvents, event: 'change' }],
  debounceMs: 300,
});
// `terminal-activity`: each terminal's status (unknown / idle / running /
// failed / stopped), exit code and last finish, from the shell's OSC 133
// prompt markers (lib/terminal-shell-integration.js). The manager is the one
// holder; registry list changes keep riding the socket's `sessions-updated`.
streamHub.register({
  name: 'terminal-activity',
  compute: () => computeTerminalActivity(terminalSessionManager.activityEntries()),
  emitters: [{ emitter: terminalSessionManager.activityEvents, event: 'change' }],
  debounceMs: 150,
});
const liveAssist = setupLiveAssistWebSocket(PROJECT_ROOT, { sttService, ttsService, turnService, getTurnThreshold });
const wsThreads = setupWorkspaceThreadsWebSocket(threadManager);
const wsAgent = setupWorkspaceAgentWebSocket(PROJECT_ROOT, { wsManager, threadManager, sttService, ttsService, turnService, getTurnThreshold, manager: workspaceAgentManager });

// Set up Telegram channel (reads config, starts bot if enabled)
const telegram = setupTelegram(PROJECT_ROOT, channelRouter, {
  ttsService,
  onCallbackQuery: (query) => (telegramAsks ? telegramAsks.handleCallback(query) : Promise.resolve(false)),
});

// Set up WhatsApp channel (reads config, starts Baileys if enabled)
const whatsapp = setupWhatsApp(PROJECT_ROOT, channelRouter, { ttsService, sttService });

// Outbound notification system (channel-agnostic)
const notificationService = new NotificationService(CONFIG_DIR);
const telegramAdapter = telegram.bot ? new TelegramAdapter(telegram.bot, CONFIG_DIR) : null;
if (telegramAdapter) {
  notificationService.registerAdapter(telegramAdapter);
}
// Unconditional: the socket is null at boot and connects later, so the adapter reads it live.
notificationService.registerAdapter(new WhatsAppAdapter(() => whatsapp.sock, CONFIG_DIR));
app.locals.notificationService = notificationService;
telegramAsks = createTelegramAskService({
  store: createAskStore({ file: ctx.telegramAsksPath }),
  notificationService,
  getAdapter: () => telegramAdapter,
});
telegramAsks.boot().catch((err) => console.error('[TelegramAsk] boot failed:', err.message));

// Task Stream WebSocket (trace event streaming)
const taskStreamWss = new WebSocketServer({ noServer: true });
setupTaskStreamWebSocket(taskStreamWss, TASKS_DIR);

// Send a JSON message to all connected task-stream WebSocket clients.
function broadcastToTaskStream(msg) {
  for (const client of taskStreamWss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      try { client.send(msg); } catch (err) {
        console.error('[TaskStream] Failed to send to WebSocket client:', err.message);
      }
    }
  }
}

// Broadcast a state_changed message to all task-stream WebSocket clients.
// Services call this when a ralph loop or workflow transitions state.
function broadcastStateChange(entityType, entityId, status) {
  broadcastToTaskStream(JSON.stringify({ type: 'state_changed', entityType, entityId, status }));
}
app.locals.broadcastStateChange = broadcastStateChange;
app.locals.broadcastToTaskStream = broadcastToTaskStream;

// Task file watcher: broadcast status changes to all task-stream WebSocket clients
// pollInterval raised from 100ms -> 250ms (idle CPU investigation 2026-05-01) to
// reduce per-file polling cost during awaitWriteFinish stability checks.
const _taskWatcherAwf = { stabilityThreshold: 500, pollInterval: 250 };
const taskWatcher = chokidar.watch(TASKS_DIR, {
  ignored: TASKS_WATCH_IGNORED,
  ignoreInitial: true,
  awaitWriteFinish: _taskWatcherAwf,
});
attachWatcherDiagnostic('TASKS', taskWatcher, _taskWatcherAwf);

taskWatcher.on('all', (event, filePath) => {
  if (!filePath.endsWith('.md')) return;
  // The task catalog's ONE change signal: drops its cached list, then pushes
  // the `tasks` and `schedule` topics.
  taskCatalog.invalidate();
  const relName = path.relative(TASKS_DIR, filePath).replace(/\\/g, '/');

  let status = null;
  let priority = null;
  if (event !== 'unlink' && fs.existsSync(filePath)) {
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      status = parseTaskField(content, 'Status');
      priority = parseTaskField(content, 'Priority');
    } catch { /* file may be mid-write */ }
  }

  const msg = JSON.stringify({
    type: 'task_changed',
    event,
    taskName: relName,
    status,
    priority,
  });

  broadcastToTaskStream(msg);

  // Reload event triggers when task files change (debounced). Email triggers
  // only re-prime their seen-id set once ever (guarded by saved lastPoll), so
  // repeated reloads are cheap.
  if (triggerReloadTimer) clearTimeout(triggerReloadTimer);
  triggerReloadTimer = setTimeout(() => {
    triggerDaemon.reloadAllAsync().catch((e) => console.warn('[Trigger] reload on edit failed:', e.message));
  }, 3000);
});

let triggerReloadTimer = null;

taskWatcher.on('error', (err) => {
  console.error('[TaskWatcher] File watcher error:', /** @type {Error} */ (err).message);
});

// Scheduler WebSocket (broadcast-only)
const schedulerWss = new WebSocketServer({ noServer: true });
schedulerWss.on('connection', (ws) => {
  scheduler.addWsClient(ws);
  console.log('[Scheduler WS] Client connected');
  // Send current status on connect
  const status = scheduler.getStatus();
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'scheduler_status', ...status }));
  }
  ws.on('close', () => {
    scheduler.removeWsClient(ws);
    console.log('[Scheduler WS] Client disconnected');
  });
  ws.on('error', () => {
    scheduler.removeWsClient(ws);
  });
});

// Centralized WebSocket upgrade routing (auth-protected)
const wsRoutes = {
  '/ws/chat': chat.wss,
  '/ws/terminal': terminal.wss,
  '/ws/scheduler': schedulerWss,
  '/ws/live-assist': liveAssist.wss,
  '/ws/task-stream': taskStreamWss,
  '/ws/workspace-threads': wsThreads.wss,
  '/ws/workspace-agent': wsAgent.wss,
};

function handleUpgrade(req, socket, head) {
  if (!requestGuard.checkUpgrade(req)) {
    requestGuard.rejectUpgrade(socket);
    return;
  }
  if (!dashboardAuth.check(req)) {
    dashboardAuth.rejectUpgrade(socket);
    return;
  }

  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    socket.destroy();
    return;
  }

  const wss = wsRoutes[pathname];
  if (wss) {
    wss.handleUpgrade(req, socket, head, (ws) => { attachWsKeepalive(ws); wss.emit('connection', ws, req); });
  } else {
    socket.destroy();
  }
}

server.on('upgrade', handleUpgrade);
if (httpsServer) {
  httpsServer.on('upgrade', handleUpgrade);
}

const HTTPS_PORT = Number(process.env.HTTPS_PORT || (Number(PORT) + 1));

// When HTTPS is up, HTTP retreats to loopback so the network is served over TLS
// only. When it is not, HTTP keeps HOST -- otherwise nothing would be reachable
// off this box at all. HTTP_HOST overrides either way.
const { httpHost, httpsHost } = bootExposure;

// A failed HTTPS listen (port already in use) would otherwise leave a
// loopback-only HTTP server and no TLS listener: reachable from nowhere.
if (httpsServer) {
  httpsServer.on('error', (err) => {
    console.error(`[Server] HTTPS listener FAILED on ${httpsHost}:${HTTPS_PORT}: ${err.message}`);
    if (httpHost === httpsHost) return; // HTTP already has the network
    console.error(`[Server] Re-binding HTTP from ${httpHost} to ${httpsHost} so the dashboard stays reachable off this machine.`);
    server.close(() => {
      server.listen(PORT, httpsHost, () => {
        console.log(`ExSecAI Dashboard API re-bound to http://${httpsHost}:${PORT}`);
      });
    });
  });
}

server.listen(PORT, httpHost, async () => {
  console.log(`ExSecAI Dashboard API running at http://${httpHost}:${PORT}`);
  // HTTP is bound, so this process owns the instance. Wait until HTTPS has settled (bound, or
  // failed and handled above), then publish the token BEFORE anything below can call the API.
  const httpsSettled = httpsServer ? new Promise((resolve) => {
    httpsServer.once('listening', resolve);
    httpsServer.once('error', resolve);
  }) : Promise.resolve();
  if (httpsServer) {
    httpsServer.listen(HTTPS_PORT, httpsHost, () => {
      console.log(`HTTPS also available at https://${httpsHost}:${HTTPS_PORT}`);
    });
  }
  await httpsSettled;
  try {
    await writeLocalToken(PROJECT_ROOT, LOCAL_TOKEN);
  } catch (err) {
    console.error('[Server] cannot write the local token; same-box callers could not log in:', err.message);
    process.exit(1);
  }
  console.log(httpHost === '127.0.0.1'
    ? `HTTP is loopback-only; other devices use the HTTPS address above (set HTTP_HOST=0.0.0.0 to undo).`
    : `Listening on ${httpHost} (reachable beyond this machine).`);
  if (!useHttps) {
    console.log(`TIP: Run scripts/generate-certs.bat to enable HTTPS for LAN/mobile mic access.`);
  }
  if (!DASHBOARD_PASS) {
    console.log(`No DASHBOARD_PASS set - no login. Set it to require Basic Auth on every request and WebSocket.`);
  }
  console.log(`Project root: ${PROJECT_ROOT}`);
  console.log(`Tasks dir: ${TASKS_DIR}`);
  console.log(`Memory dir: ${MEMORY_DIR}`);

  // Cleanup leftover browser sessions from previous runs (fire-and-forget)
  cleanupAllBrowserSessions(console.log).catch(() => {});
  // No chrome-headless-shell sweep here: it killed other tools' test browsers, and ExSecAI's own
  // browser backend is retired. A future backend must clean only processes it can prove it started.

  // Bring the pre-rendered voice cues into step with voice.json. The onChange
  // hook covers every edit made through the dashboard; this covers the rest --
  // first run on a fresh data root, a hand-edited voice.json, a cue file deleted
  // off disk, and an engine-version bump that invalidates every name at once.
  // Deferred off listen() for the same reason the sweeps below are: synthesis is
  // slow, and nothing may hold up the port opening for a feedback sound.
  setImmediate(() => {
    // Through the same renderer as every save, so a save during boot supersedes
    // this render instead of racing it. It logs its own result.
    cueRenderer.reconcileNow(readVoiceConfig(CONFIG_DIR));
  });

  // Sweep stale downloads on boot, then hourly. Defer the boot sweep so a
  // large backlog of stale files cannot block the listen() callback. Retention
  // comes from downloads_retention_days (default 30) in advanced-settings.
  const _downloadsMaxAgeHours = readAdvancedSettings(PROJECT_ROOT).downloads_retention_days * 24;
  setImmediate(() => sweepDownloads(DOWNLOADS_DIR, _downloadsMaxAgeHours));
  _downloadsSweepInterval = setInterval(() => sweepDownloads(DOWNLOADS_DIR, _downloadsMaxAgeHours), 60 * 60 * 1000);
  _downloadsSweepInterval.unref();

  // Captures. Three sweeps, and the ORDER at boot matters: adopt first, so a
  // capture whose client kept queuing through the restart stays `recording` and
  // is therefore untouchable by retention guard 1 in the same tick.
  //
  // Liveness runs every 60s because chunk uploads ARE the heartbeat: a track
  // silent for that long is gone, and a capture whose tracks are all gone
  // finalizes itself 5 minutes later. Nothing waits on a client.
  //
  // Retention is deferred off the listen() callback for the same reason the
  // downloads sweep is, and reads its window per run so a settings change
  // applies without a restart.
  setImmediate(() => {
    adoptOnBoot(CAPTURES_DIR);
    sweepRetention(CAPTURES_DIR, { retentionDays: readVoiceConfig(CONFIG_DIR).capture.retentionDays });
  });
  // The sweeps change what the topic reports (a track goes `interrupted`, a
  // capture finalizes itself, audio expires), so they poke it as well.
  // The listing is async so a slow disk cannot freeze the loop; the sweep itself
  // stays sync (its read-modify-write must not interleave with a chunk upload)
  // and runs only when a live capture exists, which is all it ever acts on.
  let _capturesLivenessRunning = false;
  _capturesLivenessInterval = setInterval(async () => {
    if (_capturesLivenessRunning) return;
    _capturesLivenessRunning = true;
    try {
      if ((await listCapturesAsync(CAPTURES_DIR)).some(captureIsLive)) sweepLiveness(CAPTURES_DIR);
    } catch (err) {
      console.error('[captures] liveness sweep failed:', err.message);
    } finally {
      _capturesLivenessRunning = false;
      captureEvents.emit('change');
    }
  }, 60 * 1000);
  _capturesLivenessInterval.unref();
  _capturesRetentionInterval = setInterval(
    () => sweepRetention(CAPTURES_DIR, {
      retentionDays: readVoiceConfig(CONFIG_DIR).capture.retentionDays,
    }),
    60 * 60 * 1000);
  _capturesRetentionInterval.unref();

  // ONE definition of "transcribe this capture", shared by the background tick
  // and the page's "Transcribe now" button. Two copies would drift, and the
  // button exists precisely because the tick's period (5 min by default) is a
  // long time to stare at "nothing transcribed yet".
  //
  // The pool is built LAZILY, on the first pass that finds work, so a machine
  // that never records never spawns Python or loads a 1.6 GB model.
  //
  // WHAT IS ACTUALLY LIVE WITHOUT A RESTART, since this comment used to claim
  // two things that were false:
  //   - capture.windowSec and the top-level `language`: read here on every pass
  //     and every window, so they apply immediately.
  //   - capture.model and capture.device: applied by _capturesPools, which
  //     rebuilds the pool when they no longer match the LIVE one. The swap only
  //     lands between passes -- see createCapturePoolManager -- so a change made
  //     while a capture is decoding takes effect on the next pass, not this one.
  //   - capture.retentionDays: re-read by the retention sweep each run.
  //   - the organize/digest schedules: applied by _capturesScheduler.refresh().
  // WHAT IS NOT: capture.transcribePeriodMin, read once below to size a fixed
  // setInterval, and therefore pinned until the server restarts.
  //
  // Ticks do not overlap: a period shorter than the work it starts would
  // otherwise stack passes over the same capture, and they would fight over the
  // same watermark. Passes across DIFFERENT captures still can (the transcribe
  // lock is per id, so the route and the tick overlap), which is why the pool
  // manager counts them.
  const transcribeOneCapture = async (captureId) => {
    const s = readVoiceConfig(CONFIG_DIR).capture;
    // Resolved BEFORE the pass: a failed window advances the watermark, so a bad
    // interpreter must fail the whole pass and leave the audio untranscribed.
    const python = await findPythonBinary();
    return _capturesPools.runPass({ device: s.device, model: s.model, python }, (pool) =>
      transcribeCapture(CAPTURES_DIR, captureId, {
        probeDurationMs,
        decodeWindow,
        transcribeWindow: (pcm) => pool.transcribeWindow(pcm, {
          language: readVoiceConfig(CONFIG_DIR).language,
        }),
        windowSec: s.windowSec,
      }));
  };
  _captureTranscribeNow = async (captureId) => {
    const out = await transcribeOneCapture(captureId);
    console.log(`[captures] on demand: ${captureId} -> ${out.windows} window(s), ` +
      `${out.failed} failed, ${out.measured} segment(s) measured`);
    captureEvents.emit('change');
    return out;
  };
  let _capturesTickRunning = false;
  const captureTick = async () => {
    if (_capturesTickRunning) return;
    _capturesTickRunning = true;
    try {
      const result = await runTranscriptionTick({
        pickCapture: () => nextCaptureForTranscription(CAPTURES_DIR),
        // Through the SHARED lock, so a user pressing "Transcribe now" and this
        // tick cannot both plan from the same watermark and append both sets of
        // rows. null means the button got there first, which reads as "did not
        // run" -- correct, and it will be caught up by the pass already running.
        transcribe: async (captureId) =>
          (await captureTranscribeLock.run(captureId, () => transcribeOneCapture(captureId)))
          ?? { windows: 0, failed: 0, measured: 0 },
      });
      // EVERY OUTCOME IS REPORTED, and that is the point of this block rather
      // than a nicety. Before it, the tick logged only on a successful pass that
      // produced windows -- so a picker that never selected anything, a pass
      // that produced nothing, and a pass that THREW were all indistinguishable
      // from a machine with nothing to record. A capture sat on disk with 2.4 MB
      // of audio and an empty transcript for a whole session with not one line
      // of explanation (2026-07-30).
      if (result.error) {
        console.error(`[captures] tick FAILED${result.captureId ? ` on ${result.captureId}` : ''}: ${result.error}`);
      } else if (result.ran) {
        console.log(`[captures] tick: ${result.captureId} -> ` +
          `${result.windows || 0} window(s), ${result.failed || 0} failed, ` +
          `${result.measured || 0} segment(s) measured`);
        if (result.windows || result.measured) {
          // The watermark moved, so every surface's "transcribed through" is stale.
          captureEvents.emit('change');
        }
      } else {
        // Picked nothing. Ordinary when nothing was recorded -- but if audio IS
        // waiting and the picker still passed on it, that is the deadlock shape
        // and it must not be silent again.
        const waiting = (await listCapturesAsync(CAPTURES_DIR)).filter(captureNeedsTranscription);
        if (waiting.length) {
          console.warn(`[captures] tick picked nothing while ${waiting.length} capture(s) ` +
            `still need transcription: ${waiting.map(c => c.id).join(', ')}`);
        }
      }
      // Cheap, and it is what makes a schedule changed in Voice settings take
      // effect without a restart: refresh() is a no-op unless the strings moved.
      _capturesScheduler.refresh();
    } finally {
      _capturesTickRunning = false;
    }
  };
  const capturePeriodMs =
    readVoiceConfig(CONFIG_DIR).capture.transcribePeriodMin * 60 * 1000;
  _capturesTranscribeInterval = setInterval(() => { void captureTick(); }, capturePeriodMs);
  _capturesTranscribeInterval.unref();
  console.log(`[captures] transcription tick every ${capturePeriodMs / 60000} min; ` +
    `retention ${readVoiceConfig(CONFIG_DIR).capture.retentionDays}d`);
  // Run one immediately rather than making the user wait out a whole period to
  // find out whether transcription works at all. Deferred off listen().
  setImmediate(() => { void captureTick(); });

  // Optional organize/digest passes. BOTH default to empty, and empty is OFF --
  // an owner decision, because organizing spends money on an agent and a machine
  // that records all day must not start doing that unasked.
  _capturesScheduler.refresh();

  // Periodic browser cleanup every 30 minutes (fire-and-forget, non-blocking)
  _browserCleanupInterval = setInterval(() => {
    cleanupAllBrowserSessions(console.log).catch(() => {});
  }, 30 * 60 * 1000);
  _browserCleanupInterval.unref();

  // Recover any tasks stuck "In Progress" from a previous crash
  recoverStuckTasks();

  // Agent session is created lazily on first chat message (channel-router.js:271).
  // The previous boot pre-warm here triggered MemoryIndex.sync() which burned
  // 8 cores for ~14 minutes on cold start. Stale isStreaming clearing is handled
  // in channel-router.js:283-286 on the lazy path. See plan 2026-05-01.

  // Auto-start scheduler if config says enabled
  const schedulerConfig = scheduler.loadConfig();
  if (schedulerConfig.enabled) {
    scheduler.start();
    console.log('[Scheduler] Auto-started on server boot');
  } else {
    console.log('[Scheduler] Auto-start disabled by config');
  }

  // Auto-start the event-trigger daemon (email polling + webhook routing)
  try {
    triggerDaemon.start();
    console.log('[Trigger] Daemon auto-started on server boot');
  } catch (e) {
    console.warn('[Trigger] Daemon failed to start:', e.message);
  }
  // Agent wake-up tasks follow the packs: sync once at boot, then reload what changed.
  syncAgentWakeAndReload()
    .then((wake) => console.log(`[AgentWake] ${wake.written.length} written, ${wake.removed.length} removed, ${wake.skipped.length} packs skipped`))
    .catch((e) => console.error('[AgentWake] sync at boot failed; wake-ups may be stale:', e.message));
  // Runs that finished while this server was down (an agent's ASK, the Chief note).
  fleetApi.drainRunOutbox()
    .then((r) => { if (r.delivered || r.stranded.length) console.log(`[RunOutbox] boot: ${r.delivered} waiting run report(s) handed on, ${r.stranded.length} stranded as .claimed (not retried)`); })
    .catch((e) => console.error('[RunOutbox] drain at boot failed; the run reports are still on disk:', e.message));
  progressWatchdog.start();

  // Auto-start managed services flagged autoStart:true in CONFIG/commands.json.
  // Fire-and-forget: fail-soft per service (autoStartCommands isolates each) so
  // a bad .bat cannot delay or crash boot. Spawns are detached and survive.
  try {
    const commandsPath = path.join(CONFIG_DIR, 'commands.json');
    const parsed = JSON.parse(fs.readFileSync(commandsPath, 'utf8'));
    const commands = Array.isArray(parsed) ? parsed : [];
    if (commands.some((c) => c.autoStart === true)) {
      autoStartCommands({ commands, runner: new CommandRunner(CONFIG_DIR) })
        .catch((e) => console.warn('[Commands] auto-start pass failed:', e.message));
    }
  } catch (e) {
    console.warn('[Commands] auto-start skipped (commands.json unreadable):', e.message);
  }

  // Register any per-workspace schedules regardless of global scheduler flag
  loadAllWorkspaceSchedules(wsManager, scheduler, threadManager);

  // Auto-start calendar sync if config says enabled
  const calConfig = calendarService.getConfig();
  if (calConfig.autoSyncEnabled) {
    const intervalMs = (calConfig.defaultSyncIntervalMinutes || 15) * 60 * 1000;
    calendarService.startAutoSync(intervalMs);
  }

  // The app map every agent is given (MEMORY/APP-MAP.md): regenerated once per start,
  // off the boot path; a failure is logged and leaves the old map (lib/app-map-refresh.js).
  refreshAppMap({ dataRoot: PROJECT_ROOT });

  // Home "Today": first tick (a missed morning is read now), then once a minute.
  homeService.start().catch((err) => console.error('[home] start failed:', err.message));
  // TODO.md is edited by agents and by hand too. A stat poll, not a watcher on
  // MEMORY/ (one OS handle per entry there -- see the 2026-09-17 incident); it
  // survives the atomic rename every writer does.
  let todoTimer = null;
  fs.watchFile(path.join(MEMORY_DIR, 'TODO.md'), { interval: 1000 }, (cur, prev) => {
    if (cur.mtimeMs === prev.mtimeMs) return;
    clearTimeout(todoTimer);
    todoTimer = setTimeout(() => {
      homeService.todosChanged().catch((err) => console.error('[home] todos re-read failed:', err.message));
    }, 500);
  });
});

// Global error handlers. Forensics first (the crash log survives a closed
// console), then EXIT on a truly fatal uncaughtException so the
// run_dashboard.bat restart loop brings up a clean process -- an
// uncaughtException leaves V8 in an undefined state and continuing risks
// silent corruption (Node docs). A rejected promise does NOT corrupt global
// state the same way, so we log it and keep serving.
process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception:', err);
  logFatal('uncaughtException', err, PROJECT_ROOT);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Rejection:', reason);
  logFatal('unhandledRejection', reason, PROJECT_ROOT);
});

// Graceful shutdown

function recoverStuckTasks() {
  const allTasks = scanTasks(TASKS_DIR, CONFIG_DIR);
  const locksDir = path.join(MEMORY_DIR, 'locks');
  let recovered = 0;

  for (const task of allTasks) {
    if (task.status !== 'In Progress') continue;

    const lockPath = path.join(locksDir, path.basename(task.filePath) + '.lock');
    let isOrphaned = true;

    if (fs.existsSync(lockPath)) {
      try {
        const [pidStr] = fs.readFileSync(lockPath, 'utf8').trim().split(':');
        if (isProcessAlive(parseInt(pidStr))) {
          isOrphaned = false;
        } else {
          try { fs.unlinkSync(lockPath); } catch {}
        }
      } catch {
        try { fs.unlinkSync(lockPath); } catch {}
      }
    }

    if (isOrphaned) {
      const taskPath = task.filePath;
      // The supervisor's rule: an agent wake-up is never re-pended (a sweep would run it).
      const content = recoveredStuckContent(fs.readFileSync(taskPath, 'utf8'), new Date().toISOString());
      atomicWrite(taskPath, content);
      console.log(`[Recovery] Stuck task ${task.name} -> ${parseTaskField(content, 'Status')}`);
      recovered++;
    }
  }

  if (recovered > 0) {
    console.log(`[Recovery] Recovered ${recovered} stuck task(s)`);
  } else {
    console.log('[Recovery] No stuck tasks found');
  }
}

async function shutdown() {
  console.log('\nShutting down...');
  if (httpsServer) httpsServer.close();
  try { telegramAsks?.stop(); } catch (e) { console.warn('[Shutdown] telegramAsks.stop:', e.message); }
  try { telegram.stop(); } catch (e) { console.warn('[Shutdown] telegram.stop:', e.message); }
  try { whatsapp.stop(); } catch (e) { console.warn('[Shutdown] whatsapp.stop:', e.message); }
  try { scheduler.stop(); } catch (e) { console.warn('[Shutdown] scheduler.stop:', e.message); }
  for (const taskName of getAllProcessNames()) {
    console.log(`[Shutdown] Killing: ${taskName}`);
    killProcess(taskName);
  }
  // Disconnects from the terminal host; the shells keep running for the next boot to adopt.
  try { await terminalSessionManager.shutdownAll(); } catch (e) { console.warn('[Shutdown] terminalSessionManager:', e.message); }
  cleanupAllBrowserSessions(console.log).catch(() => {});

  // Newly-wired cleanups (idle-CPU investigation 2026-05-01). Each method
  // already exists in the codebase; without these calls, watchers/timers/
  // worker pools accumulated across dashboard restarts.
  try { clearInterval(_browserCleanupInterval); } catch {}
  try { clearInterval(_downloadsSweepInterval); } catch {}
  try { _capturesScheduler.stop(); } catch {}
  try { clearInterval(_capturesLivenessInterval); } catch {}
  try { clearInterval(_capturesRetentionInterval); } catch {}
  try { clearInterval(_capturesTranscribeInterval); } catch {}
  try { await _capturesPools.current()?.shutdown(); } catch {}
  try { clearInterval(_eventLoopInterval); } catch {}
  try { await _stallWatchdog.stop(); } catch {}
  try { await shutdownSharedMemoryIndex(); } catch (e) { console.warn('[Shutdown] memoryIndex:', e.message); }
  try { voiceConfigCache.close(); } catch (e) { console.warn('[Shutdown] voiceConfigCache:', e.message); }
  try { ttsService.shutdown(); } catch (e) { console.warn('[Shutdown] ttsService:', e.message); }
  try { turnService.shutdown(); } catch (e) { console.warn('[Shutdown] turnService:', e.message); }
  try { deskDictation.stop(); } catch (e) { console.warn('[Shutdown] deskDictation:', e.message); }
  try { sttService.shutdown(); } catch (e) { console.warn('[Shutdown] sttService:', e.message); }
  try { await taskWatcher.close(); } catch (e) { console.warn('[Shutdown] taskWatcher:', e.message); }
  try { triggerDaemon.stop(); } catch (e) { console.warn('[Shutdown] triggerDaemon:', e.message); }
  try { progressWatchdog.stop(); } catch (e) { console.warn('[Shutdown] progressWatchdog:', e.message); }
  try { await chatActivityMarks.flush(); } catch (e) { console.warn('[Shutdown] chatActivityMarks:', e.message); }
  try { chatTitler.stop(); } catch (e) { console.warn('[Shutdown] chatTitler:', e.message); }

  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
  // Force exit after 5s if graceful close hangs
  setTimeout(() => process.exit(1), 5000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
