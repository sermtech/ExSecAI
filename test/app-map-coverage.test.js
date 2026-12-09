/**
 * THE DRIFT GATE FOR app-index.js, and the reason it is this test and not
 * `gen-app-map.mjs --check`.
 *
 * Two different things can drift, and only one of them is worth blocking a
 * commit over:
 *
 *   COUNTS drift constantly and harmlessly. `chat: 1262` moves every time the
 *   owner opens a chat. A pre-commit gate on counts would fail on nearly every
 *   commit for reasons unrelated to it, and a gate that cries wolf daily gets
 *   switched off -- which is exactly how MEMORY/system-overview.md was allowed
 *   to go six months stale and wrong in five places. `--check` is for running
 *   by hand after a regeneration, not for blocking work.
 *
 *   COVERAGE drift is silent and permanent. Somebody adds a new data directory
 *   to createWorkspaceContext, app-index.js never learns about it, and the map
 *   quietly omits a whole category of thing agents are supposed to find. That
 *   is the system-overview.md failure repeating, so THAT is what this gate
 *   catches: every directory the DataContext defines must be either mapped to
 *   an app_index kind, or listed below with a reason it is not an entity an
 *   agent would look for.
 *
 * Adding a directory to createWorkspaceContext therefore forces a deliberate
 * choice here. That is the whole point -- an omission must cost something.
 */
import { test } from 'node:test';
import assert from 'node:assert';

import { createWorkspaceContext } from '../scripts/dashboard/server/lib/workspace-context.js';
import { KIND_NAMES } from '../scripts/supervisor/app-index.js';

/** DataContext key -> the app_index kind(s) that make its contents reachable. */
const DIR_TO_KIND = {
  tasksDir: ['task', 'prompt'],
  agentsDir: ['agent'],
  chatSessionsDir: ['chat'],
  ralphDir: ['ralph'],
  councilsDir: ['council'],
  automationsDir: ['automation'],
  workflowsDir: ['workflow'],
  workspacesDir: ['workspace'],
};

/**
 * Directories with NO kind, each with the reason. A reason is required: "we did
 * not get to it" is a legitimate entry, but it has to be written down, because
 * an undocumented omission is indistinguishable from an oversight.
 */
const UNMAPPED = {
  memoryDir: 'reachable through memory_search/memory_graph_query, which index the whole tree',
  roomsDeletedDir: 'the trash of deleted rooms: kept only so the owner can restore one, never something an agent looks up',
  configDir: 'configuration, not entities; settings_set is the write path',
  voiceCuesDir: 'pre-rendered audio assets, nothing an agent enumerates',
  wakeHeadsDir: 'trained wake-word model files (.onnx), nothing an agent enumerates',
  downloadsDir: 'file content, served by the downloads routes',
  uploadsDir: 'file content, attached per surface',
  whatsappStorePath: 'a SQLite file, behind the whatsapp_* tools',
  whatsappAuditPath: 'an append-only audit log, deliberately not agent-readable',
  telegramAsksPath: 'a JSON store of Telegram approval-button asks, behind the telegram_ask tools',
  homeCachePath: 'a cache of the Home page Google read and weather card, rebuilt by the next read',
  chatActivityPath: 'runtime state: the chat list unread/error marks kept across a restart, shown by the chat panel',
  bibleCacheDir: 'a cache of Bible chapters for the new-chat verse, refetched when missing',
  tasksExamplesDir: 'ships with the CODE, not user data',
  skillsDirs: 'ships with the CODE; skills are loaded by the harness, not listed here',
  // CANDIDATE KINDS -- real user-data entity stores that an agent plausibly
  // wants to find, not yet mapped. Listed so the gap is visible rather than
  // silent. Adding them is a follow-up, not a reason to fail this gate.
  liveAssistDir: 'CANDIDATE: live-assist sessions are real entities, no kind yet',
  capturesDir: 'CANDIDATE: recordings/transcripts are real entities, no kind yet',
  roomsDir: 'CANDIDATE: rooms (ROOMS/<slug>/) are real entities, read through GET /api/rooms and the room capability; no app_index kind yet',
  terminalsDir: 'runtime checkpoints (scrollback + metadata) for crash-restored terminal '
    + 'sessions, surfaced through GET /api/terminal/sessions, not an app-index entity',
  capabilitiesDir: 'chat capability cards: pending confirmations and refs to jobs that live '
    + 'in their own stores (councils, tasks, ralph...), read through GET /api/capabilities/cards/:id; '
    + 'the jobs themselves are already indexed under their own kinds',
};

/** Keys on the context that are roots or identifiers, not content directories. */
const NOT_A_DIRECTORY = new Set(['workspaceId', 'projectRoot', 'dataRoot', 'codeRoot']);

function contextDirKeys() {
  const ctx = createWorkspaceContext('/tmp/app-map-coverage-fixture');
  return Object.keys(ctx).filter(k => !NOT_A_DIRECTORY.has(k));
}

test('every DataContext directory is either mapped to a kind or documented as unmapped', () => {
  const unaccounted = contextDirKeys()
    .filter(key => !(key in DIR_TO_KIND) && !(key in UNMAPPED));

  assert.deepEqual(unaccounted, [],
    'A directory was added to createWorkspaceContext without deciding whether agents '
    + 'can find its contents. Either map it to an app_index kind in DIR_TO_KIND, or add '
    + 'it to UNMAPPED with the reason. Unaccounted: ' + unaccounted.join(', '));
});

test('every kind named in the mapping actually exists in app-index.js', () => {
  const mapped = new Set(Object.values(DIR_TO_KIND).flat());
  for (const kind of mapped) {
    assert.ok(KIND_NAMES.includes(kind),
      `DIR_TO_KIND names "${kind}", which app-index.js does not implement`);
  }
});

test('every unmapped directory carries a non-empty reason', () => {
  for (const [key, reason] of Object.entries(UNMAPPED)) {
    assert.ok(typeof reason === 'string' && reason.trim().length > 10,
      `UNMAPPED.${key} needs a real reason, got: ${JSON.stringify(reason)}`);
  }
});

test('the mapping and the unmapped list do not overlap', () => {
  const both = Object.keys(DIR_TO_KIND).filter(k => k in UNMAPPED);
  assert.deepEqual(both, [], `a directory cannot be both mapped and unmapped: ${both.join(', ')}`);
});

/**
 * Kinds that no DataContext directory points at are fine (thread is derived by
 * fanning out across workspaces, and has no directory of its own), but the set
 * should stay explainable rather than accumulating silently.
 */
test('kinds with no owning DataContext directory are the known derived ones', () => {
  const mapped = new Set(Object.values(DIR_TO_KIND).flat());
  const derived = KIND_NAMES.filter(k => !mapped.has(k));
  assert.deepEqual(derived, ['thread'],
    'a new kind appeared with no owning directory; if it is derived, add it here with a note');
});
