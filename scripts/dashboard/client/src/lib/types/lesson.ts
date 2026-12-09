// Client mirror of the server Lesson View block schema (lesson-blocks.js) and
// document model (lesson-store.js). The block union is the source of truth for
// rendering; the server validates on every write, so these types stay in
// lockstep with lesson-blocks.js field lists.

export type BlockKind =
  | 'paragraph' | 'heading' | 'callout' | 'list' | 'keyterms'
  | 'image' | 'video' | 'widget' | 'quiz' | 'flashcard' | 'embed' | 'drawing';

// An Excalidraw scene ({ elements, appState, files, ... }). Kept loose -- the
// Excalidraw component owns the exact shape; we only persist and restore it.
export interface DrawingScene {
  type?: string;
  version?: number;
  source?: string;
  elements: unknown[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
  [k: string]: unknown;
}

export type Trust = 'trusted' | 'untrusted';

interface BaseBlock { id: string; kind: BlockKind; }

export interface ParagraphBlock extends BaseBlock { kind: 'paragraph'; text: string; }
export interface HeadingBlock extends BaseBlock { kind: 'heading'; text: string; level?: 2 | 3; }
export interface CalloutBlock extends BaseBlock { kind: 'callout'; text: string; label?: string; }
export interface ListBlock extends BaseBlock { kind: 'list'; items: string[]; ordered?: boolean; }
export interface KeyTerm { term: string; def: string; }
export interface KeyTermsBlock extends BaseBlock { kind: 'keyterms'; terms: KeyTerm[]; }
export interface ImageBlock extends BaseBlock { kind: 'image'; src?: string; alt?: string; caption?: string; }
export interface VideoBlock extends BaseBlock { kind: 'video'; src?: string; title?: string; duration?: string; }
export interface WidgetBlock extends BaseBlock {
  kind: 'widget'; html: string; css?: string; js?: string; title?: string;
  trust: Trust; state?: Record<string, unknown>;
}
export interface QuizOption { text: string; correct?: boolean; }
export interface QuizBlock extends BaseBlock { kind: 'quiz'; question: string; options: QuizOption[]; multi?: boolean; }
export interface FlashcardBlock extends BaseBlock { kind: 'flashcard'; front: string; back: string; }
export interface EmbedBlock extends BaseBlock {
  kind: 'embed'; url?: string; html?: string; css?: string; js?: string;
  title?: string; subtitle?: string; trust?: Trust; state?: Record<string, unknown>;
}
// An Excalidraw drawing block: link to a workspace .excalidraw file by name
// (single source of truth, edits propagate) or embed a scene snapshot.
export interface DrawingBlock extends BaseBlock {
  kind: 'drawing'; mode: 'link' | 'embed'; src?: string; state?: DrawingScene; title?: string;
}

export type Block =
  | ParagraphBlock | HeadingBlock | CalloutBlock | ListBlock | KeyTermsBlock
  | ImageBlock | VideoBlock | WidgetBlock | QuizBlock | FlashcardBlock | EmbedBlock | DrawingBlock;

export type BlockPatch = Record<string, unknown>;

export type LessonStatus = 'locked' | 'in_progress' | 'done';

export interface LessonModule { id: string; title: string; lessonIds: string[]; }

export interface LessonCourse {
  schemaVersion: string;
  id: string;
  title: string;
  description?: string;
  modules: LessonModule[];
  createdAt: string;
  updatedAt: string;
}

export interface Lesson {
  schemaVersion: string;
  id: string;
  courseId: string;
  title: string;
  eyebrow?: string;
  meta?: string[];
  status: LessonStatus;
  blocks: Block[];
  createdAt: string;
  updatedAt: string;
}

export interface LessonSummary { id: string; title: string; status: LessonStatus; eyebrow: string; }

export interface RuntimeRequest { id: string; method: string; params?: Record<string, unknown>; }
export interface RuntimeResponse { id: string; ok: boolean; result?: unknown; error?: string; }
