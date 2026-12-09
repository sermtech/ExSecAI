import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  parsePromptFromFile,
  readPromptFiles,
  formatPromptCatalog,
  buildPromptCatalogBlock,
  watchPromptCatalog,
  listPromptRuns,
} from '../scripts/core/prompt-catalog.js';

// --- helpers ---

function tmpProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcat-'));
  fs.mkdirSync(path.join(dir, 'TASKS', 'PROMPTS'), { recursive: true });
  return dir;
}

function writePrompt(projectRoot, fileName, content) {
  fs.writeFileSync(path.join(projectRoot, 'TASKS', 'PROMPTS', fileName), content, 'utf8');
}

// Write a standalone prompt file and parse it (parsePromptFromFile statSync's
// the real path for created/updated times, so a real file is required).
function parseReal(content, fileName = 'f.md') {
  const root = tmpProject();
  const fp = path.join(root, 'TASKS', 'PROMPTS', fileName);
  fs.writeFileSync(fp, content, 'utf8');
  const parsed = parsePromptFromFile(fp, fileName, content);
  fs.rmSync(root, { recursive: true, force: true });
  return parsed;
}

const PROMPT_WITH_DESC = [
  'Status: Pending',
  'Type: prompt',
  'Prompt ID: id-1',
  'Folder: Work',
  'Tags: email, calendar',
  'Description: Scan all calendars and summarize the week with source links',
  '',
  '# Week Brief',
  '',
  'Step 1. do the thing',
  '',
].join('\n');

const PROMPT_NO_DESC = [
  'Status: Pending',
  'Type: prompt',
  'Prompt ID: id-2',
  'Folder: Personal',
  'Tags: events, scan',
  '',
  '# Find Events',
  '',
  'Step 1.',
  '',
].join('\n');

// --- parsePromptFromFile: Description ---

test('parsePromptFromFile: extracts Description when present', () => {
  const p = parseReal(PROMPT_WITH_DESC);
  assert.equal(p.description, 'Scan all calendars and summarize the week with source links');
});

test('parsePromptFromFile: description is undefined when absent', () => {
  const p = parseReal(PROMPT_NO_DESC);
  assert.equal(p.description, undefined);
});

test('parsePromptFromFile: Description does not leak into body text', () => {
  const p = parseReal(PROMPT_WITH_DESC);
  assert.ok(!p.text.includes('Scan all calendars'), 'body should not contain the description');
  assert.ok(p.text.includes('do the thing'));
});

// --- formatPromptCatalog ---

test('formatPromptCatalog: returns empty string for no prompts', () => {
  assert.equal(formatPromptCatalog([]), '');
});

test('formatPromptCatalog: reports the count and the folders', () => {
  const block = formatPromptCatalog([
    parseReal(PROMPT_WITH_DESC, 'a.md'),
    parseReal(PROMPT_NO_DESC, 'b.md'),
  ]);
  assert.match(block, /2 pre-written recipes/);
  assert.ok(block.includes('Personal'), 'names the folders present');
  assert.ok(block.includes('Work'), 'names the folders present');
});

test('formatPromptCatalog: points at app_index instead of enumerating', () => {
  const block = formatPromptCatalog([parseReal(PROMPT_WITH_DESC, 'a.md')]);
  assert.match(block, /app_index/);
  assert.ok(!block.includes('(file: a.md)'), 'filenames belong in app_index, not the prompt');
  assert.ok(!block.includes('Scan all calendars and summarize the week'),
    'per-prompt descriptions belong in app_index, not the system prompt');
});

/**
 * The reason this block was rewritten: at one line per prompt it measured 6,075
 * chars over 67 lines on the owner's real root and grew with every recipe, on
 * every chat turn. Cost must now be FLAT in the number of prompts.
 */
test('formatPromptCatalog: cost does not grow with the number of prompts', () => {
  const one = formatPromptCatalog([parseReal(PROMPT_WITH_DESC, 'a.md')]);
  const many = formatPromptCatalog(
    Array.from({ length: 200 }, (_, i) => parseReal(PROMPT_WITH_DESC, `p${i}.md`)),
  );
  // Only the count digits differ; allow a few chars of slack for "200" vs "1".
  assert.ok(Math.abs(many.length - one.length) < 20,
    `catalog must not scale with prompt count: 1 prompt -> ${one.length} chars, 200 -> ${many.length}`);
});

test('formatPromptCatalog: includes a consult-first gate instruction', () => {
  const block = formatPromptCatalog([parseReal(PROMPT_WITH_DESC, 'a.md')]);
  // hard gate: must instruct to consult before acting and ask on ambiguity
  assert.match(block, /before/i);
  assert.match(block, /TASKS\/PROMPTS/);
  assert.match(block, /ask/i); // ask-on-ambiguity
});

// --- buildPromptCatalogBlock (fs) ---

test('buildPromptCatalogBlock: scans TASKS/PROMPTS and counts the prompts it finds', () => {
  const root = tmpProject();
  writePrompt(root, 'prompt-week.md', PROMPT_WITH_DESC);
  writePrompt(root, 'prompt-events.md', PROMPT_NO_DESC);
  const block = buildPromptCatalogBlock(root);
  assert.match(block, /2 pre-written recipes/);
  assert.ok(block.includes('Work') && block.includes('Personal'), 'both folders named');
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildPromptCatalogBlock: ignores non-prompt and malformed files without crashing', () => {
  const root = tmpProject();
  writePrompt(root, 'prompt-week.md', PROMPT_WITH_DESC);
  // a markdown file that is not a prompt (no Type: prompt, no Prompt ID)
  writePrompt(root, 'notes.md', '# Just notes\n\nnothing here\n');
  // a stray non-md artifact and a directory should not break the scan
  writePrompt(root, 'PROMPTS.zip', 'binary-ish');
  fs.mkdirSync(path.join(root, 'TASKS', 'PROMPTS', 'prompt-week_output'));
  const block = buildPromptCatalogBlock(root);
  assert.match(block, /1 pre-written recipes/, 'only the real prompt is counted');
  assert.ok(!block.includes('Just notes'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('buildPromptCatalogBlock: returns empty string when PROMPTS dir missing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pcat-empty-'));
  assert.equal(buildPromptCatalogBlock(root), '');
  fs.rmSync(root, { recursive: true, force: true });
});

// --- readPromptFiles still works after the lift ---

test('readPromptFiles: returns parsed prompts from a TASKS dir', () => {
  const root = tmpProject();
  writePrompt(root, 'prompt-week.md', PROMPT_WITH_DESC);
  const prompts = readPromptFiles(path.join(root, 'TASKS'));
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].title, 'Week Brief');
  assert.equal(prompts[0].description, 'Scan all calendars and summarize the week with source links');
  fs.rmSync(root, { recursive: true, force: true });
});

// --- listPromptRuns ---

test('listPromptRuns enumerates date dirs newest-first with file entries', () => {
  const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-runs-'));
  const promptsDir = path.join(tasksDir, 'PROMPTS');
  fs.mkdirSync(promptsDir, { recursive: true });
  const file = path.join(promptsDir, 'prompt-demo.md');
  fs.writeFileSync(file, '# Demo\n\nType: prompt\nPrompt ID: pid-1\n\nBody');
  const outDir = path.join(promptsDir, 'prompt-demo_output');
  for (const d of ['2026-06-01', '2026-06-15']) {
    fs.mkdirSync(path.join(outDir, d), { recursive: true });
    fs.writeFileSync(path.join(outDir, d, 'result.md'), `# run ${d}`);
  }
  const runs = listPromptRuns(tasksDir, 'pid-1');
  assert.equal(runs.length, 2);
  assert.equal(runs[0].date, '2026-06-15'); // newest first
  assert.equal(runs[0].files[0].name, 'result.md');
  assert.ok(runs[0].files[0].size > 0);
  fs.rmSync(tasksDir, { recursive: true, force: true });
});

test('listPromptRuns ignores non-date subfolders and nested directories', () => {
  const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-runs-nd-'));
  const promptsDir = path.join(tasksDir, 'PROMPTS');
  fs.mkdirSync(promptsDir, { recursive: true });
  fs.writeFileSync(path.join(promptsDir, 'prompt-demo.md'), '# Demo\n\nType: prompt\nPrompt ID: pid-nd\n\nBody');
  const outDir = path.join(promptsDir, 'prompt-demo_output');
  fs.mkdirSync(path.join(outDir, '2026-06-23'), { recursive: true });
  fs.writeFileSync(path.join(outDir, '2026-06-23', 'result.json'), '{}');
  fs.mkdirSync(path.join(outDir, '2026-06-23', 'yt-tmp'), { recursive: true }); // nested dir must be skipped
  fs.mkdirSync(path.join(outDir, 'not-a-date'), { recursive: true }); // non-date dir must be skipped
  const runs = listPromptRuns(tasksDir, 'pid-nd');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].date, '2026-06-23');
  assert.equal(runs[0].files.length, 1);
  assert.equal(runs[0].files[0].name, 'result.json');
  fs.rmSync(tasksDir, { recursive: true, force: true });
});

test('listPromptRuns returns [] when no output dir exists', () => {
  const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-runs2-'));
  fs.mkdirSync(path.join(tasksDir, 'PROMPTS'), { recursive: true });
  const file = path.join(tasksDir, 'PROMPTS', 'prompt-x.md');
  fs.writeFileSync(file, '# X\n\nType: prompt\nPrompt ID: pid-2\n\nBody');
  assert.deepEqual(listPromptRuns(tasksDir, 'pid-2'), []);
  fs.rmSync(tasksDir, { recursive: true, force: true });
});

test('listPromptRuns throws on unknown prompt id (fail fast)', () => {
  const tasksDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-runs3-'));
  assert.throws(() => listPromptRuns(tasksDir, 'nope'), /not found/i);
  fs.rmSync(tasksDir, { recursive: true, force: true });
});

// --- watchPromptCatalog: warm calls read memory, refreshed on task changes ---

test('a watched TASKS dir serves the prompt list from memory and shows added/removed prompts after the change is reported', async () => {
  const root = tmpProject();
  const events = new EventEmitter();
  const detach = watchPromptCatalog(path.join(root, 'TASKS'), events);
  try {
    writePrompt(root, 'prompt-week.md', PROMPT_WITH_DESC);
    assert.match(buildPromptCatalogBlock(root), /1 pre-written recipes/); // cold: read from disk
    writePrompt(root, 'prompt-events.md', PROMPT_NO_DESC);
    assert.match(buildPromptCatalogBlock(root), /1 pre-written recipes/, 'warm: served from memory, change not reported yet');

    events.emit('change');
    assert.match(buildPromptCatalogBlock(root), /2 pre-written recipes/);

    fs.rmSync(path.join(root, 'TASKS', 'PROMPTS', 'prompt-week.md'));
    events.emit('change');
    // Right after the report, never older than the change (stale entry reads the disk).
    assert.match(buildPromptCatalogBlock(root), /1 pre-written recipes/);
    await new Promise((r) => setTimeout(r, 50)); // let the async refresh land
    assert.match(buildPromptCatalogBlock(root), /1 pre-written recipes/);
    writePrompt(root, 'prompt-week.md', PROMPT_WITH_DESC);
    assert.match(buildPromptCatalogBlock(root), /1 pre-written recipes/, 'refreshed list is served from memory');
  } finally {
    detach();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
