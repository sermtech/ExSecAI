import { describe, it, expect } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { Highlight } from './markdown-highlight';
import { formatSpec, activeFormats, type FormatCommand } from './markdown-commands';
import { toEditorDoc, fromEditorDoc } from './markdown-source';

/**
 * Acceptance tests for the toolbar's commands (spec D4, D9, D10, Done-when 2).
 *
 * Notation: `|` is the caret; two `|` are a selection (from the first to the
 * second). The doc never contains a real `|`.
 */
function state(marked: string): EditorState {
  const a = marked.indexOf('|');
  const b = marked.indexOf('|', a + 1);
  const doc = marked.replace(/\|/g, '');
  const sel = b === -1 ? EditorSelection.single(a) : EditorSelection.single(a, b - 1);
  const s = EditorState.create({
    doc,
    selection: sel,
    extensions: [markdown({ base: markdownLanguage, extensions: [Highlight] })],
  });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

function show(s: EditorState): string {
  const { from, to } = s.selection.main;
  const d = s.doc.toString();
  return from === to
    ? d.slice(0, from) + '|' + d.slice(from)
    : d.slice(0, from) + '|' + d.slice(from, to) + '|' + d.slice(to);
}

function run(marked: string, cmd: FormatCommand): string {
  const s = state(marked);
  const spec = formatSpec(s, cmd);
  if (!spec) return 'REFUSED';
  return show(s.update(spec).state);
}

/** Apply the same command twice; the second must undo the first, byte for byte. */
function twice(marked: string, cmd: FormatCommand): string {
  return run(run(marked, cmd), cmd);
}

const bold: FormatCommand = { kind: 'inline', mark: 'bold' };
const italic: FormatCommand = { kind: 'inline', mark: 'italic' };
const strike: FormatCommand = { kind: 'inline', mark: 'strike' };
const code: FormatCommand = { kind: 'inline', mark: 'code' };
const highlight: FormatCommand = { kind: 'inline', mark: 'highlight' };
const h = (level: 0 | 1 | 2 | 3): FormatCommand => ({ kind: 'heading', level });
const bullet: FormatCommand = { kind: 'line', line: 'bullet' };
const number: FormatCommand = { kind: 'line', line: 'number' };
const task: FormatCommand = { kind: 'line', line: 'task' };
const quote: FormatCommand = { kind: 'line', line: 'quote' };

describe('inline marks', () => {
  it('wraps a selection and keeps the text selected inside the markers', () => {
    expect(run('alpha |beta| gamma', bold)).toBe('alpha **|beta|** gamma');
    expect(run('alpha |beta| gamma', italic)).toBe('alpha *|beta|* gamma');
    expect(run('alpha |beta| gamma', strike)).toBe('alpha ~~|beta|~~ gamma');
    expect(run('alpha |beta| gamma', code)).toBe('alpha `|beta|` gamma');
    expect(run('alpha |beta| gamma', highlight)).toBe('alpha ==|beta|== gamma');
  });

  it('pressed again, restores the original exactly', () => {
    for (const cmd of [bold, italic, strike, code, highlight]) {
      expect(twice('alpha |beta| gamma', cmd)).toBe('alpha |beta| gamma');
    }
  });

  it('removes the markers when the caret is anywhere inside the formatted run', () => {
    expect(run('alpha **be|ta** gamma', bold)).toBe('alpha be|ta gamma');
    expect(run('alpha ==be|ta== gamma', highlight)).toBe('alpha be|ta gamma');
    expect(run('alpha ~~be|ta~~ gamma', strike)).toBe('alpha be|ta gamma');
  });

  it('with an empty caret outside any run, inserts an empty pair with the caret between', () => {
    expect(run('alpha |', bold)).toBe('alpha **|**');
    expect(run('|', highlight)).toBe('==|==');
  });

  it('pressed again on that empty pair, takes it back out', () => {
    for (const cmd of [bold, italic, strike, code, highlight]) {
      expect(twice('alpha |', cmd)).toBe('alpha |');
      expect(twice('a|b', cmd)).toBe('a|b');
    }
    // Half of an empty BOLD pair is not an empty italic pair.
    expect(run('a**|**b', italic)).not.toBe('a|b');
  });

  it('nests italic inside bold and takes it back out', () => {
    expect(run('**alpha |beta|**', italic)).toBe('**alpha *|beta|***');
    expect(twice('**alpha |beta|**', italic)).toBe('**alpha |beta|**');
  });

  it('leaves the brackets the PRD parser needs alone', () => {
    expect(run('### US-001: |First story| [Priority: 1]', bold))
      .toBe('### US-001: **|First story|** [Priority: 1]');
  });
});

describe('headings', () => {
  it('adds, replaces and removes the level', () => {
    expect(run('Ti|tle', h(1))).toBe('# Ti|tle');
    expect(run('# Ti|tle', h(2))).toBe('## Ti|tle');
    expect(run('### Ti|tle', h(0))).toBe('Ti|tle');
  });

  it('choosing the level a line already has turns it back into text', () => {
    expect(run('## Ti|tle', h(2))).toBe('Ti|tle');
  });

  it('touches only the caret line', () => {
    expect(run('one\nTi|tle\nthree', h(1))).toBe('one\n# Ti|tle\nthree');
  });
});

describe('line prefixes', () => {
  it('toggles a bulleted list', () => {
    expect(run('buy |milk', bullet)).toBe('- buy |milk');
    expect(twice('buy |milk', bullet)).toBe('buy |milk');
  });

  it('toggles a quote', () => {
    expect(run('a |thought', quote)).toBe('> a |thought');
    expect(twice('a |thought', quote)).toBe('a |thought');
  });

  it('switches between list kinds instead of stacking prefixes', () => {
    expect(run('1. buy |milk', bullet)).toBe('- buy |milk');
    expect(run('- buy |milk', number)).toBe('1. buy |milk');
    expect(run('- buy |milk', task)).toBe('- [ ] buy |milk');
    expect(run('buy |milk', task)).toBe('- [ ] buy |milk');
  });

  it('task pressed on a task line turns it back into a plain bullet', () => {
    expect(run('- [ ] buy |milk', task)).toBe('- buy |milk');
    expect(run('- [x] buy |milk', task)).toBe('- buy |milk');
  });

  it('applies to every line a selection touches, numbering in order', () => {
    expect(run('|a\nb\nc|', number)).toBe('|1. a\n2. b\n3. c|');
    expect(run('|a\nb|', bullet)).toBe('|- a\n- b|');
  });

  it('refuses inside a task file frontmatter, which the supervisor parses', () => {
    expect(run('---\nStatus: Pen|ding\n---\n\nbody\n', h(1))).toBe('REFUSED');
    expect(run('---\nStatus: Pen|ding\n---\n\nbody\n', bullet)).toBe('REFUSED');
  });
});

describe('link (D9)', () => {
  it('wraps selected text and leaves the caret where the URL goes', () => {
    expect(run('see |the docs| now', { kind: 'link' })).toBe('see [the docs](|) now');
  });

  it('makes a selected URL the destination and leaves the caret for the text', () => {
    expect(run('see |https://a.example| now', { kind: 'link' })).toBe('see [|](https://a.example) now');
  });

  it('with nothing selected, inserts an empty link with the caret in the text', () => {
    expect(run('see |', { kind: 'link' })).toBe('see [|]()');
  });
});

describe('blocks', () => {
  it('a code block around the caret line when it is empty', () => {
    expect(run('a\n|\nb', { kind: 'codeBlock' })).toBe('a\n```\n|\n```\nb');
  });

  it('a code block around the selected lines', () => {
    expect(run('|x = 1\ny = 2|', { kind: 'codeBlock' })).toBe('```\n|x = 1\ny = 2|\n```');
  });

  it('a horizontal rule after the line, with a blank line so it is not a setext heading', () => {
    expect(run('text|', { kind: 'rule' })).toBe('text\n\n---\n|');
  });

  it('a callout around the caret line', () => {
    expect(run('disk |full', { kind: 'callout', type: 'WARNING' })).toBe('> [!WARNING]\n> disk |full');
  });

  it('an empty callout on an empty line', () => {
    expect(run('|', { kind: 'callout', type: 'NOTE' })).toBe('> [!NOTE]\n> |');
  });
});

describe('only the change is changed (D1, D10)', () => {
  it('keeps CRLF line endings through a command', () => {
    const crlf = 'alpha beta\r\ngamma\r\n';
    const { doc, lineEnding } = toEditorDoc(crlf);
    const s = EditorState.create({
      doc,
      selection: EditorSelection.single(6, 10),
      extensions: [markdown({ base: markdownLanguage, extensions: [Highlight] })],
    });
    ensureSyntaxTree(s, s.doc.length, 5000);
    const once = s.update(formatSpec(s, bold)!).state;
    expect(fromEditorDoc(once.doc.toString(), lineEnding)).toBe('alpha **beta**\r\ngamma\r\n');
    const back = once.update(formatSpec(once, bold)!).state;
    expect(fromEditorDoc(back.doc.toString(), lineEnding)).toBe(crlf);
  });

  it('leaves every byte outside the touched line untouched', () => {
    const before = 'intro\n\n**keep** this\n\nmid|dle line\n\n- [ ] task\n';
    const after = run(before, h(2)).replace('|', '');
    expect(after).toBe('intro\n\n**keep** this\n\n## middle line\n\n- [ ] task\n');
  });
});

describe('activeFormats', () => {
  const active = (marked: string) => [...activeFormats(state(marked))].sort();

  it('lights the inline marks around the caret', () => {
    expect(active('a **b|c** d')).toEqual(['bold']);
    expect(active('a ==b|c== d')).toEqual(['highlight']);
    expect(active('**a *b|c***')).toEqual(['bold', 'italic']);
    expect(active('plain |text')).toEqual([]);
  });

  it('lights the line kind', () => {
    expect(active('## Ti|tle')).toEqual(['h2']);
    expect(active('- buy |milk')).toEqual(['bullet']);
    expect(active('1. buy |milk')).toEqual(['number']);
    expect(active('- [ ] buy |milk')).toEqual(['task']);
    expect(active('> a |thought')).toEqual(['quote']);
  });
});

describe('edge cases', () => {
  it('refuses an inline mark inside frontmatter too', () => {
    expect(run('---\nStatus: Pen|ding\n---\n', bold)).toBe('REFUSED');
  });

  it('a list prefix replacement keeps the indent', () => {
    expect(run('  - nes|ted', number)).toBe('  1. nes|ted');
  });

  it('a multi-line selection of numbered lines toggles back to text', () => {
    expect(twice('|a\nb\nc|', number)).toBe('|a\nb\nc|');
  });

  it('does not number or bullet the blank lines of a multi-line selection', () => {
    expect(run('|a\n\nb|', number)).toBe('|1. a\n\n2. b|');
  });

  it('a selection ending at the start of a line leaves that line alone', () => {
    expect(run('|a\n|b', bullet)).toBe('|- a\n|b');
  });

  // A double-click or a drag often takes a trailing space; `**beta **` is not bold.
  it('puts the markers inside the spaces at the edges of a selection', () => {
    expect(run('alpha |beta |gamma', bold)).toBe('alpha **|beta|** gamma');
    expect(run('alpha| beta| gamma', highlight)).toBe('alpha ==|beta|== gamma');
  });

  it('lights no line format inside a fenced code block', () => {
    expect([...activeFormats(state('```\n- it|em\n```'))]).toEqual([]);
  });
});
