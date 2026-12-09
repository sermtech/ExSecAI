/**
 * The agent editor's Settings form, over the SAME agent.md text as the raw editor: one
 * field per frontmatter key, each edit replacing only its own line. The key list, the
 * kinds and the required/blank rules live here and nowhere else in the client; the server's
 * (`core/agent-pack-validate.js`) stay the authority and `agent-settings.test.ts` fails when
 * the two drift. Frontmatter is read the way `core/agent-file.js` reads it: flat
 * `key: value`, the value everything after the FIRST colon, CRLF or LF.
 */

/** The kinds an agent can have (server: `KINDS`). */
export const AGENT_KINDS = ['owner', 'specialist', 'system'];

export type SettingType = 'text' | 'select' | 'checkbox' | 'number' | 'color';

export interface SettingField {
  key: string;
  label: string;
  type: SettingType;
  /** A blank value is refused by the server (server: `VALUE_REQUIRED_KEYS`); the rest may be blank, meaning "none". */
  required: boolean;
  hint?: string;
  options?: string[];
}

/** One field per `PACK_KEYS` key, in the same order. */
export const AGENT_SETTING_FIELDS: SettingField[] = [
  { key: 'description', label: 'Description', type: 'text', required: true, hint: 'One line: what this agent is for' },
  { key: 'kind', label: 'Kind', type: 'select', required: true, options: AGENT_KINDS },
  { key: 'private', label: 'Private', type: 'checkbox', required: true, hint: 'Keeps this agent out of what other agents can see' },
  { key: 'budget_runs_per_week', label: 'Budget (wake-up runs per week)', type: 'number', required: true, hint: 'Must be above 0 while a wake key is set' },
  { key: 'wake_schedule', label: 'Wake schedule', type: 'text', required: false, hint: 'separate with ;' },
  { key: 'wake_email', label: 'Wake on email (query)', type: 'text', required: false, hint: 'Blank = never wakes on mail' },
  { key: 'wake_email_account', label: 'Email account', type: 'text', required: false, hint: 'Needed when "Wake on email" is set' },
  { key: 'wake_deadline_within', label: 'Wake when a deadline is within', type: 'text', required: false, hint: 'Blank = none' },
  { key: 'skills', label: 'Skills', type: 'text', required: false, hint: 'Blank = none' },
  { key: 'color', label: 'Color', type: 'color', required: true },
];

// Same block rule as core/agent-file.js (one byte-order mark before the block is allowed), with
// the three parts kept so an edit can put them back.
const BLOCK_RE = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/;

interface Block { head: string; parts: string[]; tail: string; rest: string }

function blockOf(text: string): Block | null {
  const m = BLOCK_RE.exec(text);
  if (!m) return null;
  // parts alternate line, separator, line, ... so joining them puts the block back byte for byte
  return { head: m[1], parts: m[2].split(/(\r?\n)/), tail: m[3], rest: text.slice(m[0].length) };
}

/** The key a frontmatter line sets, or null for a blank line, a comment or a line with no colon. */
function keyOf(line: string): string | null {
  const t = line.trim();
  if (!t || t.startsWith('#')) return null;
  const sep = t.indexOf(':');
  return sep === -1 ? null : t.slice(0, sep).trim() || null;
}

function indexesOf(block: Block, key: string): number[] {
  const at: number[] = [];
  for (let i = 0; i < block.parts.length; i += 2) if (keyOf(block.parts[i]) === key) at.push(i);
  return at;
}

/** Why the form cannot be used on this text, or null when every key sits on exactly one line. */
export function settingsProblem(text: string): string | null {
  const block = blockOf(text);
  if (!block) return 'This file has no frontmatter block (a --- section at the top), so the form has nothing to edit.';
  for (const { key } of AGENT_SETTING_FIELDS) {
    const n = indexesOf(block, key).length;
    if (n === 0) return `The frontmatter has no "${key}:" line.`;
    if (n > 1) return `"${key}" appears more than once in the frontmatter.`;
  }
  return null;
}

/** The frontmatter as key -> value (a repeated key keeps its last value, as the server reads it). */
export function readSettings(text: string): Record<string, string> {
  const block = blockOf(text);
  const out: Record<string, string> = {};
  if (!block) return out;
  for (let i = 0; i < block.parts.length; i += 2) {
    const key = keyOf(block.parts[i]);
    if (key) out[key] = block.parts[i].slice(block.parts[i].indexOf(':') + 1).trim();
  }
  return out;
}

/**
 * `text` with the `key:` line set to `value`; every other byte (other lines, key order, body,
 * CRLF or LF) is unchanged. Throws for a key the form does not know, a text without that line,
 * or a value with a line break.
 */
export function setSetting(text: string, key: string, value: string): string {
  if (!AGENT_SETTING_FIELDS.some((f) => f.key === key)) throw new Error(`unknown key "${key}"`);
  if (/[\r\n]/.test(value)) throw new Error(`the value of "${key}" cannot hold a line break`);
  const block = blockOf(text);
  if (!block) throw new Error('this file has no frontmatter block');
  const [at] = indexesOf(block, key);
  if (at === undefined) throw new Error(`the frontmatter has no "${key}:" line`);
  const indent = /^\s*/.exec(block.parts[at])![0];
  const v = value.trim();
  block.parts[at] = `${indent}${key}:${v ? ` ${v}` : ''}`;
  return `${block.head}${block.parts.join('')}${block.tail}${block.rest}`;
}
