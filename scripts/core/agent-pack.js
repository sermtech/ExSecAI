/**
 * agent-pack.js -- the ONE answer to where an agent pack lives, plus the I/O
 * around the pure rules in agent-pack-validate.js.
 *
 * A pack is a folder `AGENTS/<slug>/` holding `agent.md` (and MEMORY.md, MEMORY/,
 * runs/, chats/, skills/). Folders whose name starts with `_` or a dot (`_archive`,
 * `.obsidian`) are not packs (agent-pack-validate.js#isPackFolderName). Format doc:
 * docs/architecture/agent-pack.md.
 */
import fs from 'fs/promises';
import path from 'path';
import { validatePack, slugProblem, isPackFolderName } from './agent-pack-validate.js';
import { isPlainSegment } from './safe-path.js';
import { skillFileProblems } from './agent-skill-file.js';
import { validateAgentMemory } from './agent-memory.js';

/**
 * A pack's folder. Throws on a slug that is not a pack name, BEFORE any path is
 * built, so no caller can reach outside AGENTS/ with one.
 * @param {string} agentsDir @param {string} slug
 */
export function packDir(agentsDir, slug) {
  const problem = slugProblem(slug);
  if (problem) throw new Error(problem);
  return path.join(agentsDir, slug);
}
/** @param {string} agentsDir @param {string} slug */
export const agentFile = (agentsDir, slug) => path.join(packDir(agentsDir, slug), 'agent.md');
/** @param {string} agentsDir @param {string} slug */
export const memoryFile = (agentsDir, slug) => path.join(packDir(agentsDir, slug), 'MEMORY.md');
/** The pack's cold-memory folder (MEMORY/: topic files, journal/, archive/). @param {string} agentsDir @param {string} slug */
export const memoryDir = (agentsDir, slug) => path.join(packDir(agentsDir, slug), 'MEMORY');
/** The pack's run records (runs/<yyyy-MM-dd_HHmm>_<runId>/, runs/INDEX.md, deadline-state.json). @param {string} agentsDir @param {string} slug */
export const runsDir = (agentsDir, slug) => path.join(packDir(agentsDir, slug), 'runs');
/** The pack's one-line-per-run index, runs/INDEX.md. @param {string} agentsDir @param {string} slug */
export const runsIndexFile = (agentsDir, slug) => path.join(runsDir(agentsDir, slug), 'INDEX.md');
/** The owner's weekly ratings of the agent, runs/ratings.md (one line per review; memory_write op record_rating). @param {string} agentsDir @param {string} slug */
export const ratingsFile = (agentsDir, slug) => path.join(runsDir(agentsDir, slug), 'ratings.md');
/** The pack's chats (chats/<id>.json, one file per chat; copying the pack folder carries them). @param {string} agentsDir @param {string} slug */
export const chatsDir = (agentsDir, slug) => path.join(packDir(agentsDir, slug), 'chats');
/** The pack's own skills (skills/<name>/SKILL.md; proposed by the agent, approved by the owner). @param {string} agentsDir @param {string} slug */
export const skillsDir = (agentsDir, slug) => path.join(packDir(agentsDir, slug), 'skills');
/**
 * One own skill's folder. Throws on a name that is not a plain segment, BEFORE any path is built.
 * @param {string} agentsDir @param {string} slug @param {string} name
 */
export function skillDir(agentsDir, slug, name) {
  if (!isPlainSegment(name)) throw new Error(`"${name}" is not a skill name (letters, digits, . _ -)`);
  return path.join(skillsDir(agentsDir, slug), name);
}
/** One own skill's SKILL.md. @param {string} agentsDir @param {string} slug @param {string} name */
export const skillFile = (agentsDir, slug, name) => path.join(skillDir(agentsDir, slug, name), 'SKILL.md');
/**
 * Where an OLD flat role file for this name would be. Only so callers can say
 * "that is an old flat file" instead of "not found"; nothing loads it.
 * @param {string} agentsDir @param {string} slug
 */
export function oldFlatRoleFile(agentsDir, slug) {
  packDir(agentsDir, slug); // same slug rule, same throw
  return path.join(agentsDir, `${slug}.md`);
}

/**
 * Whether a directory entry of AGENTS/ is a pack folder: a folder whose name may be a pack's
 * (not `_archive`, not `.obsidian`). For the few sync readers that cannot await `listPacks`.
 * @param {import('fs').Dirent} entry
 */
export const isPackFolder = (entry) => entry.isDirectory() && isPackFolderName(entry.name);

/**
 * Slugs of every pack folder, sorted. Plain files (old flat roles) and `_` or dot folders
 * are not packs. A missing agents dir is an empty list: a fresh root has no agents.
 * Async: this runs on dashboard request paths (test/no-new-sync-io.test.js).
 * @param {string} agentsDir
 * @returns {Promise<string[]>}
 */
export async function listPacks(agentsDir) {
  let entries;
  try {
    entries = await fs.readdir(agentsDir, { withFileTypes: true });
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return [];
    throw e;
  }
  return entries
    .filter(isPackFolder)
    .map((d) => d.name)
    .sort();
}

/**
 * Warnings for the pack's own skills: a skills/<name>/ folder whose SKILL.md is missing or has no valid
 * frontmatter. Only a warning: the agent still runs (the skill is simply not listed).
 * @param {string} agentsDir @param {string} slug
 */
async function ownSkillFindings(agentsDir, slug) {
  let entries;
  try {
    entries = await fs.readdir(skillsDir(agentsDir, slug), { withFileTypes: true });
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const d of entries.filter((x) => x.isDirectory())) {
    let text = null;
    try {
      if (isPlainSegment(d.name)) text = await fs.readFile(skillFile(agentsDir, slug, d.name), 'utf8');
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
    }
    for (const message of skillFileProblems(d.name, text)) {
      out.push({ level: 'warning', file: `skills/${d.name}`, where: 'SKILL.md', message });
    }
  }
  return out;
}

/**
 * Read one pack's agent.md and MEMORY.md and validate them. A bad slug or a missing
 * file is itself an error finding, so a caller reporting many packs keeps going; a bad slug is
 * refused before any file is read.
 * @param {string} agentsDir
 * @param {string} slug
 * @param {{ availableSkills: string[] | null, maxBodyChars: number }} limits  null skips the skills check
 */
export async function checkPack(agentsDir, slug, { availableSkills, maxBodyChars }) {
  const problem = slugProblem(slug);
  if (problem) return [{ level: 'error', file: 'agent.md', where: 'slug', message: problem }];
  const file = agentFile(agentsDir, slug);
  let agentText;
  try {
    agentText = await fs.readFile(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
    return [{ level: 'error', file: 'agent.md', where: 'file', message: `${file} does not exist` }];
  }
  let memoryText = null;
  try {
    memoryText = await fs.readFile(memoryFile(agentsDir, slug), 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') throw e;
  }
  return [
    ...validatePack({ slug, agentText, availableSkills, maxBodyChars }),
    ...validateAgentMemory(memoryText),
    ...await ownSkillFindings(agentsDir, slug),
  ];
}
