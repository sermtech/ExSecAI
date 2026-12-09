/**
 * memory-scoped-write.js -- the disk half of `memory_write` scope self/project: find the
 * target, lock it, read, apply one pure edit (memory-edit.js), validate, write atomically.
 *
 * Paths: an agent's come only from agent-pack.js (memoryFile, memoryDir); a project's are
 * `<projectDir>/MEMORY.md` and `<projectDir>/MEMORY/`. The caller never names a path: self
 * is the calling session's own agent, project is the session's own project folder.
 *
 * The lock is a file beside MEMORY.md (locks.js#acquireFileLock, cross-process) held across
 * the whole read-edit-write, so two writers in two processes cannot lose each other's line.
 * Writers in THIS process queue first (`inProcessQueue`): a file-lock waiter checks the holder
 * with a synchronous `tasklist` on Windows, which starves the holder's own event-loop turns, so
 * several waiters in one process could time out while the holder was healthy.
 * Every failure throws an Error whose message is meant to be shown to the model.
 */
import fs from 'fs/promises';
import path from 'path';
import { atomicWrite } from './file-ops.js';
import { acquireFileLock } from './locks.js';
import { memoryFile, memoryDir, ratingsFile, skillFile } from './agent-pack.js';
import { proposedSkillText, skillSummary } from './agent-skill-file.js';
import { defaultSharedSkillRoots, sharedSkillExists } from './agent-skills.js';
import { validateAgentMemory, overCapNote } from './agent-memory.js';
import {
  appendEntry, rewriteSection, addDeadline, removeDeadline, remember, rolloverJournal, journalFileText, ratingLine, ratingsFileText,
  newTopic, appendTopicEntry, closeTopic, indexTopic, removeTopicIndex, topicFileName, dateStamp,
} from './memory-edit.js';

/** Ops that only an agent's MEMORY.md has the sections for (6 Remembered, 7 journal, 8 Deadlines). */
const AGENT_ONLY_OPS = new Set(['remember', 'add_deadline', 'remove_deadline', 'record_rating', 'propose_skill']);
export const MEMORY_OPS = [
  'append_entry', 'rewrite_state', 'remember', 'add_deadline', 'remove_deadline',
  'open_topic', 'append_topic', 'close_topic', 'archive_topic', 'record_rating', 'propose_skill',
];

/** Tail of the queue per MEMORY.md path: writers in this process run one at a time. @type {Map<string, Promise<unknown>>} */
const queues = new Map();

/**
 * Run `fn` after every earlier call with the same key has settled.
 * @template T @param {string} key @param {() => Promise<T>} fn @returns {Promise<T>}
 */
function inProcessQueue(key, fn) {
  const run = (queues.get(key) || Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

/**
 * Run `fn` holding the memory file's lock (cross-process) after every earlier writer in this
 * process: the one way anything edits a MEMORY.md, so no writer can race another.
 * @template T @param {string} memPath @param {() => Promise<T>} fn @returns {Promise<T>}
 */
export function withMemoryLock(memPath, fn) {
  return inProcessQueue(memPath, async () => {
    const release = await acquireFileLock(`${memPath}.lock`);
    try {
      return await fn();
    } finally {
      release();
    }
  });
}

/** @param {string} p @returns {Promise<string | null>} the file's text, null when it does not exist */
async function readIfExists(p) {
  try {
    return await fs.readFile(p, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

/** @param {Record<string, unknown>} params @param {string} op @param {string[]} keys */
function need(params, op, keys) {
  for (const k of keys) {
    if (params[k] === undefined || params[k] === null || params[k] === '') throw new Error(`op ${op} needs "${k}"`);
  }
}

/**
 * Apply one op to the calling agent's own memory (scope self) or the session's project
 * memory (scope project).
 *
 * @param {object} args
 * @param {'self'|'project'} args.scope
 * @param {string} args.op one of MEMORY_OPS
 * @param {Record<string, any>} args.params the tool's parameters (section, text, date, what, source, topic, title, summary, closes, outcome)
 * @param {string} args.agentsDir the data root's AGENTS directory
 * @param {string|null} args.agentName the calling session's agent, or null
 * @param {string|null} args.projectDir the calling session's project folder, or null
 * @param {Date} args.now
 * @param {Array<{dir: string}>} [args.skillRoots] where shared skills live (op propose_skill refuses a name they already hold); default: the app's and the global roots
 * @returns {Promise<string>} the reply text, naming the file written
 */
export async function writeScopedMemory({ scope, op, params, agentsDir, agentName, projectDir, now, skillRoots }) {
  if (!MEMORY_OPS.includes(op)) throw new Error(`op must be one of ${MEMORY_OPS.join(', ')}${op ? ` (got "${op}")` : ' (none given)'}`);
  /** @type {string} */ let memPath;
  /** @type {string} */ let folder;
  /** @type {string} */ let label;
  const isAgent = scope === 'self';
  if (scope === 'self') {
    if (!agentName) throw new Error('scope "self" needs an agent: this session has none, so there is no memory of its own to write');
    memPath = memoryFile(agentsDir, agentName);
    folder = memoryDir(agentsDir, agentName);
    label = `AGENTS/${agentName}/MEMORY.md`;
  } else if (scope === 'project') {
    if (!projectDir) throw new Error('scope "project" needs a project folder: this session is not working in one');
    memPath = path.join(projectDir, 'MEMORY.md');
    folder = path.join(projectDir, 'MEMORY');
    label = `${projectDir.replace(/\\/g, '/')}/MEMORY.md`;
  } else {
    throw new Error(`scope "${scope}" is not self or project`);
  }
  if (!isAgent && AGENT_ONLY_OPS.has(op)) {
    throw new Error(`op ${op} is for an agent's own memory (scope self); a project MEMORY.md has sections 1-5 only`);
  }
  if (!isAgent && op === 'append_entry' && Number(params.section) > 5) {
    throw new Error('a project MEMORY.md has sections 1-5 only; the journal, remembered and deadline sections are an agent\'s');
  }
  if (await readIfExists(memPath) === null) throw new Error(`${label} does not exist`);

  return withMemoryLock(memPath, async () => {
    const before = /** @type {string} */ (await readIfExists(memPath));
    let mem = before;
    /** @type {Array<{ file: string, text: string }>} */
    const files = [];
    /** @type {Array<{ from: string, to: string }>} */
    const moves = [];
    const notes = [];
    /** @type {string | null} a reply that replaces the default one (an op that does not touch MEMORY.md) */
    let reply = null;
    const topicPath = () => path.join(folder, topicFileName(params.topic));

    switch (op) {
      case 'append_entry': {
        need(params, op, ['section', 'text']);
        const section = Number(params.section);
        mem = appendEntry(mem, section, params.text, now);
        if (isAgent && section === 7) {
          const rolled = rolloverJournal(mem);
          mem = rolled.text;
          for (const { month, lines } of rolled.moved) {
            const file = path.join(folder, 'journal', `${month}.md`);
            files.push({ file, text: journalFileText(await readIfExists(file), month, lines) });
            notes.push(`${lines.length} older journal entr${lines.length === 1 ? 'y' : 'ies'} moved to MEMORY/journal/${month}.md`);
          }
        }
        break;
      }
      case 'rewrite_state':
        need(params, op, ['text']);
        mem = rewriteSection(mem, 2, params.text);
        break;
      case 'remember':
        need(params, op, ['text']);
        mem = remember(mem, params.text, now);
        break;
      case 'add_deadline':
        need(params, op, ['date', 'what', 'source']);
        mem = addDeadline(mem, params.date, params.what, params.source);
        break;
      case 'remove_deadline':
        need(params, op, ['date', 'what']);
        mem = removeDeadline(mem, params.date, params.what);
        break;
      case 'record_rating': {
        need(params, op, ['week', 'rating', 'used', 'total']);
        const file = ratingsFile(agentsDir, /** @type {string} */ (agentName));
        files.push({ file, text: ratingsFileText(await readIfExists(file), ratingLine(params)) });
        notes.push('rating line in runs/ratings.md');
        break;
      }
      case 'propose_skill': {
        need(params, op, ['name', 'description', 'body']);
        const text = proposedSkillText({ name: params.name, description: params.description, body: params.body, date: dateStamp(now) });
        if (await sharedSkillExists(skillRoots ?? defaultSharedSkillRoots(), params.name)) {
          throw new Error(`"${params.name}" is already the name of a shared skill; pick a different name`);
        }
        const file = skillFile(agentsDir, /** @type {string} */ (agentName), params.name);
        const existing = await readIfExists(file);
        if (existing !== null && skillSummary(params.name, existing).status === 'approved') {
          throw new Error(`skill "${params.name}" is already approved by the owner; propose a different name`);
        }
        files.push({ file, text });
        reply = `Skill proposed: AGENTS/${agentName}/skills/${params.name}/SKILL.md (status proposed). Ask the owner in this chat now whether to keep it; do not use it until they say yes and approve it.`;
        break;
      }
      case 'open_topic': {
        need(params, op, ['topic', 'title', 'summary']);
        const file = topicPath();
        if (await readIfExists(file) !== null) throw new Error(`topic "${params.topic}" already exists (MEMORY/${topicFileName(params.topic)}); use append_topic`);
        files.push({ file, text: newTopic(params.topic, params.title, params.summary, now, params.closes || undefined) });
        mem = indexTopic(mem, params.topic, params.title, 'active', now);
        notes.push(`topic file MEMORY/${topicFileName(params.topic)}`);
        break;
      }
      case 'append_topic': {
        need(params, op, ['topic', 'text']);
        const file = topicPath();
        const text = await readIfExists(file);
        if (text === null) throw new Error(`no topic "${params.topic}" (MEMORY/${topicFileName(params.topic)}); use open_topic first`);
        files.push({ file, text: appendTopicEntry(text, params.text, now) });
        notes.push(`topic file MEMORY/${topicFileName(params.topic)}`);
        break;
      }
      case 'close_topic': {
        need(params, op, ['topic', 'outcome']);
        const file = topicPath();
        const text = await readIfExists(file);
        if (text === null) throw new Error(`no topic "${params.topic}" (MEMORY/${topicFileName(params.topic)})`);
        files.push({ file, text: closeTopic(text, params.outcome, now) });
        mem = indexTopic(mem, params.topic, null, 'closed', now);
        notes.push(`topic file MEMORY/${topicFileName(params.topic)} closed`);
        break;
      }
      case 'archive_topic': {
        need(params, op, ['topic']);
        const file = topicPath();
        if (await readIfExists(file) === null) throw new Error(`no topic "${params.topic}" (MEMORY/${topicFileName(params.topic)})`);
        const to = path.join(folder, 'archive', topicFileName(params.topic));
        if (await readIfExists(to) !== null) throw new Error(`MEMORY/archive/${topicFileName(params.topic)} already exists`);
        mem = removeTopicIndex(mem, params.topic);
        moves.push({ from: file, to });
        notes.push(`topic file moved to MEMORY/archive/${topicFileName(params.topic)}`);
        break;
      }
      default:
        throw new Error(`unhandled op ${op}`);
    }

    if (isAgent) {
      const problems = validateAgentMemory(mem);
      if (problems.length) throw new Error(`refused: the edit would leave ${label} invalid (${problems.map((p) => p.message).join('; ')})`);
    }
    for (const { from, to } of moves) {
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.rename(from, to);
    }
    for (const { file, text } of files) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      atomicWrite(file, text);
    }
    if (mem !== before) atomicWrite(memPath, mem);
    if (reply !== null) return reply;
    return `Memory written: ${label} (${op})${notes.length ? `; ${notes.join('; ')}` : ''}.\n${overCapNote(mem)}`.trimEnd();
  });
}
