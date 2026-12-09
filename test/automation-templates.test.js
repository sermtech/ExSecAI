/**
 * EVERY SHIPPED TEMPLATE COPIES, LOADS, VALIDATES AND PLANS.
 *
 * This is the test that keeps eight example automations honest, and it is
 * deliberately stronger than `npm run typecheck:automation`. A typecheck proves
 * the template compiles WHERE IT SITS -- inside the repo, importing
 * `../graph/authoring.ts`, under a strict tsconfig. That is not where a template
 * ever runs.
 *
 * A template runs as a COPY in a data root, importing `./engine.ts`, under no
 * tsconfig at all. `scripts/new-automation.js` performs two rewrites to get it
 * there, and both are real transformations that can silently stop matching. So
 * this test drives the real transform into a real temp root and asks the real
 * loader to accept the result. What it proves, per template:
 *
 *   the import rewrite worked      -- or the dynamic import cannot resolve the engine
 *   the id rewrite worked          -- or `loadAutomation` refuses the renamed copy
 *   `build(caps)` wires a graph    -- it is called with the plan's throwing stubs
 *   the graph is WELL FORMED       -- `validateGraph`, inside the loader
 *   every node is REACHABLE        -- `findUnreachable`, inside the loader
 *   the plan renders               -- so an approver can read it before arming
 *
 * The reachability check is the one worth naming. It was test-only until
 * 2026-09-09, and the first thing it caught when the loader started enforcing it
 * was a legitimate error-edge handler in the first live automation. A template
 * with an orphan node would otherwise run as a list of `blocked` nodes and report
 * success.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TEMPLATES_DIR,
  createAutomation,
  listTemplates,
  renderTemplate,
} from '../scripts/new-automation.js';
import {
  loadAutomation,
  resolveAutomationModule,
  resolveAutomationsDir,
} from '../scripts/supervisor/automation-module.js';
import { buildPlan, planningCapabilities, renderPlan } from '../scripts/supervisor/automation-plan.js';
import {
  BARE_CAPABILITIES, CLOSED_ACTIONS, NAMESPACED_CAPABILITIES, declaredActions,
} from '../scripts/automation/src/graph/define.ts';

import { createNodeEnv } from '../scripts/supervisor/automation-node-env.js';
const CODE_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// What every caller of `loadAutomation` must now supply; no typed node runs in these tests.
const NODE_ENV = createNodeEnv({ runDir: 'runs/test' }).nodeEnv;

/** An account, because several templates REFUSE to build without one. */
const ACCOUNT = 'templates@example.invalid';

/** A throwaway data root. NEVER the live one -- see the root AGENTS.md. */
function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-tpl-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const TEMPLATES = listTemplates();

test('the shipped set is the nine examples plus the original', () => {
  // A guard on the LIST, not on any one file: a template added without a
  // `const ID` line is silently uncopyable, and a template deleted is an example
  // the docs still promise. Update this list deliberately.
  assert.deepEqual(TEMPLATES, [
    'ambient-watch',
    'awaited-reply',
    'board-call-for-items',
    'credential-canary',
    'daily-brief',
    'desk-check',
    'failure-triage',
    'form-fulfilment',
    'inbox-triage',
    'meeting-prep',
    'member-occasions',
    'morning-readiness',
    'playlist-cursor',
    'priority-inbox',
    'queue-worker',
    'roster-gap-check',
  ]);
});

test('chain-thinker is NOT offered as a template', () => {
  // It lives in the same directory and ends `.declared.ts`, but it is round-trip
  // test infrastructure: a bare `workflow` export with no `defineAutomation`.
  // Copying it would produce a file the loader refuses, so the listing must not
  // offer it.
  assert.equal(fs.existsSync(path.join(TEMPLATES_DIR, 'chain-thinker.declared.ts')), true);
  assert.equal(TEMPLATES.includes('chain-thinker'), false);
});

for (const template of TEMPLATES) {
  test(`${template}: copies, loads, validates and plans`, async (t) => {
    const dataRoot = tempRoot(t);
    const { file, name, form } = createAutomation({ dataRoot, codeRoot: CODE_ROOT, template });

    assert.equal(name, template);

    if (form === 'split') {
      // The SPLIT form: wiring in graph.json, bodies beside it. The engine import
      // is one level deeper than the module form's, because the copy lives in its
      // own directory.
      assert.equal(file, path.join(resolveAutomationsDir(dataRoot), template, 'graph.json'));
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(doc.id, template);
      assert.equal(doc.$schema, '../automation-graph.schema.json');
      assert.equal(
        fs.existsSync(path.join(resolveAutomationsDir(dataRoot), 'automation-graph.schema.json')), true,
        'the scaffold wrote the schema the copy points at',
      );
      // A template made only of typed nodes has no bodies.ts at all (`inbox-triage`).
      if (fs.existsSync(path.join(TEMPLATES_DIR, template, 'bodies.ts'))) {
        const bodies = fs.readFileSync(path.join(path.dirname(file), 'bodies.ts'), 'utf8');
        assert.doesNotMatch(bodies, /\.\.\/\.\.\/graph\//, 'no relative engine import survived the copy');
        assert.match(bodies, /from '\.\.\/engine\.ts'/, 'and it points at the generated shim');
      } else {
        assert.equal(fs.existsSync(path.join(path.dirname(file), 'bodies.ts')), false, 'a typed-only template copies no code');
      }
    } else {
      assert.equal(file, resolveAutomationModule(dataRoot, template));
      const source = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(source, /\.\.\/graph\//, 'no relative engine import survived the copy');
      assert.match(source, /from '\.\/engine\.ts'/, 'and it points at the generated shim');
    }

    // THE REAL LOADER, which is what enforces validate + reachable in production.
    const { workflow, definition } = await loadAutomation({
      dataRoot,
      codeRoot: CODE_ROOT,
      nodeEnv: NODE_ENV,
      name: template,
      makeCaps: () => planningCapabilities({ account: ACCOUNT }),
    });

    assert.equal(definition.id, template);
    assert.ok(workflow.graph.nodes.length > 1, 'a template with one node teaches nothing');

    const plan = buildPlan({ definition, workflow, file });
    assert.ok(plan.triggers.length > 0, 'every template has an entry point');
    const rendered = renderPlan(plan);
    assert.match(rendered, new RegExp(`^${template} {2}--`));
    assert.match(rendered, /WILL NOT/);
  });

  test(`${template}: survives being RENAMED on copy`, async (t) => {
    // The rename is why the id rewrite exists. `loadAutomation` refuses a module
    // whose declared id disagrees with its filename, so a copy saved under a new
    // name is refused unless the `const ID` line moved with it.
    const dataRoot = tempRoot(t);
    const renamed = `my-${template}`;
    createAutomation({ dataRoot, codeRoot: CODE_ROOT, template, name: renamed });

    const { definition } = await loadAutomation({
      dataRoot,
      codeRoot: CODE_ROOT,
      nodeEnv: NODE_ENV,
      name: renamed,
      makeCaps: () => planningCapabilities({ account: ACCOUNT }),
    });
    assert.equal(definition.id, renamed);
  });
}

test('every declared action is one the host can enforce', async (t) => {
  // `defineAutomation` already refuses a malformed entry, so this asks the
  // narrower question a plan reader cares about: is each entry a capability that
  // EXISTS? A template declaring `google:send-telepathy` would define fine, plan
  // fine, and fail only when somebody armed it.
  const dataRoot = tempRoot(t);
  for (const template of TEMPLATES) {
    createAutomation({ dataRoot, codeRoot: CODE_ROOT, template });
    const { definition } = await loadAutomation({
      dataRoot, codeRoot: CODE_ROOT, nodeEnv: NODE_ENV, name: template,
      makeCaps: () => planningCapabilities({ account: ACCOUNT }),
    });
    for (const action of declaredActions(definition)) {
      // DERIVED FROM THE ENGINE'S OWN VOCABULARY, not from a literal list here.
      // This assertion used to carry `/^(notify|state|google:...)$/`, which is a
      // fourth copy of a rule that already lives in `define.ts` -- so adding a
      // capability turned it red for the wrong reason and the fix was to paste
      // the new name in, which is how a drift guard stops guarding.
      if (BARE_CAPABILITIES.includes(action)) continue;
      const colon = action.indexOf(':');
      const capability = colon < 0 ? action : action.slice(0, colon);
      const rest = colon < 0 ? '' : action.slice(colon + 1);
      assert.ok(NAMESPACED_CAPABILITIES.includes(capability), `${template} declares "${action}"`);
      const closed = CLOSED_ACTIONS[capability];
      if (closed) {
        assert.ok(closed.includes(rest), `${template} declares "${action}", which ${capability} does not offer`);
      } else {
        assert.match(rest, /^[a-z][a-z0-9-]*$/, `${template} declares "${action}"`);
      }
    }
  }
});

test('a copy REFUSES to overwrite an existing automation unless forced', (t) => {
  const dataRoot = tempRoot(t);
  createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'daily-brief' });
  assert.throws(
    () => createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'roster-gap-check', name: 'daily-brief' }),
    /already exists/,
  );
  // Forced, it lands -- and it is the OTHER template, renamed.
  createAutomation({
    dataRoot, codeRoot: CODE_ROOT, template: 'roster-gap-check', name: 'daily-brief', force: true,
  });
  assert.match(fs.readFileSync(resolveAutomationModule(dataRoot, 'daily-brief'), 'utf8'), /Roster gap/i);
});

test('a name held by one form is not free for the OTHER form', (t) => {
  // THE CASE A CROSS-FORM CHECK EXISTS FOR. `credential-canary` is a split
  // template and `daily-brief` a module one; copying the first over the second's
  // name used to write AUTOMATIONS/daily-brief/graph.json beside the existing
  // daily-brief.ts. The copy reported success and the loader then refused the
  // name outright, so the automation was unrunnable until someone worked out
  // which of two files to delete.
  const dataRoot = tempRoot(t);
  createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'daily-brief' });
  assert.throws(
    () => createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'credential-canary', name: 'daily-brief' }),
    /already exists/,
  );

  // And --force leaves exactly ONE form behind, not both.
  createAutomation({
    dataRoot, codeRoot: CODE_ROOT, template: 'credential-canary', name: 'daily-brief', force: true,
  });
  assert.equal(fs.existsSync(resolveAutomationModule(dataRoot, 'daily-brief')), false);
  assert.equal(
    fs.existsSync(path.join(resolveAutomationsDir(dataRoot), 'daily-brief', 'graph.json')), true,
  );
});

test('a name that could leave the data root is refused before anything is written', (t) => {
  const dataRoot = tempRoot(t);
  assert.throws(
    () => createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'daily-brief', name: '../escape' }),
    /not a usable automation name/,
  );
  assert.equal(fs.existsSync(path.join(dataRoot, 'AUTOMATIONS')), false, 'and it created no directory');
});

test('an unknown template names the ones that exist', (t) => {
  const dataRoot = tempRoot(t);
  assert.throws(
    () => createAutomation({ dataRoot, codeRoot: CODE_ROOT, template: 'no-such-thing' }),
    /no template named "no-such-thing"[\s\S]*daily-brief/,
  );
});

test('the rewrite FAILS LOUDLY when a template stops matching', () => {
  // `String.replace` is silent on no match. Without these two checks a template
  // that lost its `const ID` line would be copied unchanged and rejected later by
  // the loader, with an error naming the id rather than the copy that made it.
  assert.throws(
    () => renderTemplate("const ID = 'x';\n", 'x', 'y'),
    /imports nothing from \.\.\/graph\//,
  );
  assert.throws(
    () => renderTemplate("import { step } from '../graph/authoring.ts';\n", 'x', 'y'),
    /has no `const ID = 'x';` line/,
  );
});
