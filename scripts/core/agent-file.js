/**
 * agent-file.js -- parse the text of an agent file (`AGENTS/<slug>/agent.md`):
 * the flat `---` frontmatter block and the prompt body. Pure: text in, data out.
 *
 * Frontmatter is read with a regex rather than a YAML library (no YAML dependency,
 * scripts/core/AGENTS.md). Flat `key: value` only -- no nesting, no block scalars;
 * a value is everything after the FIRST colon, so it may hold colons and `#`.
 * TASK frontmatter is a different convention (`parse-task.js#parseTaskField`).
 *
 * Readers: `agent-role.js` (load for a prompt), `agent-pack-validate.js` (rules),
 * `supervisor/app-index.js`.
 */

// Leading `---` block. Tolerates CRLF because every file in this repo is CRLF, and ONE
// byte-order mark before it: a Windows editor adds that invisible character on save, and it
// carries no content (the client's form reads the same way, lib/agent-settings.ts#BLOCK_RE).
const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/**
 * Split an agent file into its frontmatter map and its prompt body.
 * Never throws: a malformed block is simply not frontmatter (the validator reports it).
 *
 * @param {string} raw full file contents
 * @returns {{frontmatter: Record<string,string>, body: string}}
 */
export function parseAgentFile(raw) {
  const text = typeof raw === 'string' ? raw : '';
  const match = text.match(FRONTMATTER_RE);
  if (!match) return { frontmatter: {}, body: text };

  /** @type {Record<string,string>} */
  const frontmatter = {};
  for (const [key, value] of frontmatterEntries(match[1])) frontmatter[key] = value;

  return { frontmatter, body: text.slice(match[0].length).trim() };
}

/**
 * Every `key: value` line of the frontmatter, in order, repeats kept -- what
 * `parseAgentFile` folds into a map (where a repeated key keeps its last value) --
 * plus the lines it skips because they hold no colon. The validator refuses both.
 *
 * @param {string} raw full file contents
 * @returns {{ entries: Array<[string, string]>, stray: string[] } | null} null when there is no frontmatter block
 */
export function listFrontmatterEntries(raw) {
  const match = (typeof raw === 'string' ? raw : '').match(FRONTMATTER_RE);
  if (!match) return null;
  const stray = match[1].split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.includes(':'));
  return { entries: frontmatterEntries(match[1]), stray };
}

/**
 * @param {string} block the text between the --- lines
 * @returns {Array<[string, string]>}
 */
function frontmatterEntries(block) {
  /** @type {Array<[string, string]>} */
  const out = [];
  for (const line of block.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sep = trimmed.indexOf(':');
    if (sep === -1) continue;
    const key = trimmed.slice(0, sep).trim();
    const value = trimmed.slice(sep + 1).trim();
    if (key) out.push([key, value]);
  }
  return out;
}
