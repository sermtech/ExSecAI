/**
 * agent-memory-keeper.js -- the no-model housekeeping of one agent's MEMORY.md (plan step 34).
 * It fixes the caps that can be fixed mechanically and REPORTS the ones that need judgment:
 *   section 3 over ~20 entries -> the oldest move to MEMORY/archive/lessons-<YYYY>.md (fixed);
 *   section 7 over 10 entries  -> the oldest roll into MEMORY/journal/<YYYY-MM>.md (fixed);
 *   section 5 over ~10 active topics, MEMORY.md over 16 KB -> reported only.
 * Schema: ~/.claude/skills/owner-claudemd-v2/references/memory-schema.md.
 *
 * Writes go through memory-scoped-write.js#withMemoryLock, the lock every memory_write takes, and
 * the result must pass validateAgentMemory or nothing is written. A dry run takes no lock and writes nothing.
 * Every failure throws an Error naming the agent.
 */
import fs from 'fs/promises';
import path from 'path';
import { atomicWrite } from './file-ops.js';
import { memoryFile, memoryDir } from './agent-pack.js';
import { validateAgentMemory, MEMORY_CAP_BYTES } from './agent-memory.js';
import { rolloverLessons, rolloverJournal, lessonsFileText, journalFileText, countActiveTopics } from './memory-edit.js';
import { withMemoryLock } from './memory-scoped-write.js';

/** Section 5 lists at most this many active topics (memory schema). */
export const MAX_ACTIVE_TOPICS = 10;

/** @param {string} p @returns {Promise<string | null>} */
async function readIfExists(p) {
  try {
    return await fs.readFile(p, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * What the keeper would do to this MEMORY.md text: the new text and the archive files it extends
 * (read, not written, here).
 * @param {string} text @param {string} folder the pack's MEMORY/ folder
 */
async function plan(text, folder) {
  const lessons = rolloverLessons(text);
  const journal = rolloverJournal(lessons.text);
  /** @type {Array<{ file: string, text: string }>} */
  const files = [];
  for (const { year, lines } of lessons.moved) {
    const file = path.join(folder, 'archive', `lessons-${year}.md`);
    files.push({ file, text: lessonsFileText(await readIfExists(file), year, lines) });
  }
  for (const { month, lines } of journal.moved) {
    const file = path.join(folder, 'journal', `${month}.md`);
    files.push({ file, text: journalFileText(await readIfExists(file), month, lines) });
  }
  return { memory: journal.text, files, lessons: lessons.moved, journal: journal.moved };
}

/**
 * Check, and with `apply` fix, one agent's MEMORY.md.
 * @param {{ agentsDir: string, slug: string, apply: boolean }} o
 * @returns {Promise<{ slug: string, applied: boolean, lessonsMoved: number, journalMoved: number,
 *   lessonFiles: Array<{ year: string, count: number }>, journalFiles: Array<{ month: string, count: number }>,
 *   activeTopics: number, bytes: number, reports: string[] }>}
 */
export async function keepAgentMemory({ agentsDir, slug, apply }) {
  const memPath = memoryFile(agentsDir, slug);
  const folder = memoryDir(agentsDir, slug);
  const label = `AGENTS/${slug}/MEMORY.md`;

  /** @param {string | null} before */
  async function once(before) {
    if (before === null) throw new Error(`${label} does not exist`);
    const invalid = validateAgentMemory(before);
    if (invalid.length) throw new Error(`${label} is invalid (${invalid.map((p) => p.message).join('; ')}); not touched`);
    const p = await plan(before, folder);
    const problems = validateAgentMemory(p.memory);
    if (problems.length) throw new Error(`refused: the move would leave ${label} invalid (${problems.map((x) => x.message).join('; ')})`);
    if (apply && p.memory !== before) {
      for (const { file, text } of p.files) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        atomicWrite(file, text);
      }
      atomicWrite(memPath, p.memory);
    }
    return p;
  }

  const p = apply
    ? await withMemoryLock(memPath, async () => once(await readIfExists(memPath)))
    : await once(await readIfExists(memPath));

  const activeTopics = countActiveTopics(p.memory);
  const bytes = Buffer.byteLength(p.memory);
  const reports = [];
  if (activeTopics > MAX_ACTIVE_TOPICS) reports.push(`section 5 lists ${activeTopics} active topics (cap ~${MAX_ACTIVE_TOPICS}): close or archive some`);
  if (bytes > MEMORY_CAP_BYTES) reports.push(`MEMORY.md is ${Math.ceil(bytes / 1024)} KB, over 16 KB: move older entries into MEMORY/`);
  return {
    slug,
    applied: apply,
    lessonsMoved: p.lessons.reduce((n, g) => n + g.lines.length, 0),
    journalMoved: p.journal.reduce((n, g) => n + g.lines.length, 0),
    lessonFiles: p.lessons.map((g) => ({ year: g.year, count: g.lines.length })),
    journalFiles: p.journal.map((g) => ({ month: g.month, count: g.lines.length })),
    activeTopics,
    bytes,
    reports,
  };
}
