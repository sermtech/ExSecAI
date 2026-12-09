/**
 * ONE harness list: `scripts/core/agent-harness.js#AGENT_HARNESSES`. Plan
 * docs/plans/2026-10-21-general-manager.md, step B1.
 *
 * Three drifted copies of the list once lived in the dashboard server
 * (workspace-agent-manager.js `CHAT_BACKENDS`, agent-chat.js#setBackend, and the
 * chat socket's `set_backend`, which coerced any unknown name to pi in silence).
 * Adding a harness to core then left every copy refusing or coercing it.
 *
 * WHAT THIS CHECKS, under scripts/dashboard/server (comments stripped first):
 *   1. an ARRAY literal holding both 'pi' and 'claude-code' (any order, any other
 *      members) -- a second harness list;
 *   2. a TWO-WAY equality check, `x !== 'pi' && x !== 'claude-code'` or
 *      `x === 'pi' || x === 'claude-code'` (either order) -- a list written as a
 *      condition.
 * WHAT IT DELIBERATELY DOES NOT FLAG: a single comparison about one harness's own
 * behaviour (`backend === 'claude-code'` to pick the Claude lane), an object keyed
 * by harness (a lane table such as agent-chat.js `_lanes`), or a ternary that
 * normalises one value (`x === 'claude-code' ? 'claude-code' : 'pi'`). Those are
 * about a specific harness, not a list of all of them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_ROOT = path.join(REPO, 'scripts', 'dashboard', 'server');

/** Source with block and line comments removed; strings are kept (they are what we look for). */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

const Q = `['"]`;
const H = `${Q}(pi|claude-code)${Q}`;
// An array literal with no nested brackets that names both harnesses.
const ARRAY_RE = /\[[^[\]]*\]/g;
const hasBoth = (s) => new RegExp(`${Q}pi${Q}`).test(s) && new RegExp(`${Q}claude-code${Q}`).test(s);
// `<op> 'a' <&& or ||> <operand> <op> 'b'` where a and b are the two different harnesses.
const TWO_WAY_RE = new RegExp(`(?:===|!==|==|!=)\\s*${H}\\s*(?:&&|\\|\\|)\\s*[\\w.$?()\\[\\]]+\\s*(?:===|!==|==|!=)\\s*${H}`, 'g');

/** The literal-harness-list findings in one source text. */
function findHarnessLists(src) {
  const code = stripComments(src);
  const hits = [];
  for (const m of code.match(ARRAY_RE) || []) if (hasBoth(m)) hits.push(m.replace(/\s+/g, ' '));
  for (const m of code.matchAll(TWO_WAY_RE)) if (m[1] !== m[2]) hits.push(m[0].replace(/\s+/g, ' '));
  return hits;
}

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.(m?js|ts)$/.test(e.name)) yield p;
  }
}

// The instrument first: it must catch each shape it claims to and pass each it claims not to.
test('the detector catches a harness list in each shape it names', () => {
  assert.equal(findHarnessLists("const B = ['pi', 'claude-code'];").length, 1);
  assert.equal(findHarnessLists('const B = ["claude-code", "claude", "pi"];').length, 1);
  assert.equal(findHarnessLists("if (name !== 'pi' && name !== 'claude-code') throw x;").length, 1);
  assert.equal(findHarnessLists("ok = b === 'claude-code' || b === 'pi';").length, 1);
  assert.equal(findHarnessLists("for (const lane of ['pi', 'claude-code']) {}").length, 1);
});

test('the detector leaves single-harness comparisons, lane tables, ternaries and comments alone', () => {
  assert.deepEqual(findHarnessLists("if (backend === 'claude-code') promptClaude();"), []);
  assert.deepEqual(findHarnessLists("const lanes = { 'pi': a, 'claude-code': b };"), []);
  assert.deepEqual(findHarnessLists("const b = x === 'claude-code' ? 'claude-code' : 'pi';"), []);
  assert.deepEqual(findHarnessLists("// expected ['pi', 'claude-code']\n/* x !== 'pi' && x !== 'claude-code' */"), []);
  assert.deepEqual(findHarnessLists("ok = a === 'pi' && b === 'pi';"), []);
});

test('no literal harness list under scripts/dashboard/server (use core/agent-harness.js#AGENT_HARNESSES)', () => {
  const found = [];
  for (const file of walk(SCAN_ROOT)) {
    for (const hit of findHarnessLists(fs.readFileSync(file, 'utf8'))) {
      found.push(`${path.relative(REPO, file).replace(/\\/g, '/')}: ${hit}`);
    }
  }
  assert.deepEqual(found, [], `literal harness lists found -- import AGENT_HARNESSES instead:\n${found.join('\n')}`);
});
