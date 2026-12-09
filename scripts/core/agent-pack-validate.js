/**
 * agent-pack-validate.js -- the ONE set of rules for an agent pack's `agent.md`.
 *
 * Pure: text in, findings out. No file system, no clock, no environment; the
 * caller reads the file and lists the installed skills. Every rule is a finding
 * `{ level, file, where, message }`:
 *   - level 'error'   -- the pack must not load (fail fast; owner decisions in
 *                        interviews/agents-fail-fast.md);
 *   - level 'warning' -- shown, but the agent still runs (a listed skill that is
 *                        not installed: the owner chose a visible degradation).
 *
 * Format doc: docs/architecture/agent-pack.md. Its key table is drift-tested
 * against PACK_KEYS / VALUE_REQUIRED_KEYS / KINDS (test/agent-pack-format.test.js).
 */
import { parseAgentFile, listFrontmatterEntries } from './agent-file.js';
import { assertSchedule } from './schedule-parser.js';
import { assertArrivalTimeQuery } from './trigger-parser.js';
import { isPlainSegment } from './safe-path.js';

/**
 * Every key an agent.md must carry, in the documented order. NOT here: `harness` and
 * `model` -- they belong to each chat (Pi or Claude Code, picked per chat; owner
 * 2026-11-17). Wake-ups and Live Assist run on Pi because those engines run only Pi.
 */
export const PACK_KEYS = [
  'description', 'kind', 'private', 'budget_runs_per_week',
  'wake_schedule', 'wake_email', 'wake_email_account', 'wake_deadline_within', 'skills', 'color',
];

/** Keys that may not be blank. The rest may be blank, which means "none". */
export const VALUE_REQUIRED_KEYS = ['description', 'kind', 'private', 'budget_runs_per_week', 'color'];

export const KINDS = ['owner', 'specialist', 'system'];

export const BODY_SECTIONS = ['Persona', 'Rules', 'Goals', 'Do without asking', 'Ask me first'];

const FILE = 'agent.md';

/**
 * Whether a folder name in AGENTS/ may be a pack. The ONE rule for what is skipped there: a
 * name starting with `_` (`_archive`) or with a dot (`.obsidian`, `.git`: a tool's folder) is
 * not a pack, is never listed and is never reported as a broken one.
 * @param {string} name
 */
export const isPackFolderName = (name) => !/^[._]/.test(name);

/**
 * Why a slug cannot name a pack, or null when it can. The ONE slug rule: the path
 * helpers in agent-pack.js refuse a slug before building a path from it.
 * @param {unknown} slug
 * @returns {string | null}
 */
export function slugProblem(slug) {
  if (!isPlainSegment(slug) || !isPackFolderName(slug)) {
    return `"${slug}" is not a pack name (letters, digits, . _ -; not starting with _ or a dot)`;
  }
  return null;
}

/** "YYYY-MM-DD" that is a real calendar date. @param {string} s */
export function isIsoDate(s) {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * @param {{ slug: string, agentText: string, availableSkills: string[] | null, maxBodyChars: number }} input
 *   availableSkills: installed skill names, or null when this caller does not check skills
 *   (the loader: a missing skill never stops an agent, so it is reported elsewhere).
 *   maxBodyChars: the `agent_role_max_chars` setting, the same cap `loadAgentRole` applies.
 * @returns {Array<{ level: 'error'|'warning', file: string, where: string, message: string }>}
 * @throws TypeError when availableSkills or maxBodyChars is missing (a caller bug, not a pack problem)
 */
export function validatePack({ slug, agentText, availableSkills, maxBodyChars }) {
  if (availableSkills !== null && !Array.isArray(availableSkills)) {
    throw new TypeError('validatePack: availableSkills must be the array of installed skill names, or null to skip the skills check');
  }
  if (!Number.isInteger(maxBodyChars) || maxBodyChars <= 0) {
    throw new TypeError('validatePack: maxBodyChars must be the agent_role_max_chars setting');
  }
  const findings = [];
  const err = (where, message) => findings.push({ level: 'error', file: FILE, where, message });
  const warn = (where, message) => findings.push({ level: 'warning', file: FILE, where, message });

  const badSlug = slugProblem(slug);
  if (badSlug) err('slug', badSlug);

  const listed = listFrontmatterEntries(agentText);
  if (!listed) {
    err('frontmatter', 'no frontmatter: agent.md must start with a --- block holding every key');
    return findings;
  }
  const { entries, stray } = listed;
  for (const line of stray) err('frontmatter', `"${line}" is not a key: value line`);

  const seen = new Set();
  for (const [key] of entries) {
    if (seen.has(key)) err(key, `"${key}" appears more than once`);
    seen.add(key);
    if (!PACK_KEYS.includes(key)) err(key, `unknown key "${key}" (allowed: ${PACK_KEYS.join(', ')})`);
  }
  for (const key of PACK_KEYS) {
    if (!seen.has(key)) err(key, `missing key "${key}" (every key must be present; blank means none where allowed)`);
  }

  const { frontmatter: fm, body } = parseAgentFile(agentText);
  for (const key of VALUE_REQUIRED_KEYS) {
    if (seen.has(key) && !fm[key]) err(key, `"${key}" needs a value`);
  }

  if (fm.kind && !KINDS.includes(fm.kind)) err('kind', `kind "${fm.kind}" is not one of ${KINDS.join(', ')}`);
  if (fm.private && !['true', 'false'].includes(fm.private)) err('private', `private must be true or false, not "${fm.private}"`);
  if (fm.color && !/^#[0-9a-fA-F]{6}$/.test(fm.color)) err('color', `color must be #rrggbb, not "${fm.color}"`);

  const schedules = (fm.wake_schedule || '').split(';').map((s) => s.trim()).filter(Boolean);
  if (fm.wake_schedule && !schedules.length) {
    err('wake_schedule', `"${fm.wake_schedule}" holds no schedule; leave it blank for none`);
  }
  const waking = schedules.length > 0 || Boolean(fm.wake_email) || Boolean(fm.wake_deadline_within);
  if (fm.budget_runs_per_week) {
    if (!/^\d+$/.test(fm.budget_runs_per_week)) {
      err('budget_runs_per_week', `budget_runs_per_week must be a whole number, not "${fm.budget_runs_per_week}"`);
    } else if (waking && Number(fm.budget_runs_per_week) === 0) {
      err('budget_runs_per_week', 'budget_runs_per_week must be above 0 while a wake_ key is set');
    }
  }

  {
    for (const entry of schedules) {
      if (/^RRULE/i.test(entry)) {
        err('wake_schedule', `"${entry}": RRULE is not allowed here (RRULE contains ;, the entry separator)`);
        continue;
      }
      try { assertSchedule(entry); } catch (e) { err('wake_schedule', `"${entry}": ${e.message}`); }
    }
  }
  if (fm.wake_email) {
    try { assertArrivalTimeQuery(fm.wake_email); } catch (e) { err('wake_email', e.message); }
  }
  if (fm.wake_email && !fm.wake_email_account) {
    err('wake_email_account', 'wake_email_account is required when wake_email is set (the Gmail account the trigger watches)');
  }
  if (fm.wake_email_account && !fm.wake_email) {
    err('wake_email_account', 'wake_email_account must be blank when wake_email is blank');
  }
  if (fm.wake_email_account && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fm.wake_email_account)) {
    err('wake_email_account', `wake_email_account must be an email address, not "${fm.wake_email_account}"`);
  }
  if (fm.wake_deadline_within && !/^\d+d$/.test(fm.wake_deadline_within)) {
    err('wake_deadline_within', `wake_deadline_within must look like 3d, not "${fm.wake_deadline_within}"`);
  }

  if (fm.skills && availableSkills) {
    const missing = fm.skills.split(',').map((s) => s.trim()).filter(Boolean)
      .filter((s) => !availableSkills.includes(s));
    if (missing.length) warn('skills', `not installed: ${missing.join(', ')} (the agent runs without them)`);
  }

  checkBody(body, fm.kind, maxBodyChars, err);
  return findings;
}

/**
 * @param {string} body
 * @param {string | undefined} kind
 * @param {number} maxBodyChars
 * @param {(where: string, message: string) => void} err
 */
function checkBody(body, kind, maxBodyChars, err) {
  if (body.length > maxBodyChars) {
    err('body', `body is ${body.length} chars, over the agent_role_max_chars limit of ${maxBodyChars}`);
  }
  const firstLine = body.split(/\r?\n/).find((l) => l.trim()) || '';
  if (!/^# Agent: \S/.test(firstLine)) err('body', 'the body must start with "# Agent: <Name>"');

  const heads = [...body.matchAll(/^## (.+?)\s*$/gm)];
  const names = heads.map((m) => m[1]);
  if (names.join('|') !== BODY_SECTIONS.join('|')) {
    err('sections', `sections must be exactly ${BODY_SECTIONS.map((s) => `"## ${s}"`).join(', ')} in order; found ${names.map((s) => `"## ${s}"`).join(', ') || 'none'}`);
    return;
  }
  heads.forEach((m, i) => {
    const end = i + 1 < heads.length ? heads[i + 1].index : body.length;
    const content = body.slice(m.index + m[0].length, end).trim();
    if (!content) err(`section:${m[1]}`, `section "${m[1]}" is empty`);
    if (m[1] === 'Goals' && kind === 'owner' && content
        && !(content.match(/\b\d{4}-\d{2}-\d{2}\b/g) || []).some(isIsoDate)) {
      err('section:Goals', 'an owner\'s Goals needs at least one goal with a real ISO date (YYYY-MM-DD)');
    }
  });
}
