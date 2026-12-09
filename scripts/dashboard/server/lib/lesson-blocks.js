// Per-kind lesson block validation, placement, trust resolution, and the agent
// context table. The block model IS the shipped Lesson View design (logic.ts
// BlockKind minus 'title'). This is the server-authoritative block schema; the
// client type (lib/types/lesson.ts) mirrors these field lists in lockstep.
//
// Block = { id, kind, ...data }. Data fields per kind:
//   paragraph  { text }
//   heading    { text, level?: 2|3 }
//   callout    { text, label? }
//   list       { items: string[], ordered?: boolean }
//   keyterms   { terms: Array<{ term, def }> }
//   image      { src?, alt?, caption? }
//   video      { src?, title?, duration? }
//   widget     { html, css?, js?, trust?, title?, state? }   (sandboxed inline HTML)
//   quiz       { question, options: Array<{ text, correct? }>, multi? }
//   flashcard  { front, back }
//   embed      { url?, html?, css?, js?, title?, subtitle?, trust?, state? }
//              (sandboxed: an external http(s) URL and/or inline html/css/js; >=1 of url|html)

export const BLOCK_KINDS = new Set([
  'paragraph', 'heading', 'callout', 'list', 'keyterms',
  'image', 'video', 'widget', 'quiz', 'flashcard', 'embed', 'drawing',
]);

// A safe Excalidraw drawing name (link-mode src): matches the drawings-store
// name contract (no path separators, no traversal, no leading dot).
const DRAWING_SRC_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,79}$/;

const TRUST_VALUES = new Set(['trusted', 'untrusted']);

const HTML_MAX = 100000;
const CSS_MAX = 100000;
const JS_MAX = 200000;

const isStr = (v) => typeof v === 'string';
const isNonEmptyStr = (v) => isStr(v) && v.length > 0;
const optStr = (v) => v === undefined || isStr(v);

function bad(reason) { return { ok: false, reason }; }
const OK = { ok: true };

function validateTrust(block) {
  if (block.trust !== undefined && !TRUST_VALUES.has(block.trust)) return bad(`invalid trust: ${block.trust}`);
  return OK;
}

// Shared html/css/js validation for the sandboxed kinds (widget + inline embed).
function validateInlineSource(block) {
  if (!isNonEmptyStr(block.html)) return bad('html is required');
  if (block.html.length > HTML_MAX) return bad('html exceeds 100KB');
  if (block.css !== undefined && (!isStr(block.css) || block.css.length > CSS_MAX)) return bad('css must be a string under 100KB');
  if (block.js !== undefined && (!isStr(block.js) || block.js.length > JS_MAX)) return bad('js must be a string under 200KB');
  return OK;
}

export function validateBlock(block) {
  if (!block || typeof block !== 'object') return bad('block must be an object');
  if (!BLOCK_KINDS.has(block.kind)) return bad(`unknown block kind: ${block.kind}`);

  switch (block.kind) {
    case 'paragraph':
    case 'heading':
    case 'callout': {
      if (!isNonEmptyStr(block.text)) return bad('text is required');
      if (block.kind === 'heading' && block.level !== undefined && ![2, 3].includes(block.level)) {
        return bad('level must be 2 or 3');
      }
      if (block.kind === 'callout' && !optStr(block.label)) return bad('label must be a string');
      return OK;
    }
    case 'list': {
      if (!Array.isArray(block.items) || block.items.length === 0) return bad('items must be a non-empty array');
      if (!block.items.every(isNonEmptyStr)) return bad('every list item must be a non-empty string');
      return OK;
    }
    case 'keyterms': {
      if (!Array.isArray(block.terms) || block.terms.length === 0) return bad('terms must be a non-empty array');
      for (const t of block.terms) {
        if (!t || !isNonEmptyStr(t.term) || !isNonEmptyStr(t.def)) return bad('each term needs term and def');
      }
      return OK;
    }
    case 'image': {
      if (!optStr(block.src) || !optStr(block.alt) || !optStr(block.caption)) return bad('image fields must be strings');
      return OK;
    }
    case 'video': {
      if (!optStr(block.src) || !optStr(block.title) || !optStr(block.duration)) return bad('video fields must be strings');
      return OK;
    }
    case 'quiz': {
      if (!isNonEmptyStr(block.question)) return bad('question is required');
      if (!Array.isArray(block.options) || block.options.length < 2) return bad('a quiz needs at least 2 options');
      if (!block.options.every((o) => o && isNonEmptyStr(o.text))) return bad('every option needs text');
      return OK;
    }
    case 'flashcard': {
      if (!isNonEmptyStr(block.front) || !isNonEmptyStr(block.back)) return bad('front and back are required');
      return OK;
    }
    case 'widget': {
      const src = validateInlineSource(block);
      if (!src.ok) return src;
      if (!optStr(block.title)) return bad('title must be a string');
      return validateTrust(block);
    }
    case 'embed': {
      // Richer embed: an external http(s) URL, inline sandboxed html/css/js, or both.
      const hasUrl = block.url !== undefined;
      const hasHtml = block.html !== undefined;
      if (!hasUrl && !hasHtml) return bad('embed needs a url or html');
      if (hasUrl && (!isStr(block.url) || !/^https?:\/\//.test(block.url))) return bad('url must start with http:// or https://');
      if (hasHtml) { const src = validateInlineSource(block); if (!src.ok) return src; }
      if (!optStr(block.title) || !optStr(block.subtitle)) return bad('embed fields must be strings');
      return validateTrust(block);
    }
    case 'drawing': {
      // An Excalidraw drawing: link to a workspace .excalidraw file, or embed a
      // scene snapshot. Rendered by the real component (data, not scripts) -- no
      // sandbox/trust needed.
      if (block.mode !== 'link' && block.mode !== 'embed') return bad("drawing mode must be 'link' or 'embed'");
      if (block.mode === 'link') {
        if (!isNonEmptyStr(block.src) || !DRAWING_SRC_RE.test(block.src)) return bad('link drawing needs a safe src name');
      } else {
        if (!block.state || typeof block.state !== 'object' || !Array.isArray(block.state.elements)) {
          return bad('embed drawing needs a scene snapshot with an elements array');
        }
      }
      if (!optStr(block.title)) return bad('title must be a string');
      return OK;
    }
    default:
      return bad(`unhandled kind: ${block.kind}`);
  }
}

const genBlockId = () => `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Trust precedence: an explicit block trust wins, else the lesson default, else trusted.
export function resolveTrust(blockTrust, lessonTrust) {
  if (TRUST_VALUES.has(blockTrust)) return blockTrust;
  if (TRUST_VALUES.has(lessonTrust)) return lessonTrust;
  return 'trusted';
}

// Normalize a block for storage: ensure a stable id, and for the sandboxed kinds
// resolve trust and seed a runtime state object.
export function placeBlock(lesson, block) {
  const placed = { ...block, id: block.id || genBlockId() };
  if (block.kind === 'widget' || block.kind === 'embed') {
    placed.trust = resolveTrust(block.trust, lesson && lesson.trust);
    if (placed.state === undefined) placed.state = {};
  }
  return placed;
}

function blockSummary(b) {
  switch (b.kind) {
    case 'paragraph':
    case 'heading':
    case 'callout': return (b.text || '').slice(0, 48);
    case 'list': return `${(b.items || []).length} items`;
    case 'keyterms': return `${(b.terms || []).length} terms`;
    case 'image': return b.caption || b.alt || 'image';
    case 'video': return b.title || 'video';
    case 'widget': return b.title || 'widget';
    case 'quiz': return (b.question || '').slice(0, 48);
    case 'flashcard': return (b.front || '').slice(0, 48);
    case 'embed': return b.title || b.url || 'embed';
    case 'drawing': return b.title || (b.mode === 'link' ? b.src : 'drawing');
    default: return '';
  }
}

// Compact block context for the agent prompt (mirrors spaceContextTable).
export function blockContextTable(lesson) {
  const rows = ((lesson && lesson.blocks) || []).map((b) => `${b.id}|${b.kind}|${blockSummary(b)}`);
  return ['Current Lesson Blocks (id|kind|summary):', ...rows].join('\n');
}
