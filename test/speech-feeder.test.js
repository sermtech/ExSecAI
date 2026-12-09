/**
 * The server-side speech feeder (lib/speech-feeder.js): every case of the client's
 * lib/speechFeeder.test.ts, ported to node:test.
 *
 * SPEECH_FEEDER_IMPL=<path> runs the same cases against another implementation,
 * which is how the port was proved equivalent to the client's TypeScript original:
 *   git show HEAD:scripts/dashboard/client/src/lib/speechFeeder.ts > <tmp>/speechFeeder.ts
 *   SPEECH_FEEDER_IMPL=<tmp>/speechFeeder.ts npx tsx --test test/speech-feeder.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const IMPL = process.env.SPEECH_FEEDER_IMPL
  ? pathToFileURL(process.env.SPEECH_FEEDER_IMPL).href
  : '../scripts/dashboard/server/lib/speech-feeder.js';
const { createSpeechFeeder } = await import(IMPL);

/** Feed `deltas` in order, then flush; return every emitted piece. */
function run(deltas) {
  const feeder = createSpeechFeeder();
  const out = [];
  for (const d of deltas) out.push(...feeder.push(d));
  out.push(...feeder.flush());
  return out;
}

const chars = (text) => Array.from(text);
const words = (s) => s.split(/\s+/).filter(Boolean);
const eq = assert.deepEqual;

describe('sentence boundaries', () => {
  it('emits nothing for a delta that ends in a terminator until whitespace arrives', () => {
    const f = createSpeechFeeder();
    eq(f.push('Hello there.'), []);
    eq(f.push(' Next'), ['Hello there.']);
    eq(f.flush(), ['Next']);
  });

  it('handles one-character deltas', () => {
    const f = createSpeechFeeder();
    const seen = [];
    for (const c of chars('One. Two! Three? ')) seen.push(f.push(c));
    eq(seen.flat(), ['One.', 'Two!', 'Three?']);
    eq(f.flush(), []);
  });

  it('gives the same pieces for a single whole-document delta', () => {
    eq(run(['One. Two! Three? Four']), ['One.', 'Two!', 'Three?', 'Four']);
  });

  it('splits ". " that arrives across two deltas', () => {
    const f = createSpeechFeeder();
    eq(f.push('First.'), []);
    eq(f.push(' '), ['First.']);
    eq(f.push('Second'), []);
    eq(f.flush(), ['Second']);
  });

  it('copes with splits in the middle of words', () => {
    eq(run(['Hel', 'lo wor', 'ld. Goo', 'dbye wor', 'ld.', ' ']), ['Hello world.', 'Goodbye world.']);
  });

  it('emits unpunctuated text only on flush', () => {
    const f = createSpeechFeeder();
    eq(f.push('no punctuation here'), []);
    eq(f.push(' at all'), []);
    eq(f.flush(), ['no punctuation here at all']);
    eq(f.flush(), []);
  });

  it('does not split inside 3.14 or v1.2.3 or e.g.x', () => {
    eq(run(['Pi is 3.14 roughly. Use v1.2.3 now. See e.g.x here. ']), [
      'Pi is 3.14 roughly.',
      'Use v1.2.3 now.',
      'See e.g.x here.',
    ]);
    eq(run(chars('Pi is 3.14 roughly. ok')), ['Pi is 3.14 roughly.', 'ok']);
  });

  it('treats an ellipsis as one terminator', () => {
    eq(run(['Well... maybe. Then... ', 'go']), ['Well...', 'maybe.', 'Then...', 'go']);
    eq(run(chars('Well... maybe. x')), ['Well...', 'maybe.', 'x']);
    eq(run(['3... 2... 1']), ['3...', '2...', '1']);
  });

  it('treats ?! as one terminator', () => {
    eq(run(['Really?! Yes. ']), ['Really?!', 'Yes.']);
    eq(run(chars('Really?! Yes. ')), ['Really?!', 'Yes.']);
  });

  it('keeps closing quotes and parentheses with their sentence', () => {
    eq(run(['He said "stop." Then (really!) left. ok']), [
      'He said "stop."',
      'Then (really!)',
      'left.',
      'ok',
    ]);
    eq(run(chars('She (said so.) Fine')), ['She (said so.)', 'Fine']);
  });
});

describe('line structure', () => {
  it('makes list items, headings and table rows their own pieces', () => {
    const doc = '# Title\n- one\n- two\n| a | b |\n| 1 | 2 |\nTail text';
    eq(run([doc]), ['# Title', '- one', '- two', '| a | b |', '| 1 | 2 |', 'Tail text']);
    eq(run(chars(doc)), ['# Title', '- one', '- two', '| a | b |', '| 1 | 2 |', 'Tail text']);
  });

  it('treats blank lines as separators and never emits empty pieces', () => {
    eq(run(['A line\n\n\n  \nB line\n\n']), ['A line', 'B line']);
  });

  it('handles CRLF line endings', () => {
    eq(run(['Alpha\r\nBeta. Gamma\r\n- item\r\n']), ['Alpha', 'Beta.', 'Gamma', '- item']);
    eq(run(chars('Alpha\r\nBeta. Gamma\r\n- item\r\n')), ['Alpha', 'Beta.', 'Gamma', '- item']);
  });

  it('ends a sentence at a terminator followed directly by a newline', () => {
    const f = createSpeechFeeder();
    eq(f.push('Done.'), []);
    eq(f.push('\nNext'), ['Done.']);
  });
});

describe('fenced code blocks', () => {
  const block = '```js\nconst a = 1. Really. Yes!\nfoo();\n```';

  it('emits nothing inside a fence, then the whole block as one piece', () => {
    const f = createSpeechFeeder();
    const out = [];
    for (const c of chars(`Before it. \n${block}\nAfter it.\n`)) out.push(f.push(c));
    eq(out.flat(), ['Before it.', block, 'After it.']);
    // While the fence was open, no push returned anything.
    const fenceStart = 'Before it. \n'.length;
    const fenceEnd = fenceStart + block.length + 1; // closing newline
    for (let i = fenceStart; i < fenceEnd - 1; i += 1) eq(out[i], []);
  });

  it('handles a fence at the very start of the stream', () => {
    eq(run([`${block}\nthen text\n`]), [block, 'then text']);
    eq(run(chars(`${block}\nthen text\n`)), [block, 'then text']);
  });

  it('emits the block only when the closing fence line completes', () => {
    const f = createSpeechFeeder();
    eq(f.push('```\ncode. line\n```'), []);
    eq(f.push('\n'), ['```\ncode. line\n```']);
  });

  it('emits an unclosed fence as one piece on flush', () => {
    const f = createSpeechFeeder();
    eq(f.push('Intro. '), ['Intro.']);
    eq(f.push('\n```py\nprint(1). ok\nmore'), []);
    eq(f.flush(), ['```py\nprint(1). ok\nmore']);
  });

  it('splits a fence across many irregular deltas without emitting inside', () => {
    const doc = 'Lead sentence. Another one.\n```\nx = 1.\n\ny = 2? yes!\n```\nDone now.';
    const deltas = ['Lead sen', 'tence. Anoth', 'er one.\n``', '`\nx = 1', '.\n\ny = 2? ', 'yes!\n``', '`\nDone', ' now.'];
    eq(run(deltas), [
      'Lead sentence.',
      'Another one.',
      '```\nx = 1.\n\ny = 2? yes!\n```',
      'Done now.',
    ]);
    assert.equal(deltas.join(''), doc);
  });

  it('does not mistake inline backticks for a fence', () => {
    eq(run(['Use `foo` and ``bar`` here. ok']), ['Use `foo` and ``bar`` here.', 'ok']);
    eq(run(chars('`one` two. three')), ['`one` two.', 'three']);
  });
});

describe('reset', () => {
  it('drops a half-finished sentence', () => {
    const f = createSpeechFeeder();
    eq(f.push('Half a sent'), []);
    f.reset();
    eq(f.push('Fresh start. '), ['Fresh start.']);
    eq(f.flush(), []);
  });

  it('drops an open fence', () => {
    const f = createSpeechFeeder();
    f.push('```\ncode\n');
    f.reset();
    eq(f.push('Plain. text'), ['Plain.']);
    eq(f.flush(), ['text']);
  });
});

describe('no loss', () => {
  const docs = [
    'Plain prose. It has several sentences! Does it? Yes... really?! "Quoted." (Paren.) End',
    '# Heading\n\n- item one\n- item two with 3.14 inside\n\n1. numbered. thing\n2. other\n\nTail.',
    'Intro text.\n```ts\nconst x = 1. y\nif (a) {\n  b();\n}\n```\nOutro text. Done.\n',
    '```\nunclosed fence with. punctuation\nand lines',
    'Windows\r\nline endings. Here\r\n\r\n- bullet\r\n```\r\ncode\r\n```\r\nafter',
    'Version v1.2.3 and e.g.x and 10.5% rise. Mr. Smith left!!! Why??? Ok.   Spaces   galore .\t\tTabs.\n',
    '`inline` ``double`` ```triple on a line``` mid. text\n   ```\n   indented fence. here\n   ```\nz',
  ];

  // Small deterministic PRNG so failures reproduce.
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function randomSplit(text, rand) {
    const out = [];
    let i = 0;
    while (i < text.length) {
      const n = 1 + Math.floor(rand() * 7);
      out.push(text.slice(i, i + n));
      i += n;
    }
    return out;
  }

  it('preserves every word for random delta splits of varied documents', () => {
    const rand = rng(12345);
    for (const doc of docs) {
      for (let trial = 0; trial < 200; trial += 1) {
        const pieces = run(randomSplit(doc, rand));
        eq(words(pieces.join(' ')), words(doc));
        for (const p of pieces) assert.equal(p, p.trim());
        for (const p of pieces) assert.notEqual(p, '');
      }
    }
  });

  it('gives identical pieces whatever the split, so streaming equals batch', () => {
    const rand = rng(777);
    for (const doc of docs) {
      const whole = run([doc]);
      for (let trial = 0; trial < 100; trial += 1) eq(run(randomSplit(doc, rand)), whole);
      eq(run(chars(doc)), whole);
    }
  });
});
