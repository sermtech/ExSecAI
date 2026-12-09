// Pure, framework-free logic for the Lesson View (faithful port of the
// "Lesson View.dc.html" design). Kept separate from the React tree so it is
// unit-testable. Mirrors the chip/scope/preview/widget behavior of the design's
// Component class.

export type BlockKind =
  | 'title' | 'paragraph' | 'heading' | 'callout' | 'list'
  | 'keyterms' | 'image' | 'video' | 'widget' | 'quiz' | 'flashcard' | 'embed' | 'drawing';

export type Scope = 'element' | 'class' | 'block' | 'lesson' | 'course';

export interface Selection {
  /** Stable id of the selected element (a lesson block or sub-element). */
  id: string;
  kind: BlockKind;
  /** Human label shown in the breadcrumb / chip at element scope. */
  label: string;
  scope: Scope;
  /** Title of the enclosing section ([data-block]) if any. */
  blockTitle?: string;
  /** Number of elements the class scope matches (this element included). */
  classCount: number;
}

/** Scope pills, in display order: [id, label, hint]. */
export const SCOPES: ReadonlyArray<readonly [Scope, string, string]> = [
  ['element', 'Element', 'this one'],
  ['class', 'Class', 'all like this'],
  ['block', 'Block', 'this section'],
  ['lesson', 'Lesson', 'whole lesson'],
  ['course', 'Course', 'whole course'],
] as const;

const PLURALS: Record<string, string> = {
  paragraph: 'paragraphs', heading: 'headings', callout: 'callouts',
  keyterms: 'key-term blocks', image: 'images', video: 'videos',
  widget: 'widgets', quiz: 'quizzes', flashcard: 'flashcards',
  embed: 'embeds', list: 'lists', title: 'titles',
};

export function plural(kind: string): string {
  return PLURALS[kind] || `${kind}s`;
}

/** The chip label shown in the dock's context row for a selection. */
export function chipLabel(sel: Selection): string {
  switch (sel.scope) {
    case 'class': return `All ${plural(sel.kind)} (${sel.classCount})`;
    case 'lesson': return 'Whole lesson';
    case 'course': return 'Whole course';
    case 'block': return sel.blockTitle ? `Section: ${sel.blockTitle}` : sel.label;
    default: return sel.label;
  }
}

/** The one-line preview under the scope pills in the floating scope bar. */
export function scopePreview(sel: Selection): string {
  switch (sel.scope) {
    case 'class': return `${sel.classCount} matching elements`;
    case 'lesson': return 'Entire lesson';
    case 'course': return 'All lessons in course';
    case 'block': return sel.blockTitle ? `"${sel.blockTitle}" section` : '1 element';
    default: return '1 element';
  }
}

