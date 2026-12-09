import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  kbNoteFilename,
  resolveTheme,
  buildKbNote,
  safeThemePath,
  parseThemeSuggestion,
} from '../scripts/dashboard/server/lib/youtube-kb.js';

const THEMES = ['business', 'health', 'trading', 'education', 'ai-technology'];

describe('kbNoteFilename', () => {
  // The convention the OWNER actually follows by hand -- author first, so a
  // folder sorts by who said it. The page ignored this and led with the title.
  it('leads with the author', () => {
    assert.equal(
      kbNoteFilename({ author: 'Alex Hormozi', title: 'How to get rich', videoId: 'abcdefghijk' }),
      'alex-hormozi_how-to-get-rich.md',
    );
  });

  it('falls back to the video id when there is no author and no title', () => {
    assert.equal(kbNoteFilename({ videoId: 'abcdefghijk' }), 'abcdefghijk.md');
  });

  it('uses the title alone when the author is unknown', () => {
    assert.equal(
      kbNoteFilename({ title: 'Market regimes tested', videoId: 'abcdefghijk' }),
      'market-regimes-tested.md',
    );
  });

  it('keeps names short enough to survive a filesystem', () => {
    const name = kbNoteFilename({
      author: 'A'.repeat(80), title: 'B'.repeat(200), videoId: 'abcdefghijk',
    });
    assert.ok(name.length <= 120, `got ${name.length}`);
    assert.match(name, /\.md$/);
  });

  // A note whose name is a path is a write outside the knowledge base.
  it('cannot produce a path separator or a traversal', () => {
    const name = kbNoteFilename({
      author: '../../etc', title: 'a/b\\c', videoId: 'abcdefghijk',
    });
    assert.doesNotMatch(name, /[/\\]/);
    assert.doesNotMatch(name, /\.\./);
  });

  it('collapses punctuation rather than emitting it', () => {
    assert.equal(
      kbNoteFilename({ author: "Dr. Ellie Phillips", title: 'Oral care: the system!', videoId: 'x'.repeat(11) }),
      'dr-ellie-phillips_oral-care-the-system.md',
    );
  });
});

describe('parseThemeSuggestion', () => {
  it('reads the theme a model named on its own line', () => {
    assert.equal(parseThemeSuggestion('THEME: trading\n\n# Summary\n...'), 'trading');
  });

  it('is case and spacing tolerant', () => {
    assert.equal(parseThemeSuggestion('theme:   Health  \nrest'), 'health');
  });

  it('returns null when the model did not name one', () => {
    assert.equal(parseThemeSuggestion('# Summary\nno theme here'), null);
  });

  it('ignores the word theme inside the prose', () => {
    assert.equal(parseThemeSuggestion('# Summary\nThe theme: of this video is love'), null);
  });
});

describe('resolveTheme', () => {
  // The whole point. 24 folders already exist where the convention said 10, six
  // of them overlapping YouTube ones -- so a free-text theme makes the mess
  // worse. A suggestion only counts if it names a folder that already exists.
  it('accepts a suggestion that matches an existing theme', () => {
    assert.equal(resolveTheme('trading', THEMES), 'trading');
  });

  it('matches case-insensitively', () => {
    assert.equal(resolveTheme('Trading', THEMES), 'trading');
  });

  it('refuses a theme that does not exist rather than inventing a folder', () => {
    assert.equal(resolveTheme('cryptocurrency', THEMES), null);
  });

  it('refuses nothing at all', () => {
    assert.equal(resolveTheme(null, THEMES), null);
    assert.equal(resolveTheme('', THEMES), null);
  });
});

describe('safeThemePath', () => {
  const ROOT = '/kb';

  it('resolves a known theme under the knowledge dir', () => {
    assert.match(safeThemePath(ROOT, 'trading', THEMES), /trading$/);
  });

  // The theme comes off the wire. It CHOOSES the directory rather than sitting
  // under one, so it must be whitelisted before it is joined -- the same rule
  // the workspace `?branch=` segment needed.
  it('refuses a traversal even if it looks like a theme', () => {
    assert.throws(() => safeThemePath(ROOT, '../../etc', THEMES), /theme/i);
    assert.throws(() => safeThemePath(ROOT, 'trading/../../etc', THEMES), /theme/i);
  });

  it('refuses an absolute path', () => {
    assert.throws(() => safeThemePath(ROOT, '/etc/passwd', THEMES), /theme/i);
  });

  it('refuses an unknown theme', () => {
    assert.throws(() => safeThemePath(ROOT, 'not-a-theme', THEMES), /theme/i);
  });
});

describe('buildKbNote', () => {
  const base = {
    url: 'https://www.youtube.com/watch?v=abcdefghijk',
    videoId: 'abcdefghijk',
    title: 'How to get rich',
    author: 'Alex Hormozi',
    savedAt: '2026-08-03T12:00:00.000Z',
    summary: '## Key points\n- one\n- two',
    transcript: 'hello world transcript',
  };

  it('leads with the SUMMARY, which is the part worth reading', () => {
    const note = buildKbNote(base);
    assert.ok(note.indexOf('Key points') < note.indexOf('hello world transcript'));
  });

  it('keeps the transcript too', () => {
    assert.match(buildKbNote(base), /hello world transcript/);
  });

  it('carries provenance in frontmatter', () => {
    const note = buildKbNote(base);
    assert.match(note, /source: https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk/);
    assert.match(note, /video_id: abcdefghijk/);
    assert.match(note, /author: Alex Hormozi/);
    assert.match(note, /saved: 2026-08-03T12:00:00\.000Z/);
  });

  // Saving a transcript with no summary is still better than nothing, and is
  // exactly what a failed summarize should leave behind.
  it('still produces a note when there is no summary', () => {
    const note = buildKbNote({ ...base, summary: null });
    assert.match(note, /hello world transcript/);
    assert.doesNotMatch(note, /## Summary\s*\n\s*\n\s*##/);
  });

  it('refuses a note with neither summary nor transcript', () => {
    assert.throws(() => buildKbNote({ ...base, summary: null, transcript: '' }), /nothing to save/i);
  });
});
