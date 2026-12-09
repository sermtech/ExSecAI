/**
 * agent-skills.js -- the I/O around an agent's skills: its OWN (`AGENTS/<slug>/skills/<name>/SKILL.md`,
 * proposed by the agent, approved by the owner) and the SHARED ones its agent.md `skills:` names
 * (.pi/skills, .claude/skills and the global roots; found by `skill-agent-catalog.js`).
 * Rules and prompt text: `agent-skill-file.js`; paths: `agent-pack.js`.
 *
 * The sync readers are for the session-start prompt load (`agent-role.js#loadAgentRole`, itself
 * sync); request paths use the async one.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { skillsDir, skillFile } from './agent-pack.js';
import { isPlainSegment } from './safe-path.js';
import { skillSummary } from './agent-skill-file.js';
import { resolveSkillRoots, listSkillsFromRoots } from './skill-agent-catalog.js';

const codeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The shared skill roots: this app's `.pi/skills` and `.claude/skills`, then the global Pi and Claude ones. */
export const defaultSharedSkillRoots = () => resolveSkillRoots({
  appSkillDirs: [path.join(codeRoot, '.pi', 'skills'), path.join(codeRoot, '.claude', 'skills')],
});

/**
 * Whether a shared skill already has this name (a folder with SKILL.md in any root).
 * @param {Array<{dir: string}>} roots @param {string} name a plain segment
 * @returns {Promise<boolean>}
 */
export async function sharedSkillExists(roots, name) {
  for (const { dir } of roots) {
    try {
      await fsp.access(path.join(dir, name, 'SKILL.md'));
      return true;
    } catch (e) {
      if (!isMissing(/** @type {NodeJS.ErrnoException} */ (e))) throw e;
    }
  }
  return false;
}

/** @param {NodeJS.ErrnoException} e */
const isMissing = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR';

/**
 * Every folder under the agent's skills/ with its summary, sorted by name; none when it has no skills/.
 * @param {string} agentsDir @param {string} slug
 * @returns {Promise<ReturnType<typeof skillSummary>[]>}
 */
export async function listOwnSkills(agentsDir, slug) {
  let entries;
  try {
    entries = await fsp.readdir(skillsDir(agentsDir, slug), { withFileTypes: true });
  } catch (e) {
    if (isMissing(/** @type {NodeJS.ErrnoException} */ (e))) return [];
    throw e;
  }
  const out = [];
  for (const d of entries.filter((x) => x.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    let text = null;
    try {
      if (isPlainSegment(d.name)) text = await fsp.readFile(skillFile(agentsDir, slug, d.name), 'utf8');
    } catch (e) {
      if (!isMissing(/** @type {NodeJS.ErrnoException} */ (e))) throw e;
    }
    out.push(skillSummary(d.name, text));
  }
  return out;
}

/**
 * The skills an agent's prompt lists: its approved own skills (valid ones only) and the shared
 * skills `skills` (the agent.md value, a comma list) names, each with its catalog description when found.
 * @param {string} agentsDir @param {string} slug @param {string} skillsValue
 * @param {Array<{dir: string, source: string, editable: boolean}>} [roots] shared skill roots (default: the app's and the global ones)
 */
export function loadAgentSkills(agentsDir, slug, skillsValue, roots = defaultSharedSkillRoots()) {
  const own = [];
  let entries = [];
  try {
    entries = fs.readdirSync(skillsDir(agentsDir, slug), { withFileTypes: true });
  } catch (e) {
    if (!isMissing(/** @type {NodeJS.ErrnoException} */ (e))) throw e;
  }
  for (const d of entries.filter((x) => x.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    let text = null;
    try {
      if (isPlainSegment(d.name)) text = fs.readFileSync(skillFile(agentsDir, slug, d.name), 'utf8');
    } catch (e) {
      if (!isMissing(/** @type {NodeJS.ErrnoException} */ (e))) throw e;
    }
    const s = skillSummary(d.name, text);
    if (s.status === 'approved' && !s.problems.length) own.push({ name: s.name, description: s.description });
  }
  const names = (skillsValue || '').split(',').map((n) => n.trim()).filter(Boolean);
  const found = names.length ? new Map(listSkillsFromRoots(roots).map((s) => [s.name, s.oneLiner])) : new Map();
  return { own, shared: names.map((name) => ({ name, description: found.get(name) || '' })) };
}
