import fs from 'fs';
import path from 'path';
import { ensureDir, atomicWrite, readJsonFile } from '../../../core/file-ops.js';
import { readJsonl, appendJsonl } from '../../../core/jsonl.js';

const THREAD_ID_RE = /^th-[a-z0-9-]{4,64}$/;
const MODES = new Set(['local', 'worktree']);
/** Hard cap on plan tasks to prevent runaway fan-out (same limit enforced in parseFencedTasks). */
export const MAX_PLAN_TASKS = 12;
const PLAN_STYLES = new Set(['text', 'tasks']);
export const TERMINAL_STATUSES = new Set(['merged', 'done', 'failed', 'stopped']);
const TRANSITIONS = {
  draft: ['queued'],
  queued: ['planning', 'running', 'failed', 'stopped'],
  planning: ['awaiting_approval', 'failed', 'stopped'],
  awaiting_approval: ['running', 'planning', 'stopped', 'done'], // done: plan decomposed into child threads
  running: ['needs_review', 'done', 'failed', 'stopped'],
  needs_review: ['running', 'merged', 'conflict', 'done'], // done: review concluded with nothing to land (NOTHING_TO_MERGE)
  // merged/done: merge retried successfully after manual conflict resolution
  conflict: ['needs_review', 'merged', 'done', 'failed', 'stopped'],
  // running: continue revives a finished thread (CR3)
  merged: ['running'],
  done: ['running'],
  stopped: ['running'],
  failed: ['running'],
};

export function threadsDirOf(workspaceDir) {
  return path.join(workspaceDir, '.exsecai', 'threads');
}
function threadDirOf(workspaceDir, id) {
  if (!THREAD_ID_RE.test(id)) throw new Error(`Invalid thread id: ${id}`);
  return path.join(threadsDirOf(workspaceDir), id);
}
function threadJsonPath(workspaceDir, id) {
  return path.join(threadDirOf(workspaceDir, id), 'thread.json');
}
function generateId() {
  return `th-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function writeThread(workspaceDir, thread) {
  ensureDir(threadDirOf(workspaceDir, thread.id));
  atomicWrite(threadJsonPath(workspaceDir, thread.id), JSON.stringify(thread, null, 2) + '\n');
}

export function createThread(workspaceDir, {
  title, prompt, mode, model = null, agent = null, planFirst = true, source = 'user',
  parentId = null, planStyle = 'text', attemptGroup = null,
} = {}) {
  if (!prompt || !prompt.trim()) throw new Error('prompt is required');
  if (!MODES.has(mode)) throw new Error(`invalid mode: ${mode}`);
  if (!['user', 'automation', 'agent'].includes(source)) throw new Error(`invalid source: ${source}`);
  if (parentId != null && !THREAD_ID_RE.test(parentId)) throw new Error(`invalid parentId: ${parentId}`);
  if (!PLAN_STYLES.has(planStyle)) throw new Error(`invalid planStyle: ${planStyle}`);
  if (attemptGroup != null && typeof attemptGroup !== 'string') throw new Error('invalid attemptGroup: must be a string or null');
  const trimmed = prompt.trim();
  const thread = {
    id: generateId(),
    title: (title && title.trim()) || trimmed.split(/\r?\n/)[0].slice(0, 80).trim(),
    prompt: trimmed,
    mode,
    status: 'draft',
    planFirst: !!planFirst,
    source,
    model,
    agent,
    worktree: null,
    branch: null,
    baseBranch: null,
    plan: null,
    parentId,
    planStyle,
    planTasks: null,
    attemptGroup,
    createdAt: new Date().toISOString(),
    startedAt: null,
    endedAt: null,
    readAt: null,
    // Persisted after each execute turn: { summary: string, source: 'agent'|'synthesized',
    //   files: number, added: number, removed: number }
    result: null,
    // Snapshot of getThreadDiff output captured before the worktree is destroyed
    // (on merge, NOTHING_TO_MERGE, or markDone). Allows the Changes view to work
    // after the worktree is gone. Shape: { base: string|null, files: Array }.
    mergedDiff: null,
    // Accumulated Pi session usage/cost across all turns (usage-accumulator shape):
    // { input, output, cacheRead, cacheWrite, totalTokens, totalUsd, turns }. Null until first turn.
    cost: null,
    // Watermark of the cost already logged to the shared ledger (daily budget +
    // stats): { input, output, totalUsd }. Re-completions (requestChanges,
    // continue) log only the delta above this. Null until the first ledger write.
    costLogged: null,
  };
  writeThread(workspaceDir, thread);
  return thread;
}

export function readThread(workspaceDir, id) {
  const p = threadJsonPath(workspaceDir, id);
  if (!fs.existsSync(p)) return null;
  return readJsonFile(p, null);
}

export function listThreads(workspaceDir) {
  const dir = threadsDirOf(workspaceDir);
  if (!fs.existsSync(dir)) return [];
  const threads = [];
  for (const name of fs.readdirSync(dir)) {
    if (!THREAD_ID_RE.test(name)) continue;
    const t = readJsonFile(path.join(dir, name, 'thread.json'), null);
    if (t) threads.push(t);
  }
  threads.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  return threads;
}

/**
 * `listThreads` without a synchronous filesystem call: the identical list
 * (test/threads-across-workspaces-route.test.js). For GET /api/threads, which
 * reads every workspace's threads on one request (CROSS-16).
 */
export async function listThreadsAsync(workspaceDir) {
  let names;
  try {
    names = await fs.promises.readdir(threadsDirOf(workspaceDir));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
  const threads = (await Promise.all(names.filter(n => THREAD_ID_RE.test(n)).map(async (name) => {
    // readJsonFile's meaning: missing or unparseable is skipped.
    try {
      return JSON.parse(await fs.promises.readFile(path.join(threadsDirOf(workspaceDir), name, 'thread.json'), 'utf8'));
    } catch {
      return null;
    }
  }))).filter(Boolean);
  threads.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  return threads;
}

/** Every thread status the state machine knows. */
export const THREAD_STATUSES = Object.freeze(Object.keys(TRANSITIONS));

export function updateThread(workspaceDir, id, patch) {
  const existing = readThread(workspaceDir, id);
  if (!existing) throw new Error(`Thread not found: ${id}`);
  if (Object.prototype.hasOwnProperty.call(patch, 'status') && patch.status == null) {
    throw new Error('status cannot be null');
  }
  if (patch.status && patch.status !== existing.status) {
    const allowed = TRANSITIONS[existing.status] || [];
    if (!allowed.includes(patch.status)) {
      throw new Error(`invalid transition: ${existing.status} -> ${patch.status}`);
    }
  }
  const allowedKeys = ['title', 'status', 'plan', 'planTasks', 'model', 'agent',
    'worktree', 'branch', 'baseBranch', 'startedAt', 'endedAt', 'readAt', 'result', 'mergedDiff', 'cost', 'costLogged'];
  const next = { ...existing };
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
  }
  if (TERMINAL_STATUSES.has(next.status) && !next.endedAt) {
    next.endedAt = new Date().toISOString();
  }
  writeThread(workspaceDir, next);
  return next;
}

export function appendThreadEvent(workspaceDir, id, event) {
  const dir = threadDirOf(workspaceDir, id);
  if (!fs.existsSync(dir)) throw new Error(`Thread not found: ${id}`);
  const stamped = { ...event, ts: new Date().toISOString() };
  appendJsonl(path.join(dir, 'events.jsonl'), stamped);
  return stamped;
}

export function readThreadEvents(workspaceDir, id) {
  return readJsonl(path.join(threadDirOf(workspaceDir, id), 'events.jsonl'));
}

/**
 * Rebuild a {role,content}[] conversation transcript for a thread from disk.
 * Used by CR3 "continue" to seed a fresh ChatSessionManager (via appendToHistory)
 * so a finished thread can be revived and replied to even with no live session
 * (restart-safe: it reads thread.json + events.jsonl, never live state).
 *
 * Order: thread.prompt is the first user turn; then events.jsonl is walked in
 * append order (already chronological by ts). Mapping:
 *   assistant_message            -> { role: 'assistant', content: e.text }
 *   steer                        -> { role: 'user',      content: e.text }
 *   plan_rejected (feedback)     -> { role: 'user',      content: e.feedback }
 * Events without text (or empty/whitespace-only text) are skipped. Returns []
 * only when the thread is missing.
 *
 * NOTE (truthful): this transcript is rendered into a single ~12k-char "Prior
 * Conversation" system block by agent-bootstrap (SEED_MAX_CHARS), NOT a full
 * message replay -- lossy on very long threads. Acceptable per the CR3 design.
 */
export function buildTranscript(workspaceDir, threadId) {
  const thread = readThread(workspaceDir, threadId);
  if (!thread) return [];
  const out = [];
  if (thread.prompt && thread.prompt.trim()) {
    out.push({ role: 'user', content: thread.prompt });
  }
  for (const e of readThreadEvents(workspaceDir, threadId)) {
    if (e.type === 'assistant_message') {
      const text = (e.text || '').trim();
      if (text) out.push({ role: 'assistant', content: e.text });
    } else if (e.type === 'steer') {
      const text = (e.text || '').trim();
      if (text) out.push({ role: 'user', content: e.text });
    } else if (e.type === 'plan_rejected') {
      const text = (e.feedback || '').trim();
      if (text) out.push({ role: 'user', content: e.feedback });
    }
  }
  return out;
}

/**
 * Return automation threads that have not yet been read, newest first.
 * Used by the triage endpoint to surface unread automation activity.
 */
export function listTriage(workspaceDir) {
  return listThreads(workspaceDir)
    .filter(t => t.source === 'automation' && !t.readAt);
}

/**
 * Parse a plan turn's fenced ```json block into a normalized task list.
 * Returns null when there is no block, the JSON is invalid, the shape is wrong,
 * or no entry has both a string title and a non-empty string prompt. Tasks are
 * re-id-ed pt-1..n and titles are clamped to 80 chars. Pure (no I/O); written
 * locally rather than importing supervisor/gate-evaluator.js (which drags
 * workflow-fsm/utils + spawn deps into the dashboard server).
 */
export function parseFencedTasks(text) {
  const m = text.match(/```json\s*([\s\S]*?)```/);
  if (!m) return null;
  let parsed;
  try {
    parsed = JSON.parse(m[1]);
  } catch {
    // Retry with the substring from the first '{' to the last '}' to handle
    // trailing prose or whitespace that the model appended inside the fence.
    const body = m[1];
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start === -1 || end === -1) return null;
    try { parsed = JSON.parse(body.slice(start, end + 1)); } catch { return null; }
  }
  if (!parsed || !Array.isArray(parsed.tasks)) return null;
  const tasks = parsed.tasks
    .filter(t => t && typeof t.title === 'string' && typeof t.prompt === 'string' && t.prompt.trim())
    // directive asks for 2-7; hard cap MAX_PLAN_TASKS guards against runaway fan-out
    .slice(0, MAX_PLAN_TASKS)
    .map((t, i) => ({ id: `pt-${i + 1}`, title: t.title.slice(0, 80), prompt: t.prompt.trim() }));
  return tasks.length ? tasks : null;
}

export function deleteThread(workspaceDir, id) {
  const t = readThread(workspaceDir, id);
  if (!t) return false;
  if (t.status !== 'draft' && !TERMINAL_STATUSES.has(t.status)) {
    throw new Error(`cannot delete thread in status ${t.status}`);
  }
  fs.rmSync(threadDirOf(workspaceDir, id), { recursive: true, force: true });
  return true;
}
