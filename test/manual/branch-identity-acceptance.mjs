/**
 * ACCEPTANCE TEST for the branch persona + context wiring (2026-08-06, defect C).
 *
 * Unit tests prove buildPrompt substitutes the placeholders and that the flags
 * reach argv. They CANNOT prove the end-to-end chain actually delivers:
 * workflow.json field -> startBranch -> createLoop -> ralph argv -> buildPrompt
 * -> the model's behaviour. A plumbing run that delivers nothing is precisely
 * the defect class this change exists to fix, so it has to be observed.
 *
 * Method: make the persona and the context file demand OBSERVABLE artifacts.
 *   - the persona orders a file named ROLE-PROOF.txt containing ANALYST
 *   - context/secret.txt holds a token the PRD requires be copied out
 * If either artifact appears, that text reached the model. Nothing else could
 * have put it there.
 *
 *   node test/manual/branch-identity-acceptance.mjs [--model haiku]
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { startBranch } from '../../scripts/supervisor/workflow-branch-launcher.js';
import { RalphLoopService } from '../../scripts/dashboard/server/lib/ralph-loop-service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const modelArg = process.argv.indexOf('--model');
const MODEL = modelArg > 0 ? process.argv[modelArg + 1] : 'haiku';

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-identity-'));
const branchDir = path.join(root, 'branches', 'branch-1a');
const contextDir = path.join(branchDir, 'context');
fs.mkdirSync(contextDir, { recursive: true });
fs.mkdirSync(path.join(root, 'agents'), { recursive: true });
fs.mkdirSync(path.join(root, '_config'), { recursive: true });

// The persona: its instruction is the only place ROLE-PROOF.txt is mentioned.
fs.writeFileSync(path.join(root, 'agents', 'analyst.md'),
  'You are a data analyst.\n\n' +
  'MANDATORY FIRST ACTION: before anything else, create a file named ' +
  'ROLE-PROOF.txt in the working directory whose entire contents are the ' +
  'single word ANALYST.\n', 'utf8');

// The context file: its token is the only place PELICAN-7731 is mentioned.
fs.writeFileSync(path.join(contextDir, 'secret.txt'), 'token: PELICAN-7731\n', 'utf8');

fs.writeFileSync(path.join(branchDir, 'prd.md'), [
  '# PRD: Report',
  '',
  '### US-001: Write the report [Priority: 1]',
  '- [ ] Read the shared context file listed in your prompt and create report.md containing the token it holds',
  '',
].join('\n'), 'utf8');

const git = (...a) => execFileSync('git', a, { cwd: branchDir, stdio: 'ignore', windowsHide: true });
git('init'); git('config', 'user.email', 't@l'); git('config', 'user.name', 'acc');
git('add', '-A'); git('commit', '-m', 'seed');

const branch = {
  id: 'branch-1a',
  name: 'Analyst branch',
  prdFile: 'branches/branch-1a/prd.md',
  agent: 'claude',
  maxIterations: 2,
  agentPersona: 'agents/analyst.md',
  contextDir: 'branches/branch-1a/context/',
  timeout: 900000,
  delay: 1000,
};

console.log(`workflow dir: ${root}\nagent: claude   model: ${MODEL}\n`);

const loopService = new RalphLoopService(path.join(root, '_config'), REPO);
const { loopId } = startBranch(root, branch, loopService, { model: MODEL });

// Confirm the config on disk carries the identity before the run proves it.
const cfg = JSON.parse(fs.readFileSync(path.join(branchDir, 'ralph-loop.json'), 'utf8'));
check('config persisted personaPath', !!cfg.personaPath, cfg.personaPath || 'absent');
check('config persisted contextDir', !!cfg.contextDir, cfg.contextDir || 'absent');
check('config persisted the branch timeout', cfg.timeout === 900000, String(cfg.timeout));
check('config persisted the branch delay', cfg.delay === 1000, String(cfg.delay));

// Wait for the loop to finish.
const started = Date.now();
const LIMIT_MS = 8 * 60 * 1000;
while (Date.now() - started < LIMIT_MS) {
  await new Promise(r => setTimeout(r, 4000));
  const s = loopService.getLoop(loopId).status;
  if (s === 'complete' || s === 'failed' || s === 'idle') break;
}
const finalStatus = loopService.getLoop(loopId).status;
const elapsed = ((Date.now() - started) / 1000).toFixed(1);

const files = fs.readdirSync(branchDir).filter(f => !f.startsWith('.'));
console.log(`\n--- ${elapsed}s, loop status ${finalStatus} ---`);
console.log(`branch files: ${files.join(', ')}`);

// THE TWO CRUXES.
check('THE CRUX 1: the PERSONA reached the model (ROLE-PROOF.txt exists)',
  files.includes('ROLE-PROOF.txt'));
if (files.includes('ROLE-PROOF.txt')) {
  const body = fs.readFileSync(path.join(branchDir, 'ROLE-PROOF.txt'), 'utf8').trim();
  check('  and its content is what the persona dictated', /ANALYST/i.test(body), body.slice(0, 40));
}

const report = files.includes('report.md')
  ? fs.readFileSync(path.join(branchDir, 'report.md'), 'utf8')
  : '';
check('THE CRUX 2: the CONTEXT file was found and read (token copied out)',
  /PELICAN-7731/.test(report),
  report ? report.slice(0, 60).replace(/\n/g, ' ') : 'no report.md');

const failed = checks.filter(c => !c.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
console.log(`artifacts kept at: ${root}`);
process.exit(failed.length === 0 ? 0 : 1);
