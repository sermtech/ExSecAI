/**
 * The generated steering.md must not advertise directives that do nothing
 * (2026-08-06).
 *
 * `generateWorkflow` wrote a steering.md offering five directives -- HALT,
 * PAUSE, SKIP_PHASE, RESTART_BRANCH, SWAP_PERSONA -- while `checkSteering`
 * implements exactly two. The other three were parsed only to log
 * `[WARN] Steering directive "X" is not implemented`, so a user who read the
 * file and followed it got silence. Nothing in the app ever surfaced that warn
 * line.
 *
 * The honoured set is DERIVED from workflow-steering.js's source rather than
 * restated here: a second copy of the rule is how the two copies start
 * disagreeing (see the council model cascade in CLAUDE.md). If checkSteering
 * gains or loses a directive, this test moves with it.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { generateWorkflow } from '../scripts/supervisor/workflow-generator.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STEERING_MODULE = path.join(HERE, '..', 'scripts', 'supervisor', 'workflow-steering.js');

/**
 * Read the two directive sets straight out of checkSteering:
 *  - honoured: every literal a steering line is actually compared against
 *  - dead:     the `knownDead` array, which exists only to log a warning
 */
function steeringModuleDirectives() {
  // Normalise line endings: this repo's sources are CRLF on disk, and a '\n}\n'
  // delimiter silently never matches there (the first version of this test
  // reported "could not delimit checkSteering" and looked like a product bug).
  const src = fs.readFileSync(STEERING_MODULE, 'utf8').replace(/\r\n/g, '\n');

  const start = src.indexOf('export function checkSteering');
  assert.ok(start >= 0, 'checkSteering not found in workflow-steering.js -- update this test');
  const fnEnd = src.indexOf('\n}\n', start);
  assert.ok(fnEnd > start, 'could not delimit checkSteering -- update this test');
  const fn = src.slice(start, fnEnd);

  const deadMatch = fn.match(/knownDead\s*=\s*\[([^\]]*)\]/);
  assert.ok(deadMatch, 'knownDead array not found in checkSteering -- update this test');
  const dead = [...deadMatch[1].matchAll(/'([A-Z_]+)'/g)].map(m => m[1]);
  assert.ok(dead.length > 0, 'knownDead parsed as empty -- update this test');

  // `trimmed === 'HALT'` / `trimmed.startsWith('SKIP_PHASE ')`
  const honoured = [...fn.matchAll(/trimmed\s*(?:===|\.startsWith\()\s*'([A-Z_]+)\s?'/g)]
    .map(m => m[1]);
  assert.ok(honoured.length > 0, 'no honoured directive literals found -- update this test');

  return { honoured: [...new Set(honoured)], dead: [...new Set(dead)] };
}

/** Every ALL-CAPS token the generated file presents as a directive. */
function advertisedDirectives(steering) {
  return [...new Set(
    steering.split('\n')
      .map(l => l.match(/^#\s*([A-Z][A-Z_]{2,})\b/))
      .filter(Boolean)
      .map(m => m[1]),
  )];
}

function minimalBrief(name) {
  return {
    name,
    phases: [{ name: 'Phase 1', branches: [{ name: 'B1', description: 'do the thing' }], gate: null, afterPhaseNums: null }],
    agents: [],
    skills: [],
  };
}

describe('generated steering.md advertises only what checkSteering honours', () => {
  let tmp;
  let steering;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-steering-'));
    generateWorkflow(minimalBrief('Steering Test'), path.join(tmp, 'out'));
    steering = fs.readFileSync(path.join(tmp, 'out', 'steering.md'), 'utf8');
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('advertises no directive that checkSteering only logs a warning for', () => {
    const { dead } = steeringModuleDirectives();
    const advertised = advertisedDirectives(steering);

    const offered = advertised.filter(d => dead.includes(d));
    assert.deepEqual(offered, [],
      `steering.md offers ${offered.join(', ')}, which checkSteering does nothing with`);
  });

  it('advertises every directive checkSteering does honour', () => {
    // The fix must be "stop offering what does not work", not "stop offering
    // anything" -- a file with no directives is no more useful than a lying one.
    const { honoured } = steeringModuleDirectives();
    const advertised = advertisedDirectives(steering);

    for (const d of honoured) {
      assert.ok(advertised.includes(d), `steering.md never mentions the working directive ${d}`);
    }
  });

  it('advertises nothing beyond the honoured set', () => {
    const { honoured } = steeringModuleDirectives();
    const advertised = advertisedDirectives(steering);

    const unknown = advertised.filter(d => !honoured.includes(d));
    assert.deepEqual(unknown, [],
      `steering.md offers ${unknown.join(', ')}, which checkSteering does not implement`);
  });

  it('points at the channel that does control a single branch', () => {
    // Per-branch pause/play/stop/skip exist -- as queued dashboard commands, not
    // as steering directives. Say so, or the reader concludes it is impossible.
    assert.match(steering, /dashboard/i, 'the file does not say where per-branch control lives');
  });

  it('says the file is re-read while the workflow runs', () => {
    assert.match(steering, /re-read/i, 'a user has no way to know an edit mid-run takes effect');
  });

  it('is ASCII only (it is read and written on a Windows console)', () => {
    const bad = [...steering].filter(ch => ch.charCodeAt(0) > 126);
    assert.deepEqual(bad, [], `non-ASCII characters in steering.md: ${JSON.stringify(bad)}`);
  });
});
