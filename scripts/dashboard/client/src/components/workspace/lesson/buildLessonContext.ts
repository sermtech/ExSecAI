import type { Block, Lesson } from '../../../lib/types/lesson';
import type { Selection } from './logic';

/**
 * Path of a lesson's on-disk record. With a baseDir (the workspace directory)
 * it is ABSOLUTE -- required when the editing agent runs at the project root
 * (the global chat) rather than with cwd = the workspace. Without it, relative
 * to the workspace (cwd = workspace dir).
 */
export function lessonFilePath(lesson: Lesson, baseDir?: string): string {
  const rel = `.exsecai/lessons/lessons/${lesson.id}.json`;
  if (!baseDir) return rel;
  return `${baseDir.replace(/\\/g, '/').replace(/\/$/, '')}/${rel}`;
}

// Matches the safety net (lessonEditSafety.validateLessonEdit): the invariant is
// that existing blocks are never deleted or reordered and keep their ids -- an
// append is safe and allowed. Saying "don't add" here (when the validator permits
// it) put generative "add a quiz" in a grey zone; state the real invariant instead.
const CONTRACT =
  'Keep every existing block (do not delete or reorder them) and preserve each existing block id; you may append a NEW block only if I explicitly ask. Keep the file valid JSON.';

function summarize(b: Block): string {
  switch (b.kind) {
    case 'paragraph': case 'heading': case 'callout': return (b.text || '').slice(0, 60);
    case 'list': return `${b.items.length} items`;
    case 'keyterms': return `${b.terms.length} terms`;
    case 'quiz': return (b.question || '').slice(0, 60);
    case 'flashcard': return b.front.slice(0, 60);
    case 'widget': return b.title || 'widget';
    case 'embed': return b.title || b.url || 'embed';
    default: return b.kind;
  }
}

const index = (blocks: Block[]): string =>
  blocks.map((b) => `- ${b.id} - ${b.kind}: ${summarize(b)}`).join('\n') || '- (none)';

/**
 * Build the context block seeded into the agent composer when the user asks to
 * change a selection. Mirrors buildSpaceChatContext: names the lesson file, the
 * target block(s), and the in-place edit contract, then the current source. This
 * text is INSERTED, not sent -- the user appends their instruction and sends.
 */
export function buildLessonContext(lesson: Lesson, sels: Selection[], baseDir?: string): string {
  const file = lessonFilePath(lesson, baseDir);
  const active = sels.length ? sels[sels.length - 1] : null;

  // Class scope: every block of the selected kind.
  if (active && active.scope === 'class') {
    const matches = lesson.blocks.filter((b) => b.kind === active.kind);
    return [
      `I'm looking at this lesson and want to change every ${active.kind} block.`,
      `Edit the file \`${file}\`: in its \`blocks\` array, change the fields of each block whose \`kind\` is "${active.kind}" in place. ${CONTRACT}`,
      `Matching blocks:`,
      index(matches),
      `\nMy change: `,
    ].join('\n');
  }

  // Element / block scope: a single targeted block.
  if (active && (active.scope === 'element' || active.scope === 'block')) {
    const block = lesson.blocks.find((b) => b.id === active.id);
    if (block) {
      return [
        `I'm looking at a block in this lesson and want to change it.`,
        `Edit the file \`${file}\`: find the block with id "${block.id}" in its \`blocks\` array and change its fields in place. ${CONTRACT}`,
        `Block "${active.label}" (kind: ${block.kind}). Current source:`,
        '```json',
        JSON.stringify(block, null, 2),
        '```',
        `\nMy change: `,
      ].join('\n');
    }
  }

  // Lesson / course scope (or no live block): the whole lesson.
  return [
    `I'm looking at the lesson "${lesson.title}" and want to change it.`,
    `Its blocks live in \`${file}\` under the \`blocks\` array. Edit any block's fields in place. ${CONTRACT}`,
    `Blocks:`,
    index(lesson.blocks),
    `\nMy change: `,
  ].join('\n');
}

// A one-line standing grounding for FREE-FORM dock chat (no selection): tells the
// agent that the dashboard Lessons page is backed by the lesson's JSON file, and
// that HTML files (teach-pro) are a separate artifact the page does not render.
// Without this, a plain "add a quiz" edits whatever the agent finds (often an
// HTML lesson) and nothing shows on the Lessons page.
export function buildLessonGrounding(lesson: Lesson, baseDir?: string): string {
  const file = lessonFilePath(lesson, baseDir);
  return [
    `[Lessons context] You are editing the lesson "${lesson.title}" shown on the ExSecAI dashboard Lessons page.`,
    `Its content lives as JSON blocks in \`${file}\` -- to change what appears on the page, edit that file's \`blocks\` array in place (keep existing block ids and order, append new blocks as needed, keep valid JSON).`,
    `Do NOT edit HTML files under LESSONS/ -- those are a separate teach-pro artifact the dashboard does not render, so edits there will not show on the Lessons page.`,
  ].join(' ');
}

// Prepend the grounding, unless there is no grounding or the message already
// carries the lesson path (i.e. one built by buildLessonContext via "Ask agent").
// The CALLER decides WHEN to ground (e.g. once per lesson per mount) -- doing it
// off message count is wrong because the workspace-agent session persists
// history, so a returning user's first free-form message is never "the first".
export function groundLessonPrompt(text: string, grounding: string | undefined): string {
  if (!grounding) return text;
  if (text.includes('.exsecai/lessons/lessons/')) return text;
  return `${grounding}\n\n${text}`;
}
