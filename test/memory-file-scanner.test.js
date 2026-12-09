/**
 * Characterization tests for memory-file-scanner.js.
 * Written BEFORE the module exists (Red phase of TDD).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import {
  SKIP_PATTERNS,
  chunkText,
  shouldSkip,
  collectFiles,
  sha256,
  makeWatcherIgnore,
} from '../scripts/core/memory-file-scanner.js';

const CHUNK_SIZE = 1600;
const CHUNK_OVERLAP = 320;

// ---------------------------------------------------------------------------
// sha256
// ---------------------------------------------------------------------------
describe('sha256', () => {
  it('returns the well-known SHA-256 of "abc"', () => {
    assert.strictEqual(
      sha256('abc'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('is deterministic for the same input', () => {
    const s = 'hello world';
    assert.strictEqual(sha256(s), sha256(s));
  });

  it('returns a 64-character hex string', () => {
    assert.match(sha256('test'), /^[0-9a-f]{64}$/);
  });
});

// ---------------------------------------------------------------------------
// shouldSkip
// ---------------------------------------------------------------------------
describe('shouldSkip', () => {
  it('skips .lancedb exactly', () => {
    assert.ok(shouldSkip('.lancedb'));
  });

  it('skips paths inside .lancedb/', () => {
    assert.ok(shouldSkip('.lancedb/v.idx'));
  });

  it('skips .lancedb with backslash separator', () => {
    assert.ok(shouldSkip('.lancedb\\v.idx'));
  });

  it('skips announcements directory', () => {
    assert.ok(shouldSkip('announcements'));
  });

  it('skips paths inside announcements/', () => {
    assert.ok(shouldSkip('announcements/2026-06-01.md'));
  });

  it('skips locks directory', () => {
    assert.ok(shouldSkip('locks'));
  });

  it('skips daily_cost.json', () => {
    assert.ok(shouldSkip('daily_cost.json'));
  });

  it('skips events.jsonl', () => {
    assert.ok(shouldSkip('events.jsonl'));
  });

  it('skips subagent-registry.json', () => {
    assert.ok(shouldSkip('subagent-registry.json'));
  });

  it('does NOT skip a normal .md file', () => {
    assert.ok(!shouldSkip('core.md'));
  });

  it('does NOT skip a normal subdirectory', () => {
    assert.ok(!shouldSkip('knowledge'));
  });

  it('does NOT skip a path that merely contains a skip pattern as a substring', () => {
    // "not-locks" should not be skipped just because "locks" is a substring
    assert.ok(!shouldSkip('not-locks'));
  });
});

// ---------------------------------------------------------------------------
// SKIP_PATTERNS
// ---------------------------------------------------------------------------
describe('SKIP_PATTERNS', () => {
  it('is an array', () => {
    assert.ok(Array.isArray(SKIP_PATTERNS));
  });

  it('contains .lancedb', () => {
    assert.ok(SKIP_PATTERNS.includes('.lancedb'));
  });

  it('contains locks', () => {
    assert.ok(SKIP_PATTERNS.includes('locks'));
  });

  it('contains announcements', () => {
    assert.ok(SKIP_PATTERNS.includes('announcements'));
  });
});

// ---------------------------------------------------------------------------
// chunkText
// ---------------------------------------------------------------------------
describe('chunkText', () => {
  it('returns a single chunk for short text', () => {
    const chunks = chunkText('hello world', 'test.md');
    assert.strictEqual(chunks.length, 1);
    assert.strictEqual(chunks[0].source, 'test.md');
    assert.strictEqual(chunks[0].text, 'hello world');
    assert.strictEqual(chunks[0].start_char, 0);
    assert.strictEqual(chunks[0].end_char, 11);
  });

  it('produces at least 2 chunks for text longer than CHUNK_SIZE', () => {
    // Build text longer than CHUNK_SIZE -- use line breaks so the splitter
    // can actually find newline boundaries.
    const line = 'A'.repeat(80) + '\n';
    const repeatCount = Math.ceil((CHUNK_SIZE + CHUNK_OVERLAP + 100) / line.length);
    const text = line.repeat(repeatCount);
    assert.ok(text.length > CHUNK_SIZE, 'precondition: text must be longer than CHUNK_SIZE');

    const chunks = chunkText(text, 'big.md');
    assert.ok(chunks.length >= 2, `expected >= 2 chunks, got ${chunks.length}`);
  });

  it('consecutive chunks share an overlapping substring', () => {
    // Use a text where each "line" is distinct so we can detect overlap.
    // Each line is CHUNK_OVERLAP / 4 chars so that the overlap region spans
    // several lines and we can confirm content appears in two chunks.
    const lineLen = Math.floor(CHUNK_OVERLAP / 4);
    let text = '';
    for (let i = 0; text.length < CHUNK_SIZE * 2.5; i++) {
      text += String(i).padStart(lineLen - 1, '0') + '\n';
    }

    const chunks = chunkText(text, 'overlap.md');
    assert.ok(chunks.length >= 2, 'need at least 2 chunks for overlap check');

    // The start of chunk[1] should overlap with the end of chunk[0]
    const c0 = chunks[0];
    const c1 = chunks[1];
    // c1.start_char should be < c0.end_char (overlap)
    assert.ok(c1.start_char < c0.end_char,
      `expected overlap: c1.start_char(${c1.start_char}) < c0.end_char(${c0.end_char})`);

    // The overlapping text region must appear verbatim in both chunks
    const overlapText = text.slice(c1.start_char, c0.end_char);
    assert.ok(overlapText.length > 0, 'overlap region must be non-empty');
    assert.ok(c0.text.includes(overlapText), 'chunk 0 must contain overlap text');
    assert.ok(c1.text.includes(overlapText), 'chunk 1 must contain overlap text');
  });

  it('attaches source metadata to every chunk', () => {
    const line = 'B'.repeat(80) + '\n';
    const text = line.repeat(30);
    const chunks = chunkText(text, 'source-test.md');
    for (const chunk of chunks) {
      assert.strictEqual(chunk.source, 'source-test.md');
      assert.ok(typeof chunk.start_char === 'number');
      assert.ok(typeof chunk.end_char === 'number');
      assert.ok(chunk.end_char > chunk.start_char);
    }
  });

  it('chunk text matches slice of original', () => {
    const line = 'C'.repeat(60) + '\n';
    const text = line.repeat(30);
    const chunks = chunkText(text, 'slice-test.md');
    for (const chunk of chunks) {
      const expected = text.slice(chunk.start_char, chunk.end_char);
      assert.strictEqual(chunk.text, expected);
    }
  });
});

// ---------------------------------------------------------------------------
// chunkText -- heading-aware markdown chunking
// ---------------------------------------------------------------------------

/** Repeat `word` on newline-separated lines until at least `n` characters. */
function filler(word, n) {
  let out = '';
  let i = 0;
  while (out.length < n) {
    out += `${word} line ${i} with some filler words to give it length.\n`;
    i++;
  }
  return out;
}

/** The pre-2026-09 sliding-window splitter, kept verbatim as the .csv oracle. */
function legacyChunkText(text, source) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK_SIZE, text.length);
    if (end < text.length) {
      const newlineIdx = text.lastIndexOf('\n', end);
      if (newlineIdx > start + CHUNK_SIZE / 2) {
        end = newlineIdx + 1;
      }
    }
    chunks.push({ text: text.slice(start, end), source, start_char: start, end_char: end });
    start = end - CHUNK_OVERLAP;
    if (start < 0) start = 0;
    if (start >= text.length) break;
    if (end >= text.length) break;
  }
  return chunks;
}

describe('chunkText -- heading-aware markdown chunking', () => {
  it('dispatches on extension: .md gets breadcrumbs, .csv does not', () => {
    const text = [
      '# User Profile: Owner Example',
      '',
      filler('Alpha', 400),
      '## Communication Style',
      '',
      filler('Bravo', 400),
    ].join('\n');

    // The .md path adds a breadcrumb, so at least one chunk's text is NOT a
    // verbatim slice of the original. The .csv path never does.
    const md = chunkText(text, 'core.md');
    assert.ok(md.some(c => c.text !== text.slice(c.start_char, c.end_char)),
      'a .md chunk must carry a prefix absent from the raw slice');

    const csv = chunkText(text, 'contacts.csv');
    for (const chunk of csv) {
      assert.strictEqual(chunk.text, text.slice(chunk.start_char, chunk.end_char),
        'a .csv chunk must stay a verbatim slice');
    }
  });

  it('prefixes each chunk with its full heading breadcrumb path', () => {
    const text = [
      '# User Profile: Owner Example',
      '',
      filler('Alpha', 400),
      '## Communication Style',
      '',
      filler('Bravo', 400),
    ].join('\n');

    const chunks = chunkText(text, 'core.md');
    const styleChunk = chunks.find(c => c.text.includes('Bravo line 0'));
    assert.ok(styleChunk, 'the Communication Style section must be chunked');
    assert.ok(
      styleChunk.text.startsWith('# User Profile: Owner Example > ## Communication Style\n\n'),
      `expected breadcrumb prefix, got: ${JSON.stringify(styleChunk.text.slice(0, 80))}`
    );
  });

  it('ignores # lines inside fenced code blocks (both ``` and ~~~)', () => {
    const text = [
      '# Real Heading',
      '',
      filler('Body', 300),
      '```bash',
      '# not a heading in backticks',
      'echo hi',
      '```',
      '',
      filler('Between', 300),
      '~~~',
      '# not a heading in tildes',
      '~~~',
      '',
      filler('After', 300),
      '## Second Real',
      '',
      filler('Tail', 300),
    ].join('\n');

    const chunks = chunkText(text, 'fenced.md');
    const breadcrumbs = chunks.map(c => c.text.slice(0, c.text.indexOf('\n\n')));
    assert.deepStrictEqual(breadcrumbs, ['# Real Heading', '# Real Heading > ## Second Real'],
      'only the two real headings may open sections');
    assert.ok(chunks[0].text.includes('# not a heading in backticks'));
    assert.ok(chunks[0].text.includes('# not a heading in tildes'));
  });

  it('keeps start_char/end_char honest as offsets into the ORIGINAL text', () => {
    const text = [
      '# Top',
      '',
      filler('Intro', 300),
      '## First',
      '',
      filler('Alpha', 500),
      '### Nested',
      '',
      filler('Bravo', 2600),
      '## Second',
      '',
      filler('Charlie', 400),
    ].join('\n');

    const chunks = chunkText(text, 'offsets.md');
    assert.ok(chunks.length >= 4, `need several chunks, got ${chunks.length}`);

    let sawPrefix = false;
    for (const chunk of chunks) {
      const slice = text.slice(chunk.start_char, chunk.end_char);
      assert.ok(slice.length > 0, 'offset range must be non-empty');
      const prefix = chunk.text.slice(0, chunk.text.length - slice.length);
      assert.strictEqual(chunk.text.slice(prefix.length), slice,
        'chunk body with the breadcrumb stripped must equal the original slice');
      if (prefix.length > 0) {
        sawPrefix = true;
        assert.match(prefix, /^#{1,6} [^\n]*\n\n$/,
          `stripped prefix must be a breadcrumb, got ${JSON.stringify(prefix)}`);
      }
    }
    assert.ok(sawPrefix, 'at least one chunk must actually carry a breadcrumb');
  });

  it('merges a section under the small-section threshold into the following one', () => {
    const text = [
      '# Top',
      '',
      filler('Intro', 300),
      '## Details',
      'Overview of details.',
      '### A',
      'tiny a',
      '### B',
      'tiny b',
      '### C',
      'tiny c',
      '### D',
      filler('Delta', 400),
    ].join('\n');

    const chunks = chunkText(text, 'tiny.md');
    assert.strictEqual(chunks.length, 2,
      `the four tiny sections must merge into one chunk, got ${chunks.length} chunks`);
    const merged = chunks[1];
    assert.ok(merged.text.startsWith('# Top > ## Details\n\n'),
      'the merged chunk carries the first merged section breadcrumb');
    assert.ok(merged.text.includes('tiny a'));
    assert.ok(merged.text.includes('tiny b'));
    assert.ok(merged.text.includes('tiny c'));
    assert.ok(merged.text.includes('Delta line 0'));
  });

  it('does NOT merge sections that are already above the threshold', () => {
    const text = [
      '# Top',
      '',
      '## Alpha',
      '',
      filler('Alpha', 600),
      '## Bravo',
      '',
      filler('Bravo', 600),
    ].join('\n');

    const chunks = chunkText(text, 'split.md');
    assert.strictEqual(chunks.length, 2,
      `two sections above the threshold stay separate, got ${chunks.length}`);
    assert.ok(chunks[0].text.startsWith('# Top > ## Alpha\n\n'));
    assert.ok(chunks[1].text.startsWith('# Top > ## Bravo\n\n'));
  });

  it('splits a section larger than CHUNK_SIZE and repeats the breadcrumb on every piece', () => {
    const text = [
      '# Big Doc',
      '',
      '## Huge Section',
      '',
      filler('Huge', CHUNK_SIZE * 3),
    ].join('\n');

    const chunks = chunkText(text, 'huge.md');
    assert.ok(chunks.length >= 3, `expected >= 3 pieces, got ${chunks.length}`);
    for (const chunk of chunks) {
      assert.ok(chunk.text.startsWith('# Big Doc > ## Huge Section\n\n'),
        'every window piece repeats the breadcrumb');
      const slice = text.slice(chunk.start_char, chunk.end_char);
      assert.ok(slice.length <= CHUNK_SIZE, 'each window body stays within CHUNK_SIZE');
      assert.strictEqual(chunk.text, `# Big Doc > ## Huge Section\n\n${slice}`);
    }
  });

  it('leaves .csv chunking byte-for-byte identical to the sliding window', () => {
    const rows = [];
    for (let i = 0; rows.join('\n').length < CHUNK_SIZE * 3; i++) {
      // Every 10th row STARTS with a hash, so routing .csv down the markdown
      // path would visibly change the output.
      if (i % 10 === 0) rows.push(`# section ${i} comment row`);
      rows.push(`${i},# looks like a heading,value-${i},more,columns,here`);
    }
    const text = rows.join('\n');
    assert.deepStrictEqual(
      chunkText(text, 'contacts.csv'),
      legacyChunkText(text, 'contacts.csv')
    );
  });
});

// ---------------------------------------------------------------------------
// collectFiles
// ---------------------------------------------------------------------------
describe('collectFiles', () => {
  it('collects .md and .csv files, skips non-indexable and skip-pattern dirs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-scanner-test-'));
    try {
      // root-level .md
      fs.writeFileSync(path.join(tmpDir, 'core.md'), 'root md');
      // root-level .csv
      fs.writeFileSync(path.join(tmpDir, 'contacts.csv'), 'a,b');
      // subdir .md
      fs.mkdirSync(path.join(tmpDir, 'knowledge'));
      fs.writeFileSync(path.join(tmpDir, 'knowledge', 'learnings.md'), 'learn');
      // file that should be skipped -- inside .lancedb/
      fs.mkdirSync(path.join(tmpDir, '.lancedb'));
      fs.writeFileSync(path.join(tmpDir, '.lancedb', 'data.md'), 'skip me');
      // non-indexable extension at root
      fs.writeFileSync(path.join(tmpDir, 'config.json'), '{}');
      // inside locks/ (skip pattern)
      fs.mkdirSync(path.join(tmpDir, 'locks'));
      fs.writeFileSync(path.join(tmpDir, 'locks', 'task.md'), 'lock');

      const files = collectFiles(tmpDir);
      const relPaths = files.map(f => f.relPath.replace(/\\/g, '/'));

      assert.ok(relPaths.includes('core.md'), 'should include root core.md');
      assert.ok(relPaths.includes('contacts.csv'), 'should include root contacts.csv');
      assert.ok(relPaths.includes('knowledge/learnings.md'), 'should include subdir md');

      assert.ok(!relPaths.some(p => p.startsWith('.lancedb')), 'should not include .lancedb files');
      assert.ok(!relPaths.some(p => p.startsWith('locks')), 'should not include locks/ files');
      assert.ok(!relPaths.includes('config.json'), 'should not include .json files');

      // Verify absPath is correct
      const coreEntry = files.find(f => f.relPath === 'core.md');
      assert.ok(coreEntry, 'core.md entry should exist');
      assert.ok(fs.existsSync(coreEntry.absPath), 'absPath must point to a real file');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns empty array for empty directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-scanner-empty-'));
    try {
      const files = collectFiles(tmpDir);
      assert.deepStrictEqual(files, []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('throws for a non-existent directory rather than reporting it empty', () => {
    // CONTRACT CHANGED 2026-09-03. This used to assert `[]`, which locked in the
    // bug: MemoryIndex#_detectChanges treats every cached path absent from the
    // scan as deleted, so an empty list means "delete everything". An unreadable
    // directory must be loud.
    assert.throws(
      () => collectFiles('/nonexistent/path/that/does/not/exist'),
      /cannot read directory/,
    );
  });
});

it('collectFiles fails loudly instead of returning a partial list', () => {
  // Swallowing a readdir failure returned a PARTIAL list, and
  // MemoryIndex#_detectChanges treats every cached path missing from the scan
  // as deleted. Forensics on the live store 2026-09-03 found edges orphaned for
  // two files (kids-activities.md, all-time-favorites.md) that still existed on
  // disk, 9,583 pairs deleted an average of 4.35 times each. Loud failure only.
  const missing = path.join(os.tmpdir(), `no-such-memory-dir-${Date.now()}`);
  assert.throws(
    () => collectFiles(missing),
    /cannot read directory/,
    'an unreadable directory must throw, never yield a short list',
  );
});

// ---------------------------------------------------------------------------
// Retired snapshots parked INSIDE MEMORY/
// ---------------------------------------------------------------------------
describe('shouldSkip -- retired snapshots', () => {
  // Measured on the live root 2026-09-17: MEMORY/ held 119,408 files, of which
  // 107,725 were `.lancedb.old-20260729` -- a dead index renamed in place on
  // 2026-07-29 and never moved out. It matched no SKIP_PATTERN, because
  // `.lancedb.old-20260729` is simply a different string from `.lancedb`.
  it('skips a retired LanceDB store parked beside the live one', () => {
    assert.ok(shouldSkip('.lancedb.old-20260729'));
    assert.ok(shouldSkip('.lancedb.old-20260729/data/x.lance'));
  });

  // This one was not merely wasteful, it was WRONG: collectFiles walks it and
  // filters by extension only, so 428 .md files under a dated backup of
  // knowledge/ were being indexed as duplicate chunks of files that already
  // existed, polluting every search result with a stale copy of itself.
  it('skips a dated backup of an indexed directory', () => {
    assert.ok(shouldSkip('knowledge.backup-2026-08-03'));
    assert.ok(shouldSkip('knowledge.backup-2026-08-03/personal/notes.md'));
  });

  it('accepts both date spellings, hyphenated and compact', () => {
    assert.ok(shouldSkip('store.old-20260729'));
    assert.ok(shouldSkip('store.backup-2026-08-03'));
  });

  // The rule keys on a DATE suffix, not on the words alone -- a real directory
  // a person named "backup" or "old-notes" is theirs and must stay indexed.
  it('does not skip an ordinary directory whose name merely contains the word', () => {
    assert.ok(!shouldSkip('backup'));
    assert.ok(!shouldSkip('old-notes'));
    assert.ok(!shouldSkip('knowledge.backup'));
    assert.ok(!shouldSkip('knowledge/backup-plan.md'));
  });

  // Only the FIRST segment is a snapshot root. A dated folder nested deep
  // inside knowledge/ is the user's own filing, not a machine artifact.
  it('only treats a top-level directory as a retired snapshot', () => {
    assert.ok(!shouldSkip('knowledge/archive.old-20260729/a.md'));
  });
});

// ---------------------------------------------------------------------------
// makeWatcherIgnore -- the ONE watcher ignore rule
// ---------------------------------------------------------------------------
describe('makeWatcherIgnore', () => {
  // chokidar 4 REMOVED glob-string support; a string matcher is compared with
  // `matcher === string` (node_modules/chokidar/index.js#createPattern). Every
  // `**/...` entry the watcher used to pass was therefore inert, and measured
  // on a synthetic tree announcements/, locks/, daily_cost.json and
  // events.jsonl all fired change events while listed as "ignored".
  const memDir = path.join(os.tmpdir(), 'watch-ignore-MEMORY');
  const abs = (rel) => path.join(memDir, ...rel.split('/'));

  it('is a FUNCTION, the only matcher form chokidar 4+ honours for patterns', () => {
    assert.strictEqual(typeof makeWatcherIgnore(memDir), 'function');
  });

  it('ignores everything shouldSkip ignores, so the two lists cannot disagree', () => {
    const ignored = makeWatcherIgnore(memDir);
    for (const rel of [
      '.lancedb', '.lancedb/data/x.lance',
      '.lancedb.old-20260729', '.lancedb.old-20260729/data/x.lance',
      'knowledge.backup-2026-08-03/a.md',
      'announcements', 'announcements/a.md',
      'locks', 'daily_cost.json', 'events.jsonl', 'subagent-registry.json',
    ]) {
      assert.ok(ignored(abs(rel)), `watcher must ignore ${rel}`);
    }
  });

  it('ignores the files the sync pipeline itself writes back into MEMORY/', () => {
    // Watching these is a sync -> write -> sync feedback loop; the 2026-05-01
    // idle-CPU investigation measured ~1500 CPU-sec per cycle.
    const ignored = makeWatcherIgnore(memDir);
    assert.ok(ignored(abs('NOTES.md')));
    assert.ok(ignored(abs('evolution/insights.md')));
    assert.ok(ignored(abs('.knowledge-graph-cache.json')));
    assert.ok(ignored(abs('knowledge/.knowledge-graph-cache.json')));
  });

  it('does NOT ignore the watched root itself', () => {
    // chokidar tests the root before descending; ignoring it watches nothing.
    assert.ok(!makeWatcherIgnore(memDir)(memDir));
  });

  it('does not ignore real memory files', () => {
    const ignored = makeWatcherIgnore(memDir);
    assert.ok(!ignored(abs('core.md')));
    assert.ok(!ignored(abs('knowledge/personal/learnings.md')));
  });

  // chokidar normalizes a candidate path with normalizePath() before matching,
  // which replaces every backslash with a forward slash. A matcher that
  // compares with path.sep therefore silently ignores nothing on Windows.
  it('matches a forward-slash path on Windows, which is what chokidar passes', () => {
    const ignored = makeWatcherIgnore(memDir);
    const forward = abs('.lancedb.old-20260729/data/x.lance').split(path.sep).join('/');
    assert.ok(ignored(forward), 'a forward-slash candidate must still match');
  });

  it('does not ignore a path outside the watched root', () => {
    assert.ok(!makeWatcherIgnore(memDir)(path.join(os.tmpdir(), 'elsewhere', 'a.md')));
  });
});
