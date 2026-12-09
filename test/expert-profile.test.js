import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  resolveExpertProfile, isPlainSegment, isSafeFileName,
} from '../scripts/core/expert-profile.js';
import { writePack } from './helpers/agent-pack-fixture.js';

// The profile of an agent PACK: body, frontmatter and listed skills. The old flat-file
// keys (extends, domain, directory, harness, model) are not pack keys any more.

function agentsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'expert-'));
}

test('a pack resolves to its body, frontmatter and skills list', () => {
  const dir = agentsDir();
  writePack(dir, 'helper', { persona: 'EXPERT-MARKER', skills: 'google-all, , smart-crawler ' });
  const p = resolveExpertProfile(dir, 'helper');
  assert.equal(p.name, 'helper');
  assert.match(p.body, /EXPERT-MARKER/);
  assert.equal(p.frontmatter.kind, 'specialist');
  assert.deepEqual(p.skills, ['google-all', 'smart-crawler']);
  assert.deepEqual(Object.keys(p).sort(), ['body', 'frontmatter', 'name', 'skills']);
});

test('a missing pack throws from the shared loader', () => {
  assert.throws(() => resolveExpertProfile(agentsDir(), 'nobody'), /Agent not found: AGENTS\/nobody\/agent\.md/);
});

test('an old flat file is refused, not profiled', () => {
  const dir = agentsDir();
  fs.writeFileSync(path.join(dir, 'old.md'), '# Agent: Old');
  assert.throws(() => resolveExpertProfile(dir, 'old'), /old flat role file/);
});

test('isSafeFileName admits real knowledge filenames but still blocks traversal', () => {
  // Measured on the live root: 223 of 431 knowledge files carry spaces,
  // apostrophes, parentheses or punctuation. A folder-name rule applied to
  // FILE names made 52 percent of the corpus unreadable.
  for (const good of [
    'playbook.md',
    'Beyond Coding - What Elite Software Engineers Do Differently.md',
    "I've got a new book.txt",
    'Fix Slow React Components in Seconds! (New Addon).md',
    'notes, part 2.md',
    // Real names on the live root. A `..` inside a name cannot traverse once
    // separators are refused, and 10 files depend on it being allowed.
    "Feeling stuck Here's why..txt",
    "It's gone... in 262 minutes.txt",
  ]) {
    assert.equal(isSafeFileName(good), true, `${good} must be readable`);
  }

  for (const bad of [
    '..', '.', '', 'sub/file.md', 'sub\file.md',
    'playbook.md:Zone.Identifier',   // NTFS alternate data stream
    'a*.md', 'a?.md', 'a|b.md', 'a<b.md', 'a>b.md', 'a"b.md',
    'trailing .', 'trailing ',       // Windows silently trims these
    'ctrl\u0001.md',
  ]) {
    assert.equal(isSafeFileName(bad), false, `${JSON.stringify(bad)} must be refused`);
  }
});

test('isPlainSegment stays strict for DOMAIN folder names', () => {
  // A domain is a folder we control (health, faith-ministry). Widening it to
  // match the file rule would let a space-named folder through for no gain.
  assert.equal(isPlainSegment('faith-ministry'), true);
  assert.equal(isPlainSegment('my domain'), false);
  assert.equal(isPlainSegment('health:Zone.Identifier'), false);
});
