/**
 * automation-run-stream.js -- the `automation-run:<name>` hub topic: where the
 * newest run of one automation is RIGHT NOW, for a canvas that follows it live.
 *
 * (docs/plans/2026-09-29-automation-canvas-n8n-pass.md, slice A.)
 *
 * WHY A FILE WATCH AND NOT A CALLBACK. The executor writes `run-record.json`
 * before each body starts and on every settle, and `node-outputs.json` on every
 * ending, both atomically (tmp file + rename), in WHICHEVER process runs it: the
 * dashboard, a scheduler-spawned supervisor, or a preview child. The files are the
 * one channel all three share, so watching them feeds live runs and previews
 * alike with no second writer.
 *
 * A SNAPSHOT, like every hub topic -- the full state each time, never a delta:
 *
 *   { name, runId, source: 'live'|'preview'|null,
 *     status: 'idle'|'running'|'halted'|'complete'|'failed'|null,
 *     startedAt, updatedAt,
 *     nodes: { [nodeKey]: { status, startedAt, completedAt, items: number|null, error: string|null,
 *                          pinned: boolean } },     // pinned: output came from a pin, body not run
 *     edges: { [edgeKey]: 'fired'|'dead' } }          // absent = still pending
 *
 * No output VALUES ride the topic, only `items`, so a frame stays small and a
 * 2 MB email body is never pushed to every open tab. The values are one GET
 * (`/runs/:runId`) away, which the client makes once when the run ends.
 *
 * `nodeKey` is `run-record.ts#nodeKey`; `edgeKey` is `node-outputs.ts#edgeRunKey`.
 * A name that is well formed but has no runs answers the same shape with nulls
 * and empty maps -- "nothing running" is a state, not an error. A malformed name
 * throws, so the hub reports it against that topic.
 */
import fs from 'fs';
import path from 'path';

import {
  assertAutomationName,
  resolveAutomationPreviewsDir,
  resolveAutomationRunsDir,
} from '../../../core/automation-paths.js';

/** Runs whose records are read per tick: the newest few, never the whole history. */
const CANDIDATES = 8;
/**
 * A record still saying `running` this long after its last write is presumed dead
 * (a crashed process cannot settle it). It stops WINNING the choice of which run
 * to follow; it is still reported as recorded if it is the newest, because the
 * server cannot see whether a foreign process is alive.
 */
export const STALE_RUNNING_MS = 30 * 60_000;

const RECORD = 'run-record.json';
const OUTPUTS = 'node-outputs.json';

/** Empty snapshot for a name with no runs. */
function idle(name) {
  return { name, runId: null, source: null, status: null, startedAt: null, updatedAt: null, nodes: {}, edges: {} };
}

/** Parsed JSON, or null when the file is missing or caught mid-rewrite. */
function readJsonOrNull(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** `{dir, source, mtimeMs}` for each run folder under `root` that holds a record. */
function runFolders(root, source) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    try {
      found.push({ dir, source, mtimeMs: fs.statSync(path.join(dir, RECORD)).mtimeMs });
    } catch { /* no record (yet): not a run */ }
  }
  return found;
}

/**
 * Which recorded run to follow: a fresh `running` one wins, else the latest start.
 * Exported for the unit test; takes plain records so it needs no filesystem.
 *
 * @param {Array<{record: object}>} candidates
 * @param {number} nowMs
 */
export function chooseRun(candidates, nowMs = Date.now()) {
  const startedOf = (c) => String(c.record.startedAt ?? c.record.updatedAt ?? '');
  const newestFirst = (a, b) => startedOf(b).localeCompare(startedOf(a));
  const fresh = candidates.filter((c) => {
    if (c.record.status !== 'running') return false;
    const wrote = Date.parse(c.record.updatedAt ?? c.record.startedAt ?? '');
    return Number.isFinite(wrote) && nowMs - wrote <= STALE_RUNNING_MS;
  });
  return [...(fresh.length > 0 ? fresh : candidates)].sort(newestFirst)[0] ?? null;
}

/** The message of a snapshotted Error (`node-outputs.ts`), else null. */
function errorOf(entry) {
  const out = entry?.output;
  if (entry?.outcome === 'failed' && out && typeof out === 'object' && typeof out.message === 'string') return out.message;
  return null;
}

/** When this process loaded: a preview record last written before it, with no job, has no owner left. */
const BOOTED_AT_MS = Date.now();

/**
 * Is this candidate a preview whose process is no longer running it? Returns the
 * status and reason to report instead of `running`, or null.
 *
 * Three cases, decided from what the server can KNOW:
 *   - the dashboard's job for THIS run is still running: alive, not accused.
 *   - the job for this run ended (Stop, exit): halted when stopped, else failed.
 *   - NO job for this run (server restarted, page reloaded, child orphaned): the
 *     record is presumed dead only when it was last written BEFORE this process
 *     booted. A record written after boot might belong to a preview started from a
 *     terminal, which the server cannot see and must not call dead.
 *
 * A stop the service settled itself is already terminal on disk and never gets here.
 */
function abandonment({ record, source }, job, bootedAtMs) {
  if (source !== 'preview' || record.status !== 'running') return null;
  if (job && job.runId === record.runId) {
    if (job.state === 'running') return null;
    return job.state === 'stopped'
      ? { status: 'halted', why: 'preview stopped' }
      : { status: 'failed', why: 'preview process ended' };
  }
  const wrote = Date.parse(record.updatedAt ?? record.startedAt ?? '');
  return Number.isFinite(wrote) && wrote < bootedAtMs ? { status: 'halted', why: 'preview process is gone' } : null;
}

/**
 * @param {string} dataRoot
 * @param {string} name
 * @param {{previewJob?: (name: string) => ({runId: string, state: string} | null), bootedAtMs?: number, nowMs?: number}} [jobs]
 *   The dashboard's own preview jobs, plus (test seams) the boot time and the clock.
 *   A preview whose process is gone but whose record still says `running` is
 *   reported halted/failed instead -- see `abandonment`.
 */
export function computeRunSnapshot(dataRoot, name, jobs = {}) {
  assertAutomationName(name);
  const folders = [
    ...runFolders(resolveAutomationPreviewsDir(dataRoot, name), 'preview'),
    ...runFolders(resolveAutomationRunsDir(dataRoot, name), 'live'),
  ]
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, CANDIDATES);

  const job = jobs.previewJob?.(name) ?? null;
  const bootedAtMs = jobs.bootedAtMs ?? BOOTED_AT_MS;
  const candidates = [];
  for (const folder of folders) {
    const record = readJsonOrNull(path.join(folder.dir, RECORD));
    if (!record || typeof record !== 'object' || !record.nodes) continue;
    const gone = abandonment({ record, source: folder.source }, job, bootedAtMs);
    candidates.push({ ...folder, record, gone });
  }
  // A dead run must not out-rank a newer one by still SAYING `running`.
  const chosen = chooseRun(
    candidates.map((c) => (c.gone ? { ...c, record: { ...c.record, status: c.gone.status } } : c)),
    jobs.nowMs ?? Date.now(),
  );
  if (!chosen) return idle(name);

  const { record, dir, source, gone } = chosen;
  const outputs = readJsonOrNull(path.join(dir, OUTPUTS));
  // A rewrite of the outputs for ANOTHER run in this folder cannot happen (one
  // folder, one run), but a stale file from a re-used folder must not be trusted.
  const own = outputs && outputs.runId === record.runId ? outputs : null;

  const nodes = {};
  for (const [key, node] of Object.entries(record.nodes)) {
    const entry = own?.nodes?.[key];
    const abandoned = gone && node.status === 'running';
    nodes[key] = {
      status: abandoned ? 'failed' : node.status,
      startedAt: node.startedAt ?? null,
      completedAt: node.completedAt ?? null,
      items: typeof entry?.items === 'number' ? entry.items : null,
      error: abandoned ? gone.why : errorOf(entry),
      // The output came from a pin (`node-outputs.json` `pinned`), not from the node's body.
      pinned: entry?.pinned === true,
    };
  }

  return {
    name,
    runId: record.runId,
    source,
    status: record.status,
    startedAt: record.startedAt ?? null,
    updatedAt: record.updatedAt ?? null,
    nodes,
    edges: own?.edges && typeof own.edges === 'object' ? own.edges : {},
  };
}

/**
 * The directories to watch, CREATED if missing. chokidar does not notice a watched
 * path that appears later when its parent is missing too (measured: `.previews/`
 * does not exist until the first preview ever, and the writes under it produced no
 * event at all), so the canvas would follow nothing. Creating them is harmless:
 * `.previews/` is dot-prefixed and out of every list, and `runs/` is made only when
 * the split folder already exists, because creating `AUTOMATIONS/<name>/` for a
 * MODULE automation would make it exist in both forms, which the loader refuses.
 */
function watchDirs(dataRoot, name) {
  const previews = resolveAutomationPreviewsDir(dataRoot, name);
  fs.mkdirSync(previews, { recursive: true });
  const runs = resolveAutomationRunsDir(dataRoot, name);
  if (!fs.existsSync(path.dirname(runs))) return [previews];
  fs.mkdirSync(runs, { recursive: true });
  return [previews, runs];
}

/**
 * The hub descriptor. Two directories are watched (previews and live runs), the
 * atomic-write temp file and a run's `work/` tree are ignored (an agent can write
 * thousands of files there, and none of them change the snapshot), and
 * `awaitWriteFinish` is off: rename is atomic, so the stability wait the default
 * adds (~0.5 s) buys nothing here and is the difference between a node turning
 * green promptly and a beat late.
 *
 * `svc.jobEvents` (an EventEmitter) fires when a preview job ends or is stopped,
 * which writes no file, so the canvas would otherwise keep showing `running`.
 *
 * @param {import('./automation-service.js').AutomationService} svc
 * @param {string} dataRoot
 */
export function runStreamDescriptor(svc, dataRoot) {
  return {
    name: 'automation-run',
    compute: (name) => computeRunSnapshot(dataRoot, String(name ?? ''), svc),
    watch: (name) => watchDirs(dataRoot, String(name ?? '')),
    ignored: (name) => {
      const roots = [
        resolveAutomationPreviewsDir(dataRoot, String(name ?? '')),
        resolveAutomationRunsDir(dataRoot, String(name ?? '')),
      ];
      return (p) => {
        if (p.endsWith('.tmp')) return true;
        return roots.some((root) => {
          const rel = path.relative(root, p);
          return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) && rel.split(path.sep).includes('work');
        });
      };
    },
    emitters: () => [{ emitter: svc.jobEvents, event: 'preview-job' }],
    awaitWriteFinish: false,
    debounceMs: 100,
  };
}
