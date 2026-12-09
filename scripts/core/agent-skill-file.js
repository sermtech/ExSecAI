/**
 * agent-skill-file.js -- the pure rules for an agent's OWN skills: the text of
 * `AGENTS/<slug>/skills/<name>/SKILL.md` and the prompt block that lists them.
 * Text in, data out; the I/O is `agent-skills.js` (paths: `agent-pack.js`).
 *
 * A skill is proposed by the agent (`memory_write` scope self, op propose_skill) and approved by
 * the owner (the agents routes); the agent has no op that approves. Frontmatter is the flat
 * `---` block of `agent-file.js`:
 *   name, description, status: proposed|approved, proposed: YYYY-MM-DD, approved: YYYY-MM-DD
 * (`approved` only once approved). Format doc: docs/architecture/agent-pack.md ("Skills").
 */
import { parseAgentFile } from './agent-file.js';
import { isPlainSegment } from './safe-path.js';
import { isIsoDate } from './agent-pack-validate.js';

export const SKILL_STATUSES = ['proposed', 'approved'];

/** The last line of every agent's skills block: how a skill gets proposed, and that a proposal is never used. */
export const SKILL_INSTRUCTION = 'When you have done the same multi-step workflow 2-3 times, draft it with memory_write scope "self" and op "propose_skill" (name, description, body), then ask the owner in this chat whether to keep it. Never use a skill that is only proposed.';

const isDate = (s) => typeof s === 'string' && isIsoDate(s);

/**
 * Why a SKILL.md cannot be used as an own skill, as a list of messages (empty: it is valid).
 * @param {string} folder the skill's folder name
 * @param {string | null} text the SKILL.md text, null when the file is missing
 * @returns {string[]}
 */
export function skillFileProblems(folder, text) {
  if (!isPlainSegment(folder)) return [`"${folder}" is not a skill name (letters, digits, . _ -)`];
  if (text === null) return ['no SKILL.md in the folder'];
  if (!/^---[ \t]*\r?\n/.test(text)) return ['SKILL.md has no frontmatter (a --- block with name, description, status, proposed)'];
  const { frontmatter: fm } = parseAgentFile(text);
  const out = [];
  if (fm.name !== folder) out.push(`name "${fm.name ?? ''}" must equal the folder name "${folder}"`);
  if (!fm.description) out.push('description is empty');
  if (!SKILL_STATUSES.includes(fm.status)) out.push(`status "${fm.status ?? ''}" is not one of ${SKILL_STATUSES.join(', ')}`);
  if (!isDate(fm.proposed)) out.push(`proposed "${fm.proposed ?? ''}" is not a date (YYYY-MM-DD)`);
  if (fm.status === 'approved' && !isDate(fm.approved)) out.push(`approved "${fm.approved ?? ''}" is not a date (YYYY-MM-DD)`);
  return out;
}

/**
 * One own skill as the routes and the prompt see it.
 * @param {string} folder @param {string | null} text
 * @returns {{ name: string, description: string, status: string, proposed: string, approved: string, problems: string[] }}
 */
export function skillSummary(folder, text) {
  const fm = text === null ? {} : parseAgentFile(text).frontmatter;
  return {
    name: folder,
    description: fm.description || '',
    status: fm.status || '',
    proposed: fm.proposed || '',
    approved: fm.approved || '',
    problems: skillFileProblems(folder, text),
  };
}

/** @param {unknown} v @param {string} what */
function oneLine(v, what) {
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`${what} is empty`);
  if (/[\r\n]/.test(v)) throw new Error(`${what} must be one line`);
  return v.trim();
}

/**
 * The SKILL.md text of a new (or re-)proposal: status proposed, `proposed` = date.
 * @param {{ name: string, description: string, body: string, date: string }} skill  date: YYYY-MM-DD
 */
export function proposedSkillText({ name, description, body, date }) {
  if (!isPlainSegment(name) || /^\.+$/.test(name)) throw new Error(`"${name}" is not a skill name (letters, digits, . _ -; not only dots)`);
  const desc = oneLine(description, 'description');
  if (typeof body !== 'string' || body.trim() === '') throw new Error('body is empty');
  return ['---', `name: ${name}`, `description: ${desc}`, 'status: proposed', `proposed: ${date}`, '---', '', body.trim(), ''].join('\n');
}

/**
 * The text of an approved skill: `status: approved` and `approved: <date>` set inside the frontmatter,
 * everything else untouched. Throws when the file has no frontmatter.
 * @param {string} text @param {string} date YYYY-MM-DD
 */
export function approvedSkillText(text, date) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (!/^---[ \t]*$/.test(lines[0])) throw new Error('SKILL.md has no frontmatter');
  const end = lines.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l));
  if (end === -1) throw new Error('SKILL.md frontmatter is not closed');
  const head = lines.slice(1, end).filter((l) => !/^\s*(status|approved)\s*:/.test(l));
  return [lines[0], ...head, 'status: approved', `approved: ${date}`, ...lines.slice(end)].join(eol);
}

/**
 * The skills block of an agent's prompt: its approved own skills, the shared skills its agent.md
 * names, then the one instruction line. Proposed skills are never listed. With nothing to list the
 * block is the instruction line alone (it is what lets an agent propose its first skill).
 * @param {string} slug
 * @param {Array<{ name: string, description: string }>} own  APPROVED own skills only
 * @param {Array<{ name: string, description?: string }>} shared
 * @returns {string}
 */
export function renderSkillsBlock(slug, own, shared) {
  const lines = [];
  if (own.length) {
    lines.push('Your own skills (the owner approved them):');
    for (const s of own) lines.push(`- ${s.name}: ${s.description} (read AGENTS/${slug}/skills/${s.name}/SKILL.md before using it)`);
  }
  if (shared.length) {
    lines.push('Shared skills you may use:');
    for (const s of shared) lines.push(s.description ? `- ${s.name}: ${s.description}` : `- ${s.name}`);
  }
  return `\n--- Your skills ---\n${lines.map((l) => `${l}\n`).join('')}${SKILL_INSTRUCTION}\n--- End skills ---\n`;
}
