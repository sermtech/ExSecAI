import fs from 'fs';
import path from 'path';
import { parseTaskField, parseHeaderField, extractTitle, extractBody } from './parse-task.js';
import { computeNextRun } from './schedule-parser.js';

// Read-side prompt utilities, shared by the prompts API route and the chat
// bootstrap catalog. Lifted out of routes/content/prompts.js so non-route code
// (agent bootstrap) can reuse them without a route->lib import inversion.

export function extractVariables(text) {
  const matches = text.match(/\{\{\s*(\w+)\s*\}\}/g) || [];
  const vars = matches.map(m => m.replace(/\{\{\s*/, '').replace(/\s*\}\}/, ''));
  return [...new Set(vars)];
}

export function parseTags(content) {
  const tagsStr = parseTaskField(content, 'Tags');
  return tagsStr ? tagsStr.split(',').map(t => t.trim()).filter(Boolean) : [];
}

export function parsePromptFromFile(filePath, fileName, content) {
  return buildPromptEntry(fileName, content, fs.statSync(filePath));
}

// The ONE place a prompt entry's shape is defined. The sync and async readers
// differ only in how they obtain `stat`, so they cannot drift
// (test/prompt-catalog-async.test.js deep-equals them).
function buildPromptEntry(fileName, content, stat) {
  const id = parseTaskField(content, 'Prompt ID');
  if (!id) return null;

  const title = extractTitle(content) || fileName.replace(/\.md$/, '');
  const text = extractBody(content);
  const folder = parseTaskField(content, 'Folder') || 'General';
  const tags = parseTags(content);
  const description = parseTaskField(content, 'Description') || undefined;
  const schedule = parseTaskField(content, 'Schedule') || undefined;
  const workspace = parseHeaderField(content, 'Workspace') || undefined;
  const access = workspace ? parseHeaderField(content, 'Access') || undefined : undefined;
  const status = parseTaskField(content, 'Status') || undefined;
  const lastRun = parseTaskField(content, 'Last Run') || undefined;
  const lastUsedAt = parseTaskField(content, 'Last Used') || undefined;
  const nextRun = schedule ? computeNextRun(schedule, lastRun) || undefined : undefined;
  return {
    id,
    title,
    text,
    folder,
    tags,
    description,
    variables: extractVariables(text),
    schedule,
    workspace,
    access,
    status,
    lastRun,
    nextRun,
    lastUsedAt,
    createdAt: stat.birthtime.toISOString(),
    updatedAt: stat.mtime.toISOString(),
    fileName,
  };
}

export function forEachPromptFile(tasksDir, callback) {
  const promptsDir = path.join(tasksDir, 'PROMPTS');
  if (!fs.existsSync(promptsDir)) return;

  const files = fs.readdirSync(promptsDir).filter(f => f.endsWith('.md'));
  for (const fileName of files) {
    const filePath = path.join(promptsDir, fileName);
    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const stop = callback(filePath, fileName, content);
    if (stop) return;
  }
}

export function readPromptFiles(tasksDir) {
  const prompts = [];
  forEachPromptFile(tasksDir, (filePath, fileName, content) => {
    if (parseTaskField(content, 'Type') !== 'prompt') return;
    const prompt = parsePromptFromFile(filePath, fileName, content);
    if (prompt) prompts.push(prompt);
  });
  return prompts;
}

/**
 * `readPromptFiles` without a synchronous filesystem call, for GET /api/prompts
 * (the sync walk stalled the event loop 2.6-2.8 s, 2026-10-08). Same list, same
 * order; an unreadable file is skipped, a stat failure throws, as in the sync one.
 * @param {string} tasksDir
 */
export async function readPromptFilesAsync(tasksDir) {
  const promptsDir = path.join(tasksDir, 'PROMPTS');
  let names;
  try {
    names = await fs.promises.readdir(promptsDir);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const entries = await Promise.all(names.filter(f => f.endsWith('.md')).map(async (fileName) => {
    const filePath = path.join(promptsDir, fileName);
    let content;
    try {
      content = await fs.promises.readFile(filePath, 'utf8');
    } catch {
      return null;
    }
    if (parseTaskField(content, 'Type') !== 'prompt') return null;
    return buildPromptEntry(fileName, content, await fs.promises.stat(filePath));
  }));
  return entries.filter(Boolean);
}

export function findPromptFile(tasksDir, promptId) {
  let found = null;
  forEachPromptFile(tasksDir, (filePath, fileName, content) => {
    if (parseTaskField(content, 'Prompt ID') === promptId) {
      found = { filePath, content, fileName };
      return true;
    }
  });
  return found;
}

/**
 * List past runs of a prompt: date-stamped folders under
 * TASKS/PROMPTS/<file-base>_output/. Newest first. Files are name+size+mtime
 * only -- content is served separately (path-guarded route). Nested
 * subdirectories inside a date folder (e.g. yt-tmp) are ignored.
 */
// Enumeration cap: scheduled prompts accumulate history forever (no retention
// UI yet) and each file costs a blocking statSync; serving the most recent N
// runs keeps the request O(bounded) on the event loop.
const RECENT_RUNS_LIMIT = 60;

/**
 * Absolute output directory for a prompt, or null when the id is unknown.
 * The id comes from `Prompt ID` frontmatter and is looked up, never joined into
 * a path, so a caller cannot steer this outside TASKS/PROMPTS.
 *
 * @param {string} tasksDir
 * @param {string} promptId
 * @returns {string|null}
 */
export function getPromptOutputDir(tasksDir, promptId) {
  const found = findPromptFile(tasksDir, promptId);
  if (!found) return null;
  return path.join(tasksDir, 'PROMPTS', `${found.fileName.replace(/\.md$/, '')}_output`);
}

export function listPromptRuns(tasksDir, promptId) {
  const outDir = getPromptOutputDir(tasksDir, promptId);
  if (!outDir) throw new Error(`prompt not found: ${promptId}`);
  if (!fs.existsSync(outDir)) return [];
  const dates = fs.readdirSync(outDir)
    .filter((entry) => /^\d{4}-\d{2}-\d{2}$/.test(entry))
    .sort((a, b) => b.localeCompare(a))
    .slice(0, RECENT_RUNS_LIMIT);
  const runs = [];
  for (const entry of dates) {
    const dir = path.join(outDir, entry);
    // Race-tolerant: supervisor runs write/clean these dirs while the drawer
    // is open; a vanished entry is skipped, not a 500 for the whole listing
    // (mirrors forEachPromptFile's catch-and-continue above).
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
      const files = fs.readdirSync(dir)
        .map((name) => {
          try {
            const st = fs.statSync(path.join(dir, name));
            return st.isFile() ? { name, size: st.size, mtime: st.mtime.toISOString() } : null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
      runs.push({ date: entry, files });
    } catch {
      continue;
    }
  }
  return runs;
}

/**
 * Format a "recipe catalog" block for injection into the chat system prompt.
 *
 * THE GATE IS PUSHED, THE LIST IS PULLED. This block used to enumerate every
 * prompt, one line each -- 6,075 chars across 67 lines on the owner's root as
 * of 2026-09-16, and growing with every recipe he writes, paid on every single
 * chat turn. The enumeration now lives behind `app_index` (kind: 'prompt'),
 * which renders the same title/folder/description signal on demand.
 *
 * What stays here is the part that CANNOT be pulled: the instruction to look
 * before acting. A model that is never told recipes exist has no reason to ask
 * for them, so moving the whole thing to a tool would have quietly retired the
 * feature rather than slimmed it. The cost is now flat in the number of
 * prompts instead of linear.
 *
 * Returns '' when there are none -- no prompts, no gate.
 */
export function formatPromptCatalog(prompts) {
  if (!prompts || prompts.length === 0) return '';

  const folders = [...new Set(prompts.map(p => p.folder).filter(Boolean))].sort();
  const where = folders.length > 0 ? ` Folders: ${folders.join(', ')}.` : '';

  return [
    '\n--- Prompt Recipe Catalog ---',
    `The user has ${prompts.length} pre-written recipes in TASKS/PROMPTS/.${where}`,
    'Before acting on any actionable chat command, call app_index with kind "prompt"',
    'and scan the result. If a recipe matches the intent, Read its file and follow it',
    'exactly before doing anything else. If two or more plausibly match, ask the user',
    'which -- do not guess. If none match, proceed normally.',
    '--- End Prompt Recipe Catalog ---\n',
  ].join('\n');
}

// Prompt lists of the TASKS dirs a change signal is attached to (watchPromptCatalog).
// tasksDir -> { prompts, stale, version, refreshing }. A dir with no signal is never cached.
const promptCache = new Map();

async function refreshPromptCache(tasksDir, entry) {
  if (entry.refreshing) return;
  entry.refreshing = true;
  try {
    let again = true;
    while (again) {
      again = false;
      const seen = entry.version;
      try {
        const prompts = await readPromptFilesAsync(tasksDir);
        if (entry.version === seen) {
          entry.prompts = prompts;
          entry.stale = false;
        } else again = true; // changed again mid-read
      } catch (err) {
        // Stays stale: sessions read the disk until the next change refreshes it.
        console.error(`[PromptCatalog] refresh of ${tasksDir} failed: ${err.message}`);
      }
    }
  } finally {
    entry.refreshing = false;
  }
}

/**
 * Keep the chat catalog's prompt list of `tasksDir` in memory, refreshed
 * asynchronously on every 'change' of `events` (the server's task catalog).
 * Until the refresh lands the entry is stale and a session start reads the disk,
 * as before, so a block is never older than the last reported change.
 * @param {string} tasksDir
 * @param {import('node:events').EventEmitter} events
 * @returns {() => void} detach
 */
export function watchPromptCatalog(tasksDir, events) {
  const key = path.resolve(tasksDir);
  const onChange = () => {
    const entry = promptCache.get(key);
    if (!entry) return; // nothing cached yet: the first session start fills it
    entry.stale = true;
    entry.version += 1;
    refreshPromptCache(key, entry);
  };
  events.on('change', onChange);
  promptCache.set(key, null);
  return () => {
    events.off('change', onChange);
    promptCache.delete(key);
  };
}

/**
 * Build the chat catalog block from <projectRoot>/TASKS/PROMPTS.
 * Chat-only: callers append this to the chat system prompt. Read from disk per
 * session, so newly created prompts appear in the next chat -- except for a dir
 * given to `watchPromptCatalog`, whose list is served from memory once filled.
 */
export function buildPromptCatalogBlock(projectRoot) {
  const tasksDir = path.join(projectRoot || process.cwd(), 'TASKS');
  const key = path.resolve(tasksDir);
  if (!promptCache.has(key)) return formatPromptCatalog(readPromptFiles(tasksDir));
  let entry = promptCache.get(key);
  if (entry && !entry.stale) return formatPromptCatalog(entry.prompts);
  const prompts = readPromptFiles(tasksDir);
  if (!entry) {
    entry = { prompts, stale: false, version: 0, refreshing: false };
    promptCache.set(key, entry);
  } else {
    entry.prompts = prompts;
    entry.stale = false;
  }
  return formatPromptCatalog(prompts);
}
