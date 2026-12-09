// Doc rail for the agent pack format (docs/architecture/agent-pack.md).
// The doc's example agent.md must BE the fixture, the doc's key table must agree
// with the validator's key lists (one definition: scripts/core/agent-pack-validate.js),
// and the real validator must find nothing in the fixture.
// Plan: docs/plans/2026-11-17-agents-as-individuals-plan.md step 5; spec 6a.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  validatePack, PACK_KEYS, VALUE_REQUIRED_KEYS, KINDS, BODY_SECTIONS,
} from '../scripts/core/agent-pack-validate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = path.join(ROOT, 'docs', 'architecture', 'agent-pack.md');
const PACK = path.join(ROOT, 'test', 'fixtures', 'agent-packs', 'studies-career');
const EXAMPLE_MARKER = '<!-- example: test/fixtures/agent-packs/studies-career/agent.md -->';

const lf = (s) => s.replace(/\r\n/g, '\n');
const read = (p) => lf(fs.readFileSync(p, 'utf8'));

function docExample(doc) {
  const at = doc.indexOf(EXAMPLE_MARKER);
  assert.notEqual(at, -1, `doc is missing the marker ${EXAMPLE_MARKER}`);
  const m = doc.slice(at).match(/```markdown\n([\s\S]*?)\n```/);
  assert.ok(m, 'no ```markdown block after the example marker');
  return m[1];
}

// Rows of the "## agent.md keys" table: | `key` | Meaning | Format | Value |
function keyRows(doc) {
  const start = doc.indexOf('## agent.md keys');
  assert.notEqual(start, -1, 'doc is missing the "## agent.md keys" section');
  const end = doc.indexOf('\n## ', start + 1);
  const section = doc.slice(start, end === -1 ? undefined : end);
  return [...section.matchAll(/^\| `([a-z_]+)` \|[^|]*\|([^|]*)\|([^|]*)\|/gm)]
    .map((m) => ({ key: m[1], format: m[2].trim(), value: m[3].trim() }));
}

test('agent pack doc: its example agent.md is the fixture, byte for byte (LF)', () => {
  assert.equal(docExample(read(DOC)), read(path.join(PACK, 'agent.md')).replace(/\n$/, ''));
});

test('agent pack doc: the key table lists PACK_KEYS in order', () => {
  assert.deepEqual(keyRows(read(DOC)).map((r) => r.key), PACK_KEYS);
});

test('agent pack doc: "required" rows are exactly VALUE_REQUIRED_KEYS; the rest say what blank means', () => {
  const rows = keyRows(read(DOC));
  assert.deepEqual(rows.filter((r) => r.value === 'required').map((r) => r.key).sort(), [...VALUE_REQUIRED_KEYS].sort());
  for (const r of rows.filter((x) => x.value !== 'required')) assert.match(r.value, /^blank = /, r.key);
});

test('agent pack doc: the kind values and body sections match the validator', () => {
  const doc = read(DOC);
  const kind = keyRows(doc).find((r) => r.key === 'kind');
  assert.deepEqual([...kind.format.matchAll(/`([^`]+)`/g)].map((m) => m[1]), KINDS);
  for (const s of BODY_SECTIONS) assert.ok(doc.includes(`\`## ${s}\``), `doc names section ## ${s}`);
});

test('agent pack fixture: the validator finds nothing', () => {
  const agentText = read(path.join(PACK, 'agent.md'));
  const skills = parseSkills(agentText);
  assert.deepEqual(validatePack({ slug: 'studies-career', agentText, availableSkills: skills, maxBodyChars: 24000 }), []);
});

test('agent pack fixture: MEMORY.md has schema sections 1-8 and well-formed deadlines', () => {
  const mem = read(path.join(PACK, 'MEMORY.md'));
  const nums = [...mem.matchAll(/^## (\d)\. /gm)].map((m) => Number(m[1]));
  assert.deepEqual(nums, [1, 2, 3, 4, 5, 6, 7, 8]);
  const lines = mem.split('\n');
  const deadlines = lines.slice(lines.findIndex((l) => l.startsWith('## 8.')) + 1).filter((l) => l.trim());
  assert.ok(deadlines.length >= 1, 'section 8 lists at least one deadline');
  for (const line of deadlines) {
    assert.match(line, /^- \d{4}-\d{2}-\d{2}: .+ -- .+$/, `deadline line "${line}"`);
  }
  const dates = deadlines.map((l) => l.slice(2, 12));
  assert.deepEqual(dates, [...dates].sort(), 'deadlines are soonest first');
});

function parseSkills(text) {
  const line = text.split('\n').find((l) => l.startsWith('skills:'));
  return line.slice('skills:'.length).split(',').map((s) => s.trim()).filter(Boolean);
}
