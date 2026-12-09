/**
 * TDD for the whole-block context budget in scripts/supervisor/bootstrap-context.js.
 * Replaces the old fixed-8000-char PER-FILE cap with a character budget
 * (context_budget_chars, default 20000) spent top-down in profile order:
 *   1. each file is taken WHOLE while the budget allows
 *   2. the first file that does not fit is cut to a HEAD at a line boundary
 *   3. every file after that is dropped whole
 * and the block always says out loud which files were dropped, and which
 * profile files were not on disk at all.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { loadBootstrapContext, DEFAULT_CONTEXT_BUDGET_CHARS, DEFAULT_CONTEXT_PROFILES } from '../scripts/supervisor/bootstrap-context.js';

/**
 * An EXPLICIT file list, passed straight to loadBootstrapContext rather than
 * naming the 'full' profile. These tests are about the BUDGET, so they must not
 * fail when the profile's membership changes -- which it did on 2026-09-16, and
 * which broke five of them until this was decoupled. The profile's actual
 * composition is pinned by its own test at the bottom of this file, where a
 * change to it SHOULD fail loudly.
 */
const PROFILE_FILES = [
  'MEMORY/SOUL.md',
  'MEMORY/core.md',
  'MEMORY/system-overview.md',
  'MEMORY/knowledge/personal/learnings.md',
];

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-budget-'));
}

function writeSettings(root, settings) {
  const dir = path.join(root, 'CONFIG');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'advanced-settings.json'), JSON.stringify(settings), 'utf8');
}

function makeContent(index, size) {
  const line = `line-${index}-` + 'x'.repeat(50) + '\n';
  let content = '';
  while (content.length < size) content += line;
  return content.slice(0, size);
}

/** Seeds the four test files at the given sizes; returns their contents. */
function seedFiles(root, sizes) {
  return PROFILE_FILES.map((rel, i) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const content = makeContent(i, sizes[i]);
    fs.writeFileSync(p, content, 'utf8');
    return content;
  });
}

test('default budget constant is 20000', () => {
  assert.equal(DEFAULT_CONTEXT_BUDGET_CHARS, 20000);
});

test('total returned block length stays within budget plus the dropped-files notice', () => {
  const root = tmpRoot();
  seedFiles(root, [7000, 7000, 7000, 40000]); // 61000 total, well over budget
  writeSettings(root, { context_budget_chars: 20000 });
  const out = loadBootstrapContext(PROFILE_FILES, root);

  const noticeMatch = out.match(/\[bootstrap: dropped[^\]]*\]/);
  assert.ok(noticeMatch, 'expected a dropped-files notice line');
  const bodyLen = out.length - noticeMatch[0].length;
  // Body must fit the budget; allow generous slack for the wrapper/separator overhead.
  assert.ok(bodyLen <= 20000 + 300, `expected body <= ~20300 chars, got ${bodyLen}`);
});

test('the first file in the profile survives intact when it alone fits', () => {
  const root = tmpRoot();
  const contents = seedFiles(root, [3000, 30000, 30000, 30000]);
  writeSettings(root, { context_budget_chars: 20000 });
  const out = loadBootstrapContext(PROFILE_FILES, root);
  assert.ok(out.includes(contents[0]), 'first file content must appear unmodified');
});

test('the boundary file keeps its head while the file after it is dropped whole', () => {
  const root = tmpRoot();
  const contents = seedFiles(root, [7000, 7000, 7000, 40000]); // 61000 total, over the 20000 budget
  writeSettings(root, { context_budget_chars: 20000 });
  const out = loadBootstrapContext(PROFILE_FILES, root);

  // system-overview.md (index 2) is the boundary file: it does not fully fit, so its
  // TAIL must be dropped (truncated head kept) rather than the whole file being dropped.
  const headOfThird = contents[2].slice(0, 100);
  assert.ok(out.includes(headOfThird), 'the squeezed file must survive as a truncated head, not vanish entirely');
  assert.ok(!out.includes('system-overview.md'), 'a file that kept its head must not appear in the dropped notice');

  // learnings.md (index 3) never gets a look-in once the budget is exhausted by the head cuts above it.
  assert.ok(!out.includes(contents[3]), 'the file after the boundary must be dropped whole');
  assert.ok(out.includes('learnings.md'), 'the wholly-dropped file must be named in the notice');
});

test('the dropped-files notice names every casualty by filename', () => {
  const root = tmpRoot();
  seedFiles(root, [3000, 3000, 3000, 3000]); // 12000 total
  writeSettings(root, { context_budget_chars: 5000 });
  const out = loadBootstrapContext(PROFILE_FILES, root);
  assert.ok(out.includes('system-overview.md'), 'names system-overview.md as dropped');
  assert.ok(out.includes('learnings.md'), 'names learnings.md as dropped');
});

test('a tiny budget still produces a notice, never a silent empty block', () => {
  const root = tmpRoot();
  seedFiles(root, [7424, 9812, 9377, 76000]); // real live sizes from the owner's root
  writeSettings(root, { context_budget_chars: 1000 });
  const out = loadBootstrapContext(PROFILE_FILES, root);
  assert.notEqual(out, '');
  assert.match(out, /\[bootstrap: dropped/);
});

test('a profile that fits entirely under budget produces no notice and byte-identical content', () => {
  const root = tmpRoot();
  const contents = seedFiles(root, [1000, 1000, 1000, 1000]); // 4000 total, under default 20000
  // No advanced-settings.json at all -- default budget applies.
  const out = loadBootstrapContext(PROFILE_FILES, root);
  const expected = '\n--- Bootstrap Context ---\n' + contents.join('\n\n---\n\n') + '\n--- End Bootstrap Context ---\n';
  assert.equal(out, expected);
  assert.ok(!out.includes('[bootstrap:'), 'no drop notice when everything fits');
});

test('a profile file missing from disk is named, not silently skipped', () => {
  const root = tmpRoot();
  // Seed only the first two of the four `full`-profile files.
  for (const rel of PROFILE_FILES.slice(0, 2)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, makeContent(0, 500), 'utf8');
  }
  const out = loadBootstrapContext(PROFILE_FILES, root);
  assert.match(out, /not found on this data root/);
  assert.ok(out.includes('system-overview.md'), 'names the missing system-overview.md');
  assert.ok(out.includes('learnings.md'), 'names the missing learnings.md');
  assert.ok(!out.includes('char budget'), 'a missing file is not a budget drop');
});

test('every profile file missing still yields a block that says so', () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, 'MEMORY'), { recursive: true });
  const out = loadBootstrapContext(PROFILE_FILES, root);
  assert.notEqual(out, '', 'must not collapse to an empty string when nothing is on disk');
  assert.match(out, /not found on this data root/);
});

test('absent context_budget_chars falls back to 20000', () => {
  const root = tmpRoot();
  // 21000 total: exceeds the default 20000 budget by exactly enough to drop the tail two files whole.
  seedFiles(root, [10000, 10000, 500, 500]);
  const out = loadBootstrapContext(PROFILE_FILES, root);
  // Over the 20000 default -> the last two files must be dropped entirely, not just truncated.
  const contents3 = fs.readFileSync(path.join(root, PROFILE_FILES[2]), 'utf8');
  const contents4 = fs.readFileSync(path.join(root, PROFILE_FILES[3]), 'utf8');
  assert.ok(!out.includes(contents3), 'third file must not survive once default budget is exceeded');
  assert.ok(!out.includes(contents4), 'fourth file must not survive once default budget is exceeded');
});

test('invalid context_budget_chars falls back to 20000, not zero or infinity', () => {
  const root = tmpRoot();
  seedFiles(root, [10000, 10000, 500, 500]); // 21000 total, same shape as the default-fallback case above
  writeSettings(root, { context_budget_chars: -5 });
  const out = loadBootstrapContext(PROFILE_FILES, root);
  const contents4 = fs.readFileSync(path.join(root, PROFILE_FILES[3]), 'utf8');
  assert.ok(!out.includes(contents4), 'invalid setting must fall back to the 20000 default, not "no limit"');

  const root2 = tmpRoot();
  seedFiles(root2, [10000, 10000, 500, 500]);
  writeSettings(root2, { context_budget_chars: 'lots' });
  const out2 = loadBootstrapContext(PROFILE_FILES, root2);
  const contents4b = fs.readFileSync(path.join(root2, PROFILE_FILES[3]), 'utf8');
  assert.ok(!out2.includes(contents4b), 'non-numeric setting must fall back to the 20000 default');
});

/**
 * The composition of `full` is a real contract, not an implementation detail:
 * it is what every chat turn and every task turn pays for. It must be ONE list
 * (default-settings.js), and it must not quietly regrow. Before 2026-09-16 it
 * also carried system-overview.md (hand-written, wrong in five checked places)
 * and knowledge/personal/learnings.md (a 76 KB file spliced to 8 KB on EVERY
 * turn). If either returns, this test should be the thing that objects.
 */
test('the default full profile is exactly SOUL, core and the generated APP-MAP', () => {
  assert.deepEqual(DEFAULT_CONTEXT_PROFILES.full.files, [
    'MEMORY/SOUL.md',
    'MEMORY/core.md',
    'MEMORY/APP-MAP.md',
  ]);
});

test('the default profiles are the same object as default-settings.js, not a copy', async () => {
  const { DEFAULT_SETTINGS } = await import('../scripts/core/default-settings.js');
  assert.equal(DEFAULT_CONTEXT_PROFILES, DEFAULT_SETTINGS.context_profiles,
    'bootstrap-context must re-export the one definition, never restate it');
});
