/**
 * LIVE: the `llm` capability, through the real supervisor spawn path.
 *
 *   node --import tsx/esm test/manual/live-automation-llm.mjs [--real]
 *
 * MANUAL, never in `npm test`. A THROWAWAY DATA ROOT, ALWAYS -- never
 * `D:\ExSecAI-Data`.
 *
 * WHAT THIS PROVES THAT NO UNIT TEST CAN. The unit tests call the capability
 * in-process with an injected backend. This goes through the door the scheduler
 * actually uses -- `spawn('node', supervisorArgv(['--task=...']))` with
 * `EXSECAI_DATA_DIR` set -- so it proves the things only a real child can break:
 * the tsx loader reaching a `.ts` body that calls `caps.llm`, the generated
 * `AUTOMATIONS/engine.ts` shim resolving the new capability's types from a data
 * root with no node_modules, and the declaration being enforced on the real fire
 * path rather than in a harness.
 *
 * WITHOUT `--real` IT MAKES NO MODEL CALL, and that is deliberate rather than a
 * limitation of convenience. A model call is outward-facing: it ships whatever
 * the prompt contains to a provider, on the owner's key and at the owner's
 * expense. Everything that does not require one is proved unconditionally:
 *
 *   1  REFUSED        an automation that calls `llm` WITHOUT declaring it is
 *                     refused fail-closed, by the real host, naming what to add.
 *                     No model is contacted, because the refusal happens first.
 *   2  PLAN           `plan-automation.js` prints the llm action AND withdraws
 *                     the "cannot reach the network" guarantee. This is the one
 *                     the owner approves on, so it is checked as text.
 *   3  PREVIEW        `preview-automation.js` captures the call, spends nothing,
 *                     and says which mode it ran in.
 *
 * `--real` adds run 4: one genuine model call on the configured default model,
 * asserting the answer comes back and the spend lands in the THROWAWAY root's
 * own `MEMORY/daily_cost.json`. Ask the owner before using it.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REAL = process.argv.includes('--real');

let failures = 0;
function check(cond, msg) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures += 1;
}

const BODIES = `import type { AutomationCapabilities } from '../engine.ts';

export default (caps: AutomationCapabilities) => ({
  think: async () => ({ said: await caps.llm.ask('Reply with the single word OK.') }),
});
`;

function graphJson(id, uses) {
  return JSON.stringify({
    $schema: '../automation-graph.schema.json',
    id,
    label: id,
    uses,
    nodes: [{ id: 'wake', kind: 'trigger' }, { id: 'think', kind: 'step' }],
    edges: [{ from: 'wake', to: 'think' }],
  }, null, 2) + '\n';
}

function seedRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exsecai-llm-'));
  for (const [name, uses] of [['llm-declared', ['llm:pi']], ['llm-undeclared', []]]) {
    const dir = path.join(root, 'AUTOMATIONS', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'graph.json'), graphJson(name, uses));
    fs.writeFileSync(path.join(dir, 'bodies.ts'), BODIES);
  }
  return root;
}

/** Run one of the repo's own CLIs against the throwaway root. */
function cli(script, args, dataRoot) {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx/esm', path.join(CODE_ROOT, 'scripts', script), ...args, `--data-root=${dataRoot}`],
    { cwd: CODE_ROOT, env: { ...process.env, EXSECAI_DATA_DIR: dataRoot }, encoding: 'utf8' },
  );
}

function main() {
  const dataRoot = seedRoot();
  try {
    console.log('2  the PLAN names the action and withdraws the network guarantee:');
    const plan = cli('plan-automation.js', ['llm-declared'], dataRoot);
    const planText = `${plan.stdout}${plan.stderr}`;
    check(plan.status === 0, `plan-automation exits 0 (got ${plan.status})`);
    check(/llm/i.test(planText), 'the plan names the llm action');
    check(!/nothing -- it declares no outward action at all/.test(planText),
      'it does NOT claim the automation performs no outward action');
    // THE LOAD-BEARING ASSERTION. An llm call reaches the network, so a plan that
    // still promises otherwise is a control that exists and is wrong -- and the
    // owner approves on exactly this text.
    const promisesNoNetwork = /cannot[\s\S]{0,80}reach the network/i.test(planText);
    check(!promisesNoNetwork,
      'it does NOT still promise it cannot reach the network');
    if (promisesNoNetwork) console.log('--- plan ---\n' + planText);

    console.log('\n3  PREVIEW captures the call and spends nothing:');
    const prev = cli('preview-automation.js', ['llm-declared'], dataRoot);
    const prevText = `${prev.stdout}${prev.stderr}`;
    check(prev.status === 0, `preview-automation exits 0 (got ${prev.status})`);
    check(/captur/i.test(prevText), 'the preview reports the call as captured');
    // `daily_cost.json` is `{date, total_usd, session_count}` -- `cost-tracking.js`
    // owns that shape. Read BOTH: `session_count` says whether the banking path
    // RAN, `total_usd` says what the provider reported. They answer different
    // questions and conflating them is how a zero reads as a wiring failure.
    const ledger = path.join(dataRoot, 'MEMORY', 'daily_cost.json');
    const readLedger = () => (fs.existsSync(ledger)
      ? JSON.parse(fs.readFileSync(ledger, 'utf8'))
      : { total_usd: 0, session_count: 0 });
    const before = readLedger();
    check(before.session_count === 0 && before.total_usd === 0,
      `a captured preview banks nothing at all (${before.session_count} calls, $${before.total_usd})`);

    console.log('\n1  an UNDECLARED call is refused by the real host:');
    const undeclared = cli('preview-automation.js', ['llm-undeclared'], dataRoot);
    const undText = `${undeclared.stdout}${undeclared.stderr}`;
    check(/does not declare/i.test(undText), 'the refusal says the action is not declared');
    check(/uses/i.test(undText), 'it names `uses` so the author knows what to add');
    if (!/does not declare/i.test(undText)) console.log('--- undeclared run ---\n' + undText);

    if (!REAL) {
      console.log('\n4  REAL model call: SKIPPED (pass --real to run it).');
    } else {
      console.log('\n4  one REAL model call, on the throwaway root:');
      const real = cli('preview-automation.js', ['llm-declared', '--llm'], dataRoot);
      const realText = `${real.stdout}${real.stderr}`;
      check(real.status === 0, `the real preview exits 0 (got ${real.status})`);
      check(/OK/i.test(realText), 'the model answered');
      const after = readLedger();
      // THE BANKING PATH RUNNING IS THE CAPABILITY'S JOB. What the number is, is
      // the provider's: `automation-llm.js` reads `getSessionStats().cost` and
      // does not estimate from tokens, so a provider whose adapter reports
      // nothing -- and a local model, legitimately -- both bank zero. Asserting
      // a non-zero total here would make this smoke fail on a free local model,
      // which is a configuration this design explicitly supports. So the hard
      // assertion is on `session_count`, and the amount is REPORTED.
      check(after.session_count > 0,
        `the spend was banked to the THROWAWAY root's ledger (${after.session_count} call(s))`);
      console.log(`       reported cost: $${after.total_usd}` +
        (after.total_usd === 0
          ? '  -- zero. Either the provider reported none or the model is free;'
            + ' the ledger alone cannot tell those apart (known limit).'
          : ''));
    }
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }

  console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures})`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
