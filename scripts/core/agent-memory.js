/**
 * agent-memory.js -- the ONE place that knows what an agent's (or a project's)
 * `MEMORY.md` looks like to a prompt: the section check for an agent's file, the
 * block it is wrapped in, the over-cap note, and the skeleton a new agent starts with.
 *
 * Schema: ~/.claude/skills/owner-claudemd-v2/references/memory-schema.md (agents use
 * sections 1-8, projects 1-5, hot file about 16 KB). Format doc:
 * docs/architecture/agent-pack.md.
 *
 * Pure except `loadProjectMemoryBlock`, which reads one file. Findings have the shape
 * agent-pack-validate.js uses: `{ level, file, where, message }`.
 */
import fs from 'fs/promises';
import path from 'path';

/** The eight section titles of an agent's MEMORY.md, in order; a heading matches on `## <title...>`. */
export const AGENT_MEMORY_SECTIONS = [
  '1. What this is',
  '2. Current state',
  '3. Decisions and lessons',
  '4. Open threads',
  '5. Topic files',
  '6. Remembered',
  '7. Recent journal',
  '8. Deadlines',
];

/** The hot file's size cap. Over it is a note in the prompt, never an error. */
export const MEMORY_CAP_BYTES = 16384;

const FILE = 'MEMORY.md';

/** The full schema heading for each section (title plus its hint), as a new file writes them. */
const SKELETON_HEADINGS = [
  '## 1. What this is (durable)',
  '## 2. Current state (volatile -- rewrite, do not append)',
  '## 3. Decisions and lessons (dated, newest first, at most ~20)',
  '## 4. Open threads (dated)',
  '## 5. Topic files (index of MEMORY/, at most ~10 active)',
  '## 6. Remembered (agents: what the owner said to remember; dated, word for word)',
  '## 7. Recent journal (agents: the last 10 runs, newest first)',
  '## 8. Deadlines (agents: one per line, soonest first; read by a no-model check)',
];

/**
 * Check an agent's MEMORY.md: present, and sections 1-8 appear in order.
 * @param {string | null} memoryText  null when the file does not exist
 * @returns {Array<{ level: 'error', file: string, where: string, message: string }>}
 */
export function validateAgentMemory(memoryText) {
  if (memoryText === null || memoryText === undefined) {
    return [{ level: 'error', file: FILE, where: 'file', message: 'missing MEMORY.md (every agent needs one; docs/architecture/agent-pack.md)' }];
  }
  if (memoryText.startsWith('\uFEFF')) {
    return [{ level: 'error', file: FILE, where: 'file', message: 'the file starts with a byte-order mark (BOM); save it as UTF-8 without BOM' }];
  }
  const lines = memoryText.split(/\r?\n/);
  let from = 0;
  for (const title of AGENT_MEMORY_SECTIONS) {
    const at = lines.findIndex((l, i) => i >= from && l.startsWith(`## ${title}`));
    if (at === -1) {
      const elsewhere = lines.some((l) => l.startsWith(`## ${title}`));
      const message = elsewhere
        ? `section "## ${title}" is out of order (sections 1-8 must appear in order)`
        : `missing section "## ${title}" (sections 1-8 must all be present, in order)`;
      return [{ level: 'error', file: FILE, where: `section ${title.split('.')[0]}`, message }];
    }
    from = at + 1;
  }
  return [];
}

/**
 * The over-cap note for a MEMORY.md text, newline-ended, or '' when it is within
 * MEMORY_CAP_BYTES. Shared by the prompt block and the memory_write reply.
 * @param {string} text
 */
export function overCapNote(text) {
  const bytes = Buffer.byteLength(text);
  return bytes > MEMORY_CAP_BYTES
    ? `NOTE: this MEMORY.md is ${Math.ceil(bytes / 1024)} KB, over the 16 KB cap: move older entries into MEMORY/ (memory schema rule 7) before adding new ones.\n`
    : '';
}

/** The last line of an agent's memory block: how "remember this" reaches section 6 (plan step 21). */
export const REMEMBER_INSTRUCTION = 'When the owner says "remember" or asks you to remember something, call memory_write with scope "self" and op "remember", passing the owner\'s words verbatim; never paraphrase.';

/** The line after it: how the owner's answer to the weekly rating question reaches runs/ratings.md (plan step 23). */
export const RATING_INSTRUCTION = 'When the owner answers a rating question ("Rate me 1-5 ..."), call memory_write with scope "self" and op "record_rating", passing the week (YYYY-Www), their 1-5 rating, how many suggestions they used and out of how many.';

/**
 * The prompt block for a MEMORY.md, with the over-cap note inside it when the text is
 * over MEMORY_CAP_BYTES. Never truncates. An AGENT's block (the default) ends with
 * REMEMBER_INSTRUCTION and RATING_INSTRUCTION; a project's passes `forAgent: false`.
 * @param {string} label  where the text came from, shown in the block header
 * @param {string} text
 * @param {{ forAgent?: boolean }} [opts]
 */
export function renderMemoryBlock(label, text, { forAgent = true } = {}) {
  return `\n--- Your memory (${label}) ---\n${text}\n${overCapNote(text)}${forAgent ? `${REMEMBER_INSTRUCTION}\n${RATING_INSTRUCTION}\n` : ''}--- End memory ---\n`;
}

/**
 * The empty MEMORY.md a new agent starts with; section 1 holds its one-line job.
 * @param {string} slug @param {string} job @param {string} date  YYYY-MM-DD, injected so this stays pure
 */
export function newAgentMemoryText(slug, job, date) {
  const body = SKELETON_HEADINGS.map((h, i) => (i === 0 ? `${h}\n- ${job}\n` : `${h}\n`)).join('\n');
  return `# MEMORY -- ${slug}\n\nLast refreshed: ${date}. Rules live in agent.md, which wins on conflict.\n\n${body}`;
}

/**
 * A project's MEMORY.md as a prompt block, or null when the project has none. A
 * project need not have one (most do not), so absence means "nothing to add": that
 * is the decided meaning, not a fallback. Any other read error throws. Read fresh on
 * every call; the caller never caches it.
 * @param {string} projectDir
 * @returns {Promise<string | null>}
 */
export async function loadProjectMemoryBlock(projectDir) {
  let text;
  try {
    text = await fs.readFile(path.join(projectDir, 'MEMORY.md'), 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return null;
    throw e;
  }
  return renderMemoryBlock('project MEMORY.md', text, { forAgent: false });
}
