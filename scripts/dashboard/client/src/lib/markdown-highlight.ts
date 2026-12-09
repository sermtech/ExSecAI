import type { MarkdownConfig } from '@lezer/markdown';
import { Tag, tags } from '@lezer/highlight';

/**
 * `==text==` highlight for the prose editor's markdown parser.
 *
 * Not CommonMark or GFM; Obsidian's syntax, rendered on the read side by
 * `remark-flexible-markers` in MarkdownView. The delimiter rule is GFM's for
 * `~~` (copied from @lezer/markdown's Strikethrough): `==` opens only with text
 * right after it and closes only with text right before it, so a chat reply's
 * `a == b` is never a highlight. `===` is never a delimiter.
 */

/** The highlighted text, styled by ProseEditor with the theme's highlight wash. */
export const highlightTag = Tag.define();

const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' };
const Punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\xA1\u2010-\u2027]/;
const EQUALS = 61;

export const Highlight: MarkdownConfig = {
  defineNodes: [
    { name: 'Highlight', style: { 'Highlight/...': highlightTag } },
    { name: 'HighlightMark', style: tags.processingInstruction },
  ],
  parseInline: [{
    name: 'Highlight',
    parse(cx, next, pos) {
      if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS) return -1;
      if (cx.char(pos - 1) === EQUALS) return -1;
      const before = cx.slice(pos - 1, pos);
      const after = cx.slice(pos + 2, pos + 3);
      const sBefore = /\s|^$/.test(before);
      const sAfter = /\s|^$/.test(after);
      const pBefore = Punctuation.test(before);
      const pAfter = Punctuation.test(after);
      return cx.addDelimiter(
        HighlightDelim, pos, pos + 2,
        !sAfter && (!pAfter || sBefore || pBefore),
        !sBefore && (!pBefore || sAfter || pAfter),
      );
    },
    after: 'Emphasis',
  }],
};
