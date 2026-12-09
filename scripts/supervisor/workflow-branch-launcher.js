/**
 * Turning a branch in `workflow.json` into a running Ralph loop.
 *
 * WHY THIS IS ITS OWN MODULE. It used to live inside `workflow-orchestrator.js`,
 * which `AUTOMATION/INTEGRATION-PLAN.md` stage 6 deletes. But launching a branch
 * is not legacy SCHEDULING -- it is the mapping from a branch definition onto a
 * loop, and three callers outside that engine already depend on it:
 * `workflow-service.js` (restart a branch), `workflow-branch-control.js` (the
 * control plane), and the legacy orchestrator itself. Deleting the old engine
 * would have taken all three with it. Moved out 2026-09-09.
 *
 * NOT MOVED, and the distinction is the whole point: `startPendingBranches`
 * stays in the orchestrator. It is the CONCURRENCY POLICY -- how many branches
 * of a phase may run at once, and which are eligible -- which the graph engine
 * replaces with its own scope-level cap. That one dies with the old engine; this
 * one outlives it.
 *
 * The graph engine reaches the same code by a different door: `ralph-body.ts`
 * re-derives identity itself rather than importing this, because
 * `scripts/automation/` may not import from `scripts/` until the equivalence
 * gate passes (`scripts/automation/AGENTS.md`). That copy is guarded by
 * `test/automation-equivalence.test.js`, not by a shared import.
 */

import fs from 'fs';
import path from 'path';
import {
  appendLog, resolveBranchMode, branchSpecFileName, BRANCH_MODE_CONTENT_FIELD,
} from './workflow-utils.js';

/**
 * Load-bearing instructions a per-branch prompt template MUST carry before it is
 * allowed to drive a loop.
 *
 * Without the tick instruction a branch re-runs finished work forever (RULE
 * ZERO); without the completion signal it can never report done; without
 * {{PRD}} it cannot see its own stories.
 */
const REQUIRED_BRANCH_PROMPT_TOKENS = ['{{PRD_FILENAME}}', '{{PRD}}', '<promise>COMPLETE</promise>'];

/**
 * Adopt a branch's own PROMPT.md only if it is safe to run.
 *
 * The generator wrote a per-branch template for its whole lifetime and nothing
 * ever read it, so nobody noticed it omitted the tick-the-checkboxes rule. Every
 * workflow folder created before 2026-08-06 still holds that unsafe version --
 * the generator only overwrites it under `--force` -- so adopting whatever file
 * happens to exist would regress exactly the loops this change is meant to help.
 * Fail SAFE: an unsafe template is ignored (ralph falls back to its canonical
 * prompt, which is the pre-change behaviour) and the reason is logged.
 *
 * @returns {string|undefined} absolute path, or undefined to use ralph's default
 */
export function resolveBranchPrompt(branchDir, logPath) {
  const promptPath = path.join(branchDir, 'PROMPT.md');
  if (!fs.existsSync(promptPath)) return undefined;

  const content = fs.readFileSync(promptPath, 'utf8');
  const missing = REQUIRED_BRANCH_PROMPT_TOKENS.filter(t => !content.includes(t));
  if (missing.length > 0) {
    appendLog(logPath, `[WARN] Ignoring ${promptPath}: missing ${missing.join(', ')}. ` +
      'Using ralph\'s canonical prompt instead. Regenerate the workflow to fix it.');
    return undefined;
  }
  return promptPath;
}

/**
 * Everything workflow.json says about HOW a branch runs, resolved once.
 *
 * ONE copy, because there are two callers that must not drift: the create path
 * and the restart path. They drifted for the whole life of the feature -- only
 * create resolved any of this -- and the symptom was a branch running with a
 * model, persona and context dir that no file on disk still named.
 *
 * Paths resolve against the WORKFLOW dir, because that is what workflow.json
 * stores them relative to: the persona lives at <workflow>/agents/<name>.md,
 * outside the branch dir.
 *
 * `null` rather than `undefined` for the three path fields and the model:
 * `updateLoop` assigns only what is `!== undefined`, so undefined would leave a
 * REMOVED persona in place, which is the same defect wearing different clothes.
 * `timeout`/`delay` stay undefined-when-absent so the loop's own defaults apply.
 *
 * @returns {{agent: string, model: string|null, maxIterations: number,
 *            timeout: number|undefined, delay: number|undefined,
 *            personaPath: string|null, contextDir: string|null,
 *            promptPath: string|null}}
 */
export function resolveBranchIdentity(dir, branch, branchDir, mode, opts = {}) {
  const personaPath = branch.agentPersona
    ? path.resolve(dir, branch.agentPersona)
    : null;
  const contextDir = branch.contextDir
    ? path.resolve(dir, branch.contextDir)
    : null;

  // A branch PROMPT.md is a PRD-mode template by construction -- it must carry
  // {{PRD}} and {{PRD_FILENAME}} to be adopted at all. goal-loop.ts and
  // evolve-loop.ts substitute a completely different placeholder set ({{GOAL}},
  // {{SUCCESS_CRITERIA}} / {{VERIFY_COMMAND}}) and never touch those two, so
  // handing one to them would run the loop on a prompt with no goal in it. Their
  // canonical GOAL-PROMPT.md / EVOLVE-PROMPT.md is the right template.
  const promptPath = (mode === 'prd' || mode === 'gan')
    ? resolveBranchPrompt(branchDir, path.join(dir, 'workflow.log'))
    : undefined;

  return {
    agent: branch.agent || 'pi',
    model: opts.model || branch.model || null,
    maxIterations: branch.maxIterations || 10,
    timeout: branch.timeout || undefined,
    delay: branch.delay,
    // The generator defaults agentPersona to `agents/<slug>.md` whether or not
    // it wrote one, so a dangling path is the common case, not an exotic one.
    personaPath: personaPath && fs.existsSync(personaPath) ? personaPath : null,
    contextDir: contextDir && fs.existsSync(contextDir) ? contextDir : null,
    promptPath: promptPath ?? null,
  };
}

/**
 * Start a Ralph loop for a single branch.
 * @param {string} dir - workflow directory
 * @param {object} branch - branch definition from workflow.json
 * @param {object} loopService - RalphLoopService instance
 * @returns {object} { loopId }
 */
export function startBranch(dir, branch, loopService, opts = {}) {
  const branchDir = path.resolve(dir, 'branches', branch.id);
  // Mode resolution FIRST: an unknown mode must be reported before anything is
  // created on disk. Absent means 'prd', so every pre-existing workflow.json
  // takes exactly the path it always did.
  const mode = resolveBranchMode(branch);
  const specFile = branchSpecFileName(branch);
  const specPath = path.join(branchDir, specFile);

  if (!fs.existsSync(branchDir)) {
    fs.mkdirSync(branchDir, { recursive: true });
  }

  // Check if a Ralph loop already exists for this branch
  const existingLoops = loopService.listLoops();
  const existing = existingLoops.find(l => l.directory === branchDir);
  if (existing) {
    // Restart existing loop, REAPPLYING identity first. workflow.json is the
    // source of truth; until 2026-08-06 this path restarted the loop exactly as
    // it was first created, so every later edit -- model, persona, context dir,
    // timeout, iterations -- was discarded for any branch that had run once.
    // That is worse than unreachable config: every file on disk reads as
    // applied. Observed live, a branch repointed at a working provider came
    // back up on the dead one.
    //
    // Only when it is NOT running: updateLoop throws 409 mid-run, and killing a
    // working iteration to change a model is worse than letting it finish. A
    // running branch therefore keeps its old config until it stops.
    if (existing.status !== 'running') {
      loopService.updateLoop(existing.id, resolveBranchIdentity(dir, branch, branchDir, mode, opts));
      loopService.startLoop(existing.id);
    }
    return { loopId: existing.id };
  }

  // Create new Ralph loop.
  //
  // A goal/evolve spec is NOT invented when missing. createLoop validates it
  // (goal needs '## Goal' AND '## Success Criteria', evolve needs '## Goal'), and
  // a stub that satisfied the validator would send an agent off after a goal
  // nobody wrote. Throwing here fails THIS BRANCH -- startPendingBranches catches
  // it, transitions the branch to `failed` and logs the reason -- rather than
  // crashing the phase. The PRD stub stays for prd/gan: pre-existing behaviour.
  let specContent;
  if (mode === 'goal' || mode === 'evolve') {
    if (!fs.existsSync(specPath)) {
      throw new Error(
        `Branch ${branch.id} runs in ${mode} mode but ${specFile} is missing ` +
        `(expected at ${specPath}). Create it, or set the branch mode to prd.`,
      );
    }
    specContent = fs.readFileSync(specPath, 'utf8');
  } else {
    specContent = fs.existsSync(specPath)
      ? fs.readFileSync(specPath, 'utf8')
      : `# PRD: ${branch.name}\n\n## Overview\nAuto-generated branch PRD.\n`;
  }

  const identity = resolveBranchIdentity(dir, branch, branchDir, mode, opts);

  const config = loopService.createLoop({
    name: `[WF] ${branch.name}`,
    directory: branchDir,
    mode,
    [BRANCH_MODE_CONTENT_FIELD[mode]]: specContent,
    ...identity,
    // createLoop reads an absent field as "use the default"; the update path
    // needs `null` to CLEAR one, so the nulls are normalised away here.
    model: identity.model ?? undefined,
    personaPath: identity.personaPath ?? undefined,
    contextDir: identity.contextDir ?? undefined,
    promptPath: identity.promptPath ?? undefined,
  });

  loopService.startLoop(config.id);
  return { loopId: config.id };
}
