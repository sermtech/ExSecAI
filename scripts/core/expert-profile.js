/**
 * expert-profile.js -- the view of one agent pack the Expert page and the agents
 * routes show: its prompt body, its frontmatter and the shared skills it lists.
 *
 * Agents are pack folders (`AGENTS/<slug>/agent.md`, docs/architecture/agent-pack.md);
 * `agent-role.js#loadAgentRole` reads and validates them. The old flat-file keys
 * `extends`, `domain`, `directory`, `harness` and `model` are not pack keys (the
 * validator refuses them), so this module no longer resolves them (owner decisions
 * 2026-11-17, interviews/agents-fail-fast.md).
 *
 * It also holds `isSafeFileName`, and re-exports `isPlainSegment` (defined in
 * safe-path.js) for its existing importers.
 */
import { loadAgentRole } from './agent-role.js';
import { isPlainSegment } from './safe-path.js';

/** Trim to a real string, or null. Blank is not a value. */
function str(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/** Comma-separated list -> trimmed array, blanks dropped. */
function list(v) {
  const s = str(v);
  return s === null ? [] : s.split(',').map((x) => x.trim()).filter(Boolean);
}

// isPlainSegment moved to safe-path.js (agent-pack-validate.js needs it without importing
// this module, which loads agents). Re-exported here for its existing importers.
export { isPlainSegment };

/**
 * One safe FILE name inside a knowledge domain.
 *
 * Deliberately looser than `isPlainSegment`, which is right for a folder name we
 * control (`health`, `faith-ministry`) and wrong for a filename we do not:
 * measured on the live root, 223 of 431 knowledge files carry a space,
 * apostrophe, comma or parenthesis, so the folder rule made 52 percent of the
 * corpus unreadable through the API.
 *
 * The excluded set is exactly what Windows forbids in a filename plus the two
 * that matter for safety here: separators (traversal) and `:` (NTFS alternate
 * data streams). Trailing dots and spaces are refused because Windows silently
 * trims them, so `report.md ` and `report.md` would name the same file while
 * comparing as different strings.
 *
 * @param {unknown} v
 * @returns {boolean}
 */
export function isSafeFileName(v) {
  if (typeof v !== 'string' || v === '' || v === '.' || v === '..') return false;
  // A `..` INSIDE a name ("Here's why..txt", "It's gone... in 262 minutes.txt")
  // cannot traverse once separators are refused below, and 10 real files depend
  // on that. Only the whole-name `..` above is traversal.
  // eslint-disable-next-line no-control-regex
  if (/[\\/:*?"<>|\x00-\x1f]/.test(v)) return false;
  return !/[. ]$/.test(v);
}

/**
 * @param {string} agentsDir the AGENTS directory
 * @param {string} name the pack slug
 * @returns {{name: string, body: string, frontmatter: Record<string,string>, skills: string[]}}
 * @throws whatever `loadAgentRole` throws: a missing or invalid pack, or an old flat file.
 */
export function resolveExpertProfile(agentsDir, name) {
  const { frontmatter, body } = loadAgentRole(agentsDir, name);
  return { name, body, frontmatter, skills: list(frontmatter.skills) };
}
