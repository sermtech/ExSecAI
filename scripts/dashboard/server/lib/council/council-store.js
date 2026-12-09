/**
 * council-store.js -- pure fs CRUD + legacy migration for councils.
 * One council per folder under COUNCILS/<folder>/:
 *   council.json   -- definition + status/verdict (no messages)
 *   messages.jsonl -- one finalized message per line
 * The id is the stable key; folder is the slug. resolveFolder maps id -> folder.
 */
import fs from 'fs';
import path from 'path';
import { AGENT_HARNESSES } from '../../../../core/agent-harness.js';

const VALID_TOOLS = ['none', 'read-only', 'full'];
const VALID_CONTEXTS = ['none', 'standard', 'full'];
const VALID_WORKFLOWS = ['full', 'quick', 'debate-to-consensus', 'fanout'];
// A seat's harness. 'claude' is the historical council spelling; 'claude-code'
// is the workspace-agent spelling the council-level field writes. BOTH are
// stored verbatim and both reach the same claude branch at session build time --
// a stored seat value is NEVER rewritten.
const VALID_SEAT_BACKENDS = [...AGENT_HARNESSES, 'claude'];
// The council-level harness mirrors the workspace agent schema (agent-store.js).
// null is the one addition: it means INHERIT (fall through to 'pi').
const VALID_COUNCIL_BACKENDS = AGENT_HARNESSES;

function rand(n = 9) { return Math.random().toString(36).slice(2, 2 + n); }
function nowIso() { return new Date().toISOString(); }
function councilsRoot(projectRoot) { return path.join(projectRoot, 'COUNCILS'); }
function dirOf(projectRoot, folder) { return path.join(councilsRoot(projectRoot), folder); }

function slugify(name) {
  return String(name || 'council').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'council';
}

/**
 * A model spec, or null for "inherit the next tier down".
 *
 * Blank in any form becomes null. See the note at the seat's `model` field: an
 * empty string is the one value the client mirror and the server resolver read
 * differently, so it is never allowed onto disk.
 * @param {unknown} spec
 * @returns {string|null}
 */
function normalizeModelSpec(spec) {
  if (typeof spec !== 'string') return spec ?? null;
  const trimmed = spec.trim();
  return trimmed ? trimmed : null;
}

/**
 * Normalize one panel seat to the full schema with sane defaults.
 * @param {object} seat
 * @param {number} i index (for default id/label)
 */
export function normalizeSeat(seat = {}, i = 0) {
  const label = (seat.label && String(seat.label).trim()) || `Seat ${i + 1}`;
  return {
    id: seat.id || `seat-${i}-${rand(5)}`,
    label,
    persona: (seat.persona && String(seat.persona)) || `You are ${label}.`,
    instructions: seat.instructions ? String(seat.instructions) : '',
    // null = inherit the council-level harness. An ABSENT backend still defaults
    // to 'pi' (the historical seat default), so every council already on disk
    // keeps behaving exactly as before.
    backend: seat.backend === null ? null : (VALID_SEAT_BACKENDS.includes(seat.backend) ? seat.backend : 'pi'),
    // null = inherit the council-level model (then the dashboard/SDK defaults).
    // An EMPTY STRING is normalized away rather than stored, because it is the
    // one value the two implementations of this cascade read differently: the
    // client mirror tests truthiness and falls through to the council, while
    // resolveModel uses `seat?.model ?? council?.model` -- '' is not nullish, so
    // it wins the ??, fails the `if (spec)` below it, and SKIPS the council tier
    // for the settings default. The dashboard would then name a model the run
    // does not use. No empty string is ever a valid model spec.
    model: normalizeModelSpec(seat.model),
    tools: VALID_TOOLS.includes(seat.tools) ? seat.tools : 'none',
    context: VALID_CONTEXTS.includes(seat.context) ? seat.context : 'none',
    skills: Array.isArray(seat.skills) ? seat.skills.map((s) => String(s).trim()).filter(Boolean) : [],
    canEnd: seat.canEnd !== false,
    temperature: typeof seat.temperature === 'number' ? seat.temperature : 0.7,
  };
}

function normalizeCouncil(input = {}) {
  const name = input.name || 'Untitled council';
  const panel = Array.isArray(input.panel) ? input.panel.map((s, i) => normalizeSeat(s, i)) : [];
  return {
    id: input.id || `council_${rand(13)}`,
    name,
    question: (input.question && String(input.question)) || name,
    brief: input.brief != null ? String(input.brief) : null,
    panel,
    // Council-level harness/model cascade tier. Both default to null = INHERIT:
    // a seat with its own value always wins, a seat with null follows these, and
    // these falling through land on 'pi' / the dashboard default model.
    backend: VALID_COUNCIL_BACKENDS.includes(input.backend) ? input.backend : null,
    model: normalizeModelSpec(input.model),
    workflow: VALID_WORKFLOWS.includes(input.workflow) ? input.workflow : 'full',
    rounds: Number.isFinite(input.rounds) && input.rounds > 0 ? input.rounds : 3,
    defaultMode: input.defaultMode || 'transcript',
    status: input.status || 'idle',
    currentRound: input.currentRound || 0,
    createdAt: input.createdAt || nowIso(),
    verdict: input.verdict ?? null,
    schedule: input.schedule ?? null,
    // Accumulated per-run usage/cost ({ total, perSeat }) from the engine. Passed
    // through so saveCouncil persists it; null until the first billable turn.
    cost: input.cost ?? null,
    // Ledger watermark ({ input, output, totalUsd }): the slice of cost already
    // logged to daily budget + stats. Continued runs log only the delta above it.
    costLogged: input.costLogged ?? null,
    // OPTIONAL workspace attachment. null = no workspace, which is the ONLY
    // shape most councils have (a career decision has no directory). When set,
    // seat tools root there and the workspace context.md rides the brief.
    workspaceDir: input.workspaceDir ? String(input.workspaceDir) : null,
  };
}

/**
 * Persisted shape -- strips runtime-only fields (folder, messages).
 * An UNATTACHED council drops workspaceDir entirely, so its council.json is
 * byte-identical to what shipped before workspace attachment existed.
 */
function persistShape(c) {
  const { folder, messages, ...rest } = c;
  if (rest.workspaceDir == null) delete rest.workspaceDir;
  return rest;
}

function writeCouncilJson(dir, council) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'council.json'), JSON.stringify(persistShape(council), null, 2));
}

/**
 * Create a council on disk under a fresh slug folder.
 * @returns {object} council with .folder and .messages
 */
export function createCouncil(projectRoot, opts = {}) {
  const council = normalizeCouncil(opts);
  const base = slugify(council.name);
  let folder = base;
  for (let n = 2; fs.existsSync(dirOf(projectRoot, folder)); n++) folder = `${base}-${n}`;
  writeCouncilJson(dirOf(projectRoot, folder), council);
  council.folder = folder;
  council.messages = [];
  return council;
}

/**
 * Load a council by folder, migrating a legacy (topology) council in place.
 * @returns {object|null} council with .folder + .messages, or null if absent
 */
export function loadCouncil(projectRoot, folder) {
  const dir = dirOf(projectRoot, folder);
  const file = path.join(dir, 'council.json');
  if (!fs.existsSync(file)) return null;
  let raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(raw.panel)) {
    // Non-destructive migration: back up the original definition and rewrite
    // council.json in the new schema. Legacy sidecars (council-events.jsonl =
    // the old transcript, council-state.json, council.log, council-layout.json)
    // are LEFT IN PLACE -- the new engine ignores them, and keeping them means
    // a legacy council's prior discussion is never destroyed.
    fs.copyFileSync(file, path.join(dir, 'council.json.legacy'));
    raw = migrateLegacyCouncil(raw, dir);
    writeCouncilJson(dir, raw);
  }
  const council = normalizeCouncil(raw);
  council.folder = folder;
  council.messages = readMessages(projectRoot, folder);
  return council;
}

/** Persist a council's definition (status/verdict/etc); never touches messages.jsonl. */
export function saveCouncil(projectRoot, folder, council) {
  writeCouncilJson(dirOf(projectRoot, folder), normalizeCouncil(council));
}

/**
 * Map a legacy topology council to the new schema. Idempotent: a council that
 * already has a panel array is returned unchanged. Reads brief.md from `dir`.
 */
export function migrateLegacyCouncil(raw, dir) {
  if (raw && Array.isArray(raw.panel)) return raw;
  const nodes = (raw.topology && Array.isArray(raw.topology.nodes)) ? raw.topology.nodes : [];
  const panel = nodes.map((n, i) => normalizeSeat({
    id: n.id,
    label: n.label,
    persona: n.personaOverride || n.persona,
    instructions: n.instructions || '',
    backend: 'pi',
    model: n.model ?? null,
    tools: VALID_TOOLS.includes(n.capabilities) ? n.capabilities : 'none',
    temperature: typeof n.temperature === 'number' ? n.temperature : 0.7,
  }, i));
  let brief = raw.brief != null ? raw.brief : null;
  if (brief == null && raw.briefPath) {
    try { brief = fs.readFileSync(path.join(dir, raw.briefPath), 'utf8'); } catch { brief = null; }
  }
  return normalizeCouncil({
    id: raw.id,
    name: raw.name,
    question: raw.topic || raw.name,
    brief,
    panel,
    workflow: 'full',
    rounds: raw.communication?.maxRounds || 3,
    defaultMode: 'transcript',
    createdAt: raw.createdAt,
  });
}

/** Append a finalized message to messages.jsonl; returns it with id + ts. */
export function appendMessage(projectRoot, folder, msg) {
  const dir = dirOf(projectRoot, folder);
  fs.mkdirSync(dir, { recursive: true });
  const full = {
    id: msg.id || `msg-${msg.round ?? 0}-${rand(7)}`,
    speaker: msg.speaker,
    label: msg.label,
    round: msg.round ?? 0,
    content: msg.content ?? '',
    ts: msg.ts || nowIso(),
  };
  fs.appendFileSync(path.join(dir, 'messages.jsonl'), JSON.stringify(full) + '\n');
  return full;
}

/** Remove the finalized transcript (messages.jsonl). No-op when already absent. */
export function clearMessages(projectRoot, folder) {
  fs.rmSync(path.join(dirOf(projectRoot, folder), 'messages.jsonl'), { force: true });
}

/** Read all finalized messages (in order). */
export function readMessages(projectRoot, folder) {
  const file = path.join(dirOf(projectRoot, folder), 'messages.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

/** Summaries for the list view. Does not migrate (cheap). */
export function listCouncils(projectRoot) {
  const root = councilsRoot(projectRoot);
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const folder of fs.readdirSync(root)) {
    const file = path.join(root, folder, 'council.json');
    if (!fs.existsSync(file)) continue;
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    out.push(councilSummary(raw, folder, readMessages(projectRoot, folder).length));
  }
  out.sort(byNewestCouncil);
  return out;
}

/** One list row: shared by listCouncils and listCouncilsAsync. */
function councilSummary(raw, folder, messageCount) {
  const panel = Array.isArray(raw.panel) ? raw.panel : (raw.topology?.nodes || []);
  return {
    id: raw.id,
    folder,
    name: raw.name,
    question: raw.question || raw.topic || raw.name,
    status: raw.status || 'idle',
    currentRound: raw.currentRound || 0,
    rounds: raw.rounds || raw.communication?.maxRounds || 3,
    workflow: raw.workflow || 'full',
    defaultMode: raw.defaultMode || 'transcript',
    panelCount: panel.length,
    messageCount,
    createdAt: raw.createdAt || null,
    schedule: raw.schedule ?? null,
    // null for every council with no workspace; the workspace drawer filters on it.
    workspaceDir: raw.workspaceDir ?? null,
  };
}

const byNewestCouncil = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));

/**
 * `listCouncils` without a synchronous filesystem call: the identical list
 * (test/council-list-async.test.js), for the `councils` topic and GET /api/councils.
 * The sync listing stalled the event loop 13.2 s under disk contention
 * (2026-10-07). A malformed messages line still fails the listing, as there.
 */
export async function listCouncilsAsync(projectRoot) {
  const root = councilsRoot(projectRoot);
  let folders;
  try {
    folders = await fs.promises.readdir(root);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const readOrNull = async (file) => {
    try {
      return await fs.promises.readFile(file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    }
  };
  const rows = await Promise.all(folders.map(async (folder) => {
    const text = await readOrNull(path.join(root, folder, 'council.json'));
    if (text === null) return null;
    let raw;
    try { raw = JSON.parse(text); } catch { return null; }
    const messages = await readOrNull(path.join(dirOf(projectRoot, folder), 'messages.jsonl'));
    // readMessages' rule: every non-empty line must parse.
    const messageCount = messages === null ? 0 : messages.split('\n').filter(Boolean).map((l) => JSON.parse(l)).length;
    return councilSummary(raw, folder, messageCount);
  }));
  return rows.filter(Boolean).sort(byNewestCouncil);
}

/** Resolve a council id to its folder, or null. */
export function resolveFolder(projectRoot, id) {
  const root = councilsRoot(projectRoot);
  if (!fs.existsSync(root)) return null;
  for (const folder of fs.readdirSync(root)) {
    const file = path.join(root, folder, 'council.json');
    if (!fs.existsSync(file)) continue;
    try { if (JSON.parse(fs.readFileSync(file, 'utf8')).id === id) return folder; } catch { /* skip */ }
  }
  return null;
}

/** Delete a council folder and everything in it. */
export function deleteCouncil(projectRoot, folder) {
  fs.rmSync(dirOf(projectRoot, folder), { recursive: true, force: true });
}
