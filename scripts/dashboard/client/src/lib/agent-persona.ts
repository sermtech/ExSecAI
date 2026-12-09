/**
 * The Edit persona drawer's model over the SAME agent.md text as the raw editor: the body's five
 * sections (`## Persona`, `## Goals`, `## Rules`, `## Do without asking`, `## Ask me first`, see
 * docs/architecture/agent-pack.md) and the wake and skills frontmatter keys. Frontmatter edits go
 * through `agent-settings.ts#setSetting`; this file adds the body.
 *
 * `applyPersona` rewrites ONLY what differs from what `parsePersona` read: every other byte (other
 * sections, unknown sections, key order, line endings, a byte-order mark, the blank lines around a
 * section) stays as it was, so parse followed by apply with no edit returns the identical text. The
 * server's validator stays the authority on whether the result is a valid pack.
 */
import { readSettings, setSetting } from './agent-settings';

/** The list sections: one row per bullet in the drawer. */
export const LIST_SECTIONS = ['Goals', 'Rules', 'Do without asking', 'Ask me first'] as const;
/** The body sections the drawer edits, in the order it shows them. */
export const PERSONA_SECTIONS = ['Persona', ...LIST_SECTIONS] as const;
export type PersonaSection = (typeof PERSONA_SECTIONS)[number];

/** Frontmatter keys of the drawer's Wake-ups section. */
export const WAKE_KEYS = ['wake_schedule', 'wake_email', 'wake_email_account', 'wake_deadline_within', 'budget_runs_per_week'] as const;
/** The frontmatter key of the drawer's Skills section. */
export const SKILLS_KEY = 'skills';

/**
 * A section as the drawer edits it. `list` is a section made only of bullet lines (or empty);
 * `text` is anything else (the Persona, or a list section the owner wrote as prose), edited as one
 * textarea. An edit keeps the kind it was read with.
 */
export type SectionValue = { kind: 'list'; items: string[] } | { kind: 'text'; text: string };

export interface PersonaDoc {
  /** null = the file has no such section. */
  sections: Record<PersonaSection, SectionValue | null>;
  /** Every frontmatter key as `readSettings` reads it. */
  settings: Record<string, string>;
}

export interface PersonaEdit {
  sections?: Partial<Record<PersonaSection, SectionValue>>;
  settings?: Record<string, string>;
}

const BULLET = /^([-*+])[ \t]+(\S.*)$/;
const FENCE = /^[ \t]*(```|~~~)/;
const BOUNDARY = /^#{1,2}[ \t]+(.*?)[ \t]*\r?$/;

/** The lines of `text`, each with its own line ending, so joining them gives `text` back. */
function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

const contentOf = (line: string) => line.replace(/\r?\n$/, '');

/** The first line after the frontmatter block (0 when the file has none). */
function bodyStart(lines: string[]): number {
  if (lines.length === 0 || contentOf(lines[0]).replace(/^\uFEFF/, '').trimEnd() !== '---') return 0;
  for (let i = 1; i < lines.length; i++) if (contentOf(lines[i]).trimEnd() === '---') return i + 1;
  return 0;
}

interface Located { head: number; end: number }

/** Where each `## <Name>` section sits: its heading line and the line the next `#`/`##` heading starts on. */
function locate(lines: string[]): Map<string, Located> {
  const found = new Map<string, Located>();
  let open: { name: string; head: number } | null = null;
  let fenced = false;
  for (let i = bodyStart(lines); i < lines.length; i++) {
    const line = contentOf(lines[i]);
    if (FENCE.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = BOUNDARY.exec(line);
    if (!m) continue;
    if (open && !found.has(open.name)) found.set(open.name, { head: open.head, end: i });
    open = line.startsWith('##') ? { name: m[1], head: i } : null;
  }
  if (open && !found.has(open.name)) found.set(open.name, { head: open.head, end: lines.length });
  return found;
}

const normalizeText = (t: string) => t.replace(/\r\n/g, '\n').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');

interface Split { lead: string; core: string; trail: string }

/** A section body split into the blank lines before it, its content, and what follows it. */
function splitBody(body: string): Split {
  const lead = /^(?:[ \t]*\r?\n)*/.exec(body)![0];
  const rest = body.slice(lead.length);
  const core = rest.replace(/\s+$/, '');
  return { lead, core, trail: rest.slice(core.length) };
}

function valueOf(name: PersonaSection, core: string): SectionValue {
  if (name !== 'Persona') {
    const rows = core === '' ? [] : core.split(/\r?\n/);
    const items: string[] = [];
    let bullets = true;
    for (const row of rows) {
      if (row.trim() === '') continue;
      const m = BULLET.exec(row);
      if (!m) { bullets = false; break; }
      items.push(m[2].trimEnd());
    }
    if (bullets) return { kind: 'list', items };
  }
  return { kind: 'text', text: normalizeText(core) };
}

const isEmpty = (v: SectionValue) => (v.kind === 'list' ? v.items.every((i) => i.trim() === '') : normalizeText(v.text) === '');

function sameValue(a: SectionValue | null, b: SectionValue): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === 'text' && b.kind === 'text') return a.text === normalizeText(b.text);
  if (a.kind === 'list' && b.kind === 'list') {
    const next = b.items.map((i) => i.trim()).filter(Boolean);
    return a.items.length === next.length && a.items.every((x, i) => x === next[i]);
  }
  return false;
}

/** What the drawer shows for `text`. */
export function parsePersona(text: string): PersonaDoc {
  const lines = linesOf(text);
  const where = locate(lines);
  const sections = {} as PersonaDoc['sections'];
  for (const name of PERSONA_SECTIONS) {
    const at = where.get(name);
    sections[name] = at ? valueOf(name, splitBody(lines.slice(at.head + 1, at.end).join('')).core) : null;
  }
  return { sections, settings: readSettings(text) };
}

const eolOf = (text: string) => (/\r\n/.test(text) ? '\r\n' : '\n');

function coreOf(value: SectionValue, original: string, eol: string): string {
  if (value.kind === 'text') return normalizeText(value.text).split('\n').join(eol);
  const marker = BULLET.exec(original.split(/\r?\n/).find((r) => BULLET.test(r)) ?? '')?.[1] ?? '-';
  return value.items.map((i) => i.trim()).filter(Boolean).map((i) => `${marker} ${i}`).join(eol);
}

function replaceSection(text: string, name: PersonaSection, value: SectionValue): string {
  const eol = eolOf(text);
  const lines = linesOf(text);
  const at = locate(lines).get(name);
  if (!at) {
    const core = coreOf(value, '', eol);
    if (core === '') return text;
    const gap = text === '' ? '' : `${text.endsWith('\n') ? '' : eol}${eol}`;
    return `${text}${gap}## ${name}${eol}${core}${eol}`;
  }
  const body = lines.slice(at.head + 1, at.end).join('');
  const { lead, core: was, trail } = splitBody(body);
  const core = coreOf(value, body, eol);
  // The line ending that closed the old last line goes with it when the section is emptied.
  let next = core === '' && was !== '' ? `${lead}${trail.replace(/^\r?\n/, '')}` : `${lead}${core}${trail}`;
  // A section that is not last must still end its last line, or it would run into the next heading.
  if (core !== '' && at.end < lines.length && !next.endsWith('\n')) next += eol;
  // A heading at the very end of the file has no line ending to put the content after.
  const head = lines[at.head];
  const headEnd = head.endsWith('\n') ? '' : eol;
  return [...lines.slice(0, at.head), head, next === '' ? '' : headEnd + next, ...lines.slice(at.end)].join('');
}

/**
 * `text` with the edits applied and every untouched byte kept. A section or setting equal to what
 * `parsePersona` reads is left alone. Throws for a setting the file has no line for, or a section
 * edit of another kind than the one read.
 */
export function applyPersona(text: string, edit: PersonaEdit): string {
  const cur = parsePersona(text);
  let out = text;
  for (const [key, value] of Object.entries(edit.settings ?? {})) {
    if (value.trim() !== (cur.settings[key] ?? '')) out = setSetting(out, key, value);
  }
  for (const name of PERSONA_SECTIONS) {
    const value = edit.sections?.[name];
    if (!value) continue;
    const was = cur.sections[name];
    if (was && was.kind !== value.kind) throw new Error(`the "${name}" section is a ${was.kind}, not a ${value.kind}`);
    if (was === null ? isEmpty(value) : sameValue(was, value)) continue;
    out = replaceSection(out, name, value);
  }
  return out;
}
