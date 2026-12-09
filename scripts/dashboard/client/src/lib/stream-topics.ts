/**
 * The topic names the server's StreamHub registers (see
 * scripts/dashboard/server/lib/stream-hub.js and the routes that register
 * descriptors). Named here once so a hook cannot invent a topic the server
 * would answer with a 400.
 *
 * A parameterised topic is "<name>:<param>"; the server splits on the FIRST
 * colon only.
 */
export const STREAM_TOPICS = {
  tasks: 'tasks',
  schedule: 'schedule',
  schedulerStatus: 'scheduler-status',
  commands: 'commands',
  ralphLoops: 'ralph-loops',
  ralphLoopsGrouped: 'ralph-loops-grouped',
  ralphLoopState: 'ralph-loop-state',
  councils: 'councils',
  /** Every room of agents (ROOMS/), newest first: the side panel's ROOMS group. */
  rooms: 'rooms',
  /** ONE room with its messages, outcome and seat colours; always parameterised, see roomTopic. */
  room: 'room',
  /** Every automation in the data root, in either form. */
  automations: 'automations',
  /** ONE automation's graph. Watches its own file, so editing graph.json in an
   *  editor moves the canvas -- which is the point of the wiring being data. */
  automationGraph: 'automation-graph',
  /** The newest run of one automation, live or preview: per-node status, item counts, fired edges. */
  automationRun: 'automation-run',
  captures: 'captures',
  /** The voice config, pushed because `wake.listener` names the ONE device that
   *  listens: the device that loses the lease is not the one that clicked. */
  voice: 'voice',
  /** The rendered voice-cue manifest, pushed after every server-side write. A page
   *  caches it forever, but a voice or speed change deletes the files it names. */
  voiceCues: 'voice-cues',
  /** Which workspaces have something WORKING right now (live chat turn, running
   *  threads, or a merge). Pushed rather than polled because the whole point is
   *  seeing a workspace start working while you are looking at a different one. */
  workspaceActivity: 'workspace-activity',
  /** Which agent CHATS are running / queued / errored / unread, keyed
   *  `<workspaceId>/<chatId>` (the General project is workspaceId 'general').
   *  Idle chats are absent. In-memory server state: no REST twin. */
  chatActivity: 'chat-activity',
  /** Every project terminal's status from its shell markers, keyed by terminal id
   *  (`{ terminals: { [id]: TerminalActivity } }`). In-memory server state. */
  terminalActivity: 'terminal-activity',
  /** A chat capability's live job card; always parameterised, see capabilityJobTopic. */
  capabilityJob: 'capability-job',
  /** `{ buildId }` of the client bundle the server serves now; a tab running another
   *  one is out of date (lib/build-id.ts). Pushed again on every rebuild. */
  build: 'build',
  /** The desk dictation helper's live status (`DeskStatus`), pushed so the page can
   *  stop every speaking surface the moment a hotkey held in some other app starts
   *  `recording` (hooks/useDeskDictationStream.ts). In-memory server state. */
  deskDictation: 'desk-dictation',
  /** Desk transcripts bound for a dashboard composer (`{pending: DeskDelivery[]}`).
   *  Every tab sees each one; the first to claim it inserts it
   *  (hooks/useDeskDeliveryStream.ts). In-memory server state. */
  deskDelivery: 'desk-delivery',
  /** Home "Today": the whole `HomeSnapshot` (lib/types/home.ts), pushed on every
   *  source change -- the Google read, weather, TODO.md -- and while a refresh runs. */
  home: 'home',
} as const;

/** Task list, optionally filtered to one project. */
export const tasksTopic = (project?: string) =>
  (project ? `${STREAM_TOPICS.tasks}:${project}` : STREAM_TOPICS.tasks);

/** One room (`room:<slug>`): messages and outcome, pushed as agents reply. */
export const roomTopic = (slug: string) => `${STREAM_TOPICS.room}:${slug}`;

/** Combined live state (loop + evolve + goal + progress) for one ralph loop. */
export const ralphLoopStateTopic = (id: string) => `${STREAM_TOPICS.ralphLoopState}:${id}`;

/** One automation's compiled graph, by name. */
export const automationGraphTopic = (name: string) => `${STREAM_TOPICS.automationGraph}:${name}`;

/** One automation's newest run (status, item counts, fired/dead edges), by name. */
export const automationRunTopic = (name: string) => `${STREAM_TOPICS.automationRun}:${name}`;

/** ONE hub topic for every chat capability job (docs/plans/2026-09-28-chat-capabilities.md
 *  6.6): param `<capability>/<id>`, e.g. `capability-job:council/c-123`. */
export const capabilityJobTopic = (capability: string, id: string) =>
  `${STREAM_TOPICS.capabilityJob}:${capability}/${id}`;
