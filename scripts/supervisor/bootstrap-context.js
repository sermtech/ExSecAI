import fs from 'fs';
import path from 'path';
import { readAdvancedSettings } from '../core/file-ops.js';
import { DEFAULT_SETTINGS } from '../core/default-settings.js';

const MAX_FILE_CHARS = 8000;
const HEAD_RATIO = 0.70;
const TAIL_RATIO = 0.20;

/**
 * Whole-block character budget for loadBootstrapContext, read from
 * CONFIG/advanced-settings.json#context_budget_chars (readAdvancedSettings).
 * This is the ONE definition of the default -- do not restate it elsewhere.
 */
export const DEFAULT_CONTEXT_BUDGET_CHARS = 20000;

function resolveContextBudget(settings) {
  const value = settings && settings.context_budget_chars;
  return (typeof value === 'number' && Number.isFinite(value) && value > 0)
    ? value
    : DEFAULT_CONTEXT_BUDGET_CHARS;
}

/** Read a file whole, with no per-file truncation. '' if missing or unreadable. */
function readFull(filePath) {
  if (!fs.existsSync(filePath)) return '';
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

/** Head-only cut at a line boundary, keeping up to maxChars from the start. */
function headOnly(content, maxChars) {
  if (maxChars <= 0) return '';
  if (content.length <= maxChars) return content;
  const lines = content.split('\n');
  let len = 0;
  let end = 0;
  for (let i = 0; i < lines.length; i++) {
    const lineLen = lines[i].length + 1;
    if (len + lineLen > maxChars) break;
    len += lineLen;
    end = i + 1;
  }
  return lines.slice(0, end).join('\n');
}

/** Joined between surviving parts by loadBootstrapContext; costs budget. */
const PART_SEPARATOR = '\n\n---\n\n';

/**
 * Fit named file contents into a character budget, in profile order -- which IS
 * priority order, first is most important.
 *
 * ONE greedy pass, and it is deliberately not cleverer than that: each file is
 * taken whole while the budget allows, the FIRST file that does not fit is cut
 * to a head at a line boundary with whatever budget remains, and every file
 * after that is dropped whole and named. There is no tail-keeping and no
 * second pass that shrinks earlier files to rescue later ones: a profile is an
 * ordered statement of what matters most, so spending the budget top-down is
 * the behaviour that matches the declaration.
 *
 * The budget bounds FILE CONTENT plus the separators between surviving parts.
 * loadBootstrapContext's wrapper lines and its one-line dropped-files notice
 * are added on top and together add under 200 chars -- small, bounded, and
 * worth it, because a silently missing file is the failure this exists to stop.
 *
 * @returns {{parts: string[], dropped: string[]}} dropped names the casualties
 */
function fitToBudget(entries, budget) {
  const separatorCost = Math.max(0, entries.length - 1) * PART_SEPARATOR.length;
  const totalLen = entries.reduce((sum, e) => sum + e.content.length, 0);
  if (totalLen + separatorCost <= budget) {
    return { parts: entries.map(e => e.content), dropped: [] };
  }

  let remaining = budget - separatorCost;
  const parts = [];
  const dropped = [];
  for (const entry of entries) {
    if (remaining <= 0) {
      dropped.push(entry.name);
      continue;
    }
    if (entry.content.length <= remaining) {
      parts.push(entry.content);
      remaining -= entry.content.length;
    } else {
      parts.push(headOnly(entry.content, remaining));
      remaining = 0;
    }
  }
  return { parts, dropped };
}

/**
 * Default profiles used when settings have none. RE-EXPORTED from
 * default-settings.js, never restated: this file and that one held byte-identical
 * copies until 2026-09-16, which is the arrangement that lets two copies start
 * disagreeing without anything failing.
 */
export const DEFAULT_CONTEXT_PROFILES = DEFAULT_SETTINGS.context_profiles;

/**
 * Read and optionally truncate a file.
 * Truncation splits at line boundaries: 70% head, 20% tail.
 */
function readTruncated(filePath) {
  if (!fs.existsSync(filePath)) return '';
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    if (content.length <= MAX_FILE_CHARS) return content;

    const lines = content.split('\n');
    const headChars = Math.floor(MAX_FILE_CHARS * HEAD_RATIO);
    const tailChars = Math.floor(MAX_FILE_CHARS * TAIL_RATIO);

    // Collect head lines
    let headLen = 0;
    let headEnd = 0;
    for (let i = 0; i < lines.length; i++) {
      if (headLen + lines[i].length + 1 > headChars) break;
      headLen += lines[i].length + 1;
      headEnd = i + 1;
    }

    // Collect tail lines
    let tailLen = 0;
    let tailStart = lines.length;
    for (let i = lines.length - 1; i >= headEnd; i--) {
      if (tailLen + lines[i].length + 1 > tailChars) break;
      tailLen += lines[i].length + 1;
      tailStart = i;
    }

    const head = lines.slice(0, headEnd).join('\n');
    const tail = lines.slice(tailStart).join('\n');
    return head + '\n\n[...truncated...]\n\n' + tail;
  } catch {
    return '';
  }
}

/**
 * Load SKILL.md docs for an array of skill names.
 * Searches .pi/skills/ and .claude/skills/ directories.
 * Silently skips missing skills (for user-facing surfaces like Live Assist).
 * @param {string[]} skillNames
 * @param {string} projectRoot
 * @param {number} [maxChars] - optional per-skill char limit (uses readTruncated's MAX_FILE_CHARS if omitted)
 * @returns {string} Formatted markdown with skill documentation, or '' if none found
 */
export function loadSkillDocs(skillNames, projectRoot, maxChars) {
  if (!skillNames || skillNames.length === 0) return '';
  const root = projectRoot || process.cwd();
  const searchDirs = [
    path.join(root, '.pi', 'skills'),
    path.join(root, '.claude', 'skills'),
  ];
  const docs = [];
  for (const name of skillNames) {
    for (const dir of searchDirs) {
      const skillDir = path.join(dir, name);
      if (!fs.existsSync(skillDir)) continue;
      let skillPath = path.join(skillDir, 'SKILL.md');
      if (!fs.existsSync(skillPath)) {
        const files = fs.readdirSync(skillDir).filter(f => f.startsWith('SKILL') && f.endsWith('.md'));
        if (files.length === 0) continue;
        skillPath = path.join(skillDir, files[0]);
      }
      let content = readTruncated(skillPath);
      if (maxChars && content.length > maxChars) {
        content = content.slice(0, maxChars) + '\n[...truncated]';
      }
      docs.push(`### Skill: ${name}\n${content}`);
      break; // first match wins
    }
  }
  return docs.join('\n\n');
}

/**
 * Load bootstrap context for a given profile name or direct file list.
 *
 * @param {string|string[]} profileNameOrFiles - profile name ('full', 'light', 'none') or array of relative file paths
 * @param {string} projectRoot - project root directory (required)
 * @returns {string} concatenated context string, or empty string if profile has no files
 */
export function loadBootstrapContext(profileNameOrFiles, projectRoot) {
  const root = projectRoot || process.cwd();
  const settings = readAdvancedSettings(root);
  const profiles = settings.context_profiles || DEFAULT_CONTEXT_PROFILES;

  let files;
  if (Array.isArray(profileNameOrFiles)) {
    files = profileNameOrFiles;
  } else {
    const profile = profiles[profileNameOrFiles] || profiles['full'];
    files = profile.files || [];
  }

  if (files.length === 0) return '';

  const all = files.map(f => ({
    name: path.basename(f),
    content: readFull(path.resolve(root, f)),
  }));
  // A profile file that is not on disk is NAMED, not silently skipped. A
  // profile is a declaration of what the agent should know; when one of those
  // files is absent the agent must learn that it is absent, or it will answer
  // confidently from the rest. This is the same failure the budget notice
  // below prevents, arriving by a different route -- and it is not
  // hypothetical: the `full` profile points at a GENERATED file (APP-MAP.md),
  // which does not exist until scripts/gen-app-map.mjs has been run once.
  const missing = all.filter(e => e.content.length === 0).map(e => e.name);
  const entries = all.filter(e => e.content.length > 0);

  const budget = resolveContextBudget(settings);
  const { parts, dropped } = entries.length > 0
    ? fitToBudget(entries, budget)
    : { parts: [], dropped: [] };

  const notices = [];
  if (dropped.length > 0) {
    notices.push(`dropped ${dropped.join(', ')} (over ${budget} char budget) - ask memory_search for it`);
  }
  if (missing.length > 0) {
    notices.push(`${missing.join(', ')} not found on this data root`);
  }
  if (parts.length === 0 && notices.length === 0) return '';

  let body = parts.join(PART_SEPARATOR);
  for (const notice of notices) {
    body += `\n\n[bootstrap: ${notice}]`;
  }
  return '\n--- Bootstrap Context ---\n' + body + '\n--- End Bootstrap Context ---\n';
}


