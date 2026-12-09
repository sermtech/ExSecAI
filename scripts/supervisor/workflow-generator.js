import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ensureDir } from '../core/file-ops.js';
import { generateId as _generateId } from '../core/utils.js';
import { BRANCH_MODES, appendLog } from './workflow-utils.js';

const _here = path.dirname(fileURLToPath(import.meta.url));
// The mechanical gate verifier (gate layer (a)) copied into every workflow. It
// lives beside the workflow so `gate.verify.cmd` can call it with a relative
// path (the command runs with cwd = the workflow dir), and so a workflow folder
// stays self-contained if moved.
const VERIFY_SCRIPT_NAME = 'check-branch-output.js';
const VERIFY_SCRIPT_SRC = path.join(_here, 'templates', VERIFY_SCRIPT_NAME);
// Conservative floor: high enough to catch a branch that produced nothing,
// low enough never to fail a branch that did real work (a single source file).
const VERIFY_MIN_BYTES = 500;

/**
 * Workflow Generator -- turns a project-brief.md into an executable workflow folder.
 *
 * Parses the brief's structured markdown, generates workflow.json, branch PRDs,
 * agent personas, and gate evaluator personas.
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function generateId() {
  return _generateId('wf_');
}

function slugify(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

/**
 * Normalise an optional `Mode:` value from a branch line.
 *
 * Absent means 'prd', which is what every brief written before this existed
 * means. An unrecognised value throws at PARSE time: the alternative is emitting
 * a workflow.json whose branch fails at start with a less obvious message.
 */
function parseBranchMode(raw, branchName) {
  if (!raw) return 'prd';
  const mode = raw.trim().toLowerCase();
  if (!BRANCH_MODES.includes(mode)) {
    throw new Error(
      `Branch "${branchName}" declares Mode: ${raw.trim()}, which is not a supported ` +
      `ralph mode (expected one of: ${BRANCH_MODES.join(', ')})`,
    );
  }
  return mode;
}

// ---------------------------------------------------------------------------
// Brief parser
// ---------------------------------------------------------------------------

/**
 * Parse a project-brief.md into a structured object.
 *
 * Expected format:
 *   # Project: <name>
 *   ## Overview
 *   ## Objectives
 *   ## Constraints
 *   ## Agents
 *   ### <agent-name>
 *   Role: ...
 *   ## Skills
 *   ## Phases
 *   ### Phase N: <name>
 *   #### Branches
 *   - **<branch-name>**: <description> (Agent: <agent-name>, Skills: ...)
 *       optional, same parenthesised convention:
 *         Mode: prd | goal | evolve | gan   (default prd)
 *         Verify: <command>                 (required when Mode: evolve)
 *   #### Gate: <gate-name>
 *   - Criteria: <criterion>
 *   - Evaluator: <persona-name>
 *   - On Fail: retry_branch | halt
 *   - Max Retries: N
 *   ## Context Documents
 */
export function parseProjectBrief(mdPath) {
  const content = fs.readFileSync(mdPath, 'utf8');
  const lines = content.split('\n');

  const brief = {
    name: '',
    overview: '',
    objectives: [],
    constraints: [],
    agents: [],
    skills: [],
    phases: [],
    contextDocuments: [],
    budget: null,
    budgetAction: 'halt',
    // null = the brief said nothing; generateWorkflow then applies the serial
    // defaults. Kept distinct from an explicit `false` so "unset" and "the author
    // chose serial" are not the same state.
    maxParallelBranches: null,
    parallelPhases: null,
  };

  let currentSection = null;
  let currentPhase = null;
  let currentSubSection = null;
  let currentAgent = null;
  let textBuffer = [];

  function flushTextBuffer() {
    const text = textBuffer.join('\n').trim();
    textBuffer = [];
    return text;
  }

  for (const line of lines) {
    // H1: Project name
    const h1 = line.match(/^#\s+(?:Project:\s*)?(.+)/);
    if (h1 && !brief.name) {
      brief.name = h1[1].trim();
      continue;
    }

    // H2: Top-level section
    const h2 = line.match(/^##\s+(.+)/);
    if (h2) {
      // Flush previous section
      if (currentSection === 'overview') brief.overview = flushTextBuffer();
      if (currentAgent) {
        currentAgent.description = flushTextBuffer();
        brief.agents.push(currentAgent);
        currentAgent = null;
      }

      currentSection = slugify(h2[1]);
      currentSubSection = null;
      currentPhase = null;
      textBuffer = [];
      continue;
    }

    // H3: Sub-section
    const h3 = line.match(/^###\s+(.+)/);
    if (h3) {
      // Flush agent
      if (currentAgent) {
        currentAgent.description = flushTextBuffer();
        brief.agents.push(currentAgent);
        currentAgent = null;
      }

      if (currentSection === 'agents') {
        currentAgent = { name: h3[1].trim(), role: '', description: '' };
        textBuffer = [];
      } else if (currentSection === 'phases') {
        // Extract optional (after: N, M) dependency clause
        const afterMatch = h3[1].match(/\(after:\s*([\d,\s]+)\)\s*$/);
        const cleanH3 = afterMatch ? h3[1].slice(0, h3[1].indexOf('(after:')).trim() : h3[1].trim();
        // Phase header: "Phase N: Name" or just "Name"
        const phaseMatch = cleanH3.match(/(?:Phase\s+\d+:\s*)?(.+)/);
        currentPhase = {
          name: phaseMatch ? phaseMatch[1].trim() : cleanH3,
          branches: [],
          gate: null,
          afterPhaseNums: afterMatch
            ? afterMatch[1].split(',').map(n => parseInt(n.trim(), 10)).filter(Boolean)
            : null,
        };
        brief.phases.push(currentPhase);
        currentSubSection = null;
      }
      continue;
    }

    // H4: Sub-sub-section within a phase
    const h4 = line.match(/^####\s+(.+)/);
    if (h4 && currentPhase) {
      const label = h4[1].trim().toLowerCase();
      if (label.startsWith('branch')) currentSubSection = 'branches';
      else if (label.startsWith('gate')) {
        currentSubSection = 'gate';
        const gateName = h4[1].replace(/^Gate:\s*/i, '').trim();
        currentPhase.gate = {
          name: gateName,
          criteria: [],
          evaluator: null,
          actionOnFail: 'retry_branch',
          maxRetries: 2,
          synthesis: null,
        };
      }
      continue;
    }

    // List items
    const listItem = line.match(/^[-*]\s+(.+)/);
    if (listItem) {
      const text = listItem[1].trim();

      if (currentSection === 'objectives') {
        brief.objectives.push(text);
      } else if (currentSection === 'constraints') {
        brief.constraints.push(text);
      } else if (currentSection === 'skills') {
        brief.skills.push(text);
      } else if (currentSection === 'context-documents') {
        brief.contextDocuments.push(text);
      } else if (currentPhase && currentSubSection === 'branches') {
        // Parse branch lines. Two supported formats:
        //   Format A (canonical): **Name**: description text (Agent: X, Iterations: N)
        //   Format B (alternate): **Name** (Agent: X, Iterations: N): description text
        const nameMatch = text.match(/^\*\*(.+?)\*\*/);
        if (nameMatch) {
          const branchName = nameMatch[1].trim();
          const rest = text.slice(nameMatch[0].length); // everything after **Name**

          // Description is everything after the first colon
          const colonIdx = rest.indexOf(':');
          const description = colonIdx >= 0 ? rest.slice(colonIdx + 1).trim() : rest.trim();

          // Search for Agent:, Skills:, Iterations:, Mode:, Verify: anywhere in
          // rest (covers both formats). Mode/Verify are optional additions --
          // a brief written before them parses byte-identically, with mode 'prd'.
          const agentMatch = rest.match(/Agent:\s*([^,)]+)/i);
          const skillsMatch = rest.match(/Skills?:\s*([^)]+)/i);
          const itersMatch = rest.match(/Iterations?:\s*(\d+)/i);
          const modeMatch = rest.match(/Mode:\s*([A-Za-z]+)/i);
          const verifyMatch = rest.match(/Verify:\s*([^,)]+)/i);

          const branch = {
            name: branchName,
            description,
            agent: 'pi',
            agentPersona: agentMatch ? agentMatch[1].trim() : null,
            skills: skillsMatch ? skillsMatch[1].split(',').map(s => s.trim()) : [],
            maxIterations: itersMatch ? parseInt(itersMatch[1], 10) : 10,
            mode: parseBranchMode(modeMatch ? modeMatch[1] : null, branchName),
            verify: verifyMatch ? verifyMatch[1].trim() : null,
          };
          currentPhase.branches.push(branch);
        } else {
          // Simple branch name without bold markers
          currentPhase.branches.push({ name: text, description: '', agent: 'pi', agentPersona: null, skills: [], maxIterations: 10, mode: 'prd', verify: null });
        }
      } else if (currentPhase && currentSubSection === 'gate' && currentPhase.gate) {
        const gate = /** @type {any} */ (currentPhase.gate);
        if (text.toLowerCase().startsWith('criteria:')) {
          gate.criteria.push(text.replace(/^criteria:\s*/i, '').trim());
        } else if (text.toLowerCase().startsWith('evaluator:')) {
          gate.evaluator = text.replace(/^evaluator:\s*/i, '').trim();
        } else if (text.toLowerCase().startsWith('on fail:')) {
          gate.actionOnFail = text.replace(/^on fail:\s*/i, '').trim();
        } else if (text.toLowerCase().startsWith('max retries:')) {
          gate.maxRetries = parseInt(text.replace(/^max retries:\s*/i, ''), 10) || 2;
        } else {
          // Assume it's a criterion
          gate.criteria.push(text);
        }
      }
      continue;
    }

    // Role line in agent section
    if (currentAgent && line.match(/^Role:\s*/i)) {
      currentAgent.role = line.replace(/^Role:\s*/i, '').trim();
      continue;
    }

    // Budget line
    if (line.match(/^Budget:\s*/i)) {
      const budgetVal = line.replace(/^Budget:\s*/i, '').trim();
      brief.budget = parseFloat(budgetVal) || null;
      continue;
    }

    // Parallelism lines -- bare `Key: value`, same shape as Budget: above.
    // Both throw rather than coerce: a silently-corrected brake means something
    // the author never wrote, and this engine spawns real agents.
    if (line.match(/^Max Parallel Branches:\s*/i)) {
      const raw = line.replace(/^Max Parallel Branches:\s*/i, '').trim();
      if (!/^\d+$/.test(raw) || parseInt(raw, 10) < 1) {
        throw new Error(
          `Max Parallel Branches must be a whole number >= 1, got "${raw}". ` +
          'Omit the line entirely for the default of 1 (one branch at a time).',
        );
      }
      brief.maxParallelBranches = parseInt(raw, 10);
      continue;
    }

    if (line.match(/^Parallel Phases:\s*/i)) {
      const raw = line.replace(/^Parallel Phases:\s*/i, '').trim().toLowerCase();
      if (raw !== 'true' && raw !== 'false') {
        throw new Error(
          `Parallel Phases must be true or false, got "${raw}". ` +
          'Omit the line entirely for the default of false (phases run in dependency order, one at a time).',
        );
      }
      brief.parallelPhases = raw === 'true';
      continue;
    }

    // Accumulate text
    textBuffer.push(line);
  }

  // Flush trailing agent
  if (currentAgent) {
    currentAgent.description = flushTextBuffer();
    brief.agents.push(currentAgent);
  }
  if (currentSection === 'overview') brief.overview = flushTextBuffer();

  return brief;
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/**
 * Generate a branch PRD in Ralph format.
 */
function generateBranchPrd(branch, phaseName, criteria) {
  const stories = [];

  // Generate stories from the branch description
  if (branch.description) {
    stories.push({
      id: 'US-001',
      title: branch.name,
      priority: 1,
      description: branch.description,
    });
  }

  // Add criteria as stories
  if (criteria && criteria.length > 0) {
    criteria.forEach((criterion, idx) => {
      stories.push({
        id: `US-${String(idx + 2).padStart(3, '0')}`,
        title: `Meet criterion: ${criterion}`,
        priority: idx + 2,
        description: `Ensure the output satisfies: ${criterion}`,
      });
    });
  }

  let prd = `# PRD: ${branch.name}\n\n`;
  prd += `## Overview\nBranch of phase "${phaseName}". ${branch.description || ''}\n\n`;
  prd += `## User Stories\n\n`;

  for (const story of stories) {
    prd += `### ${story.id}: ${story.title}\n`;
    prd += `Priority: ${story.priority}\n`;
    prd += `${story.description}\n\n`;
    prd += `- [ ] Research and analyze\n`;
    prd += `- [ ] Produce output artifact\n`;
    prd += `- [ ] Self-review for completeness\n\n`;
  }

  return prd;
}

/**
 * Generate a branch goal.md for a goal-mode branch.
 *
 * `_createGoalLoop` rejects a spec missing either '## Goal' or
 * '## Success Criteria' with a 400, so a generator that emitted `mode: 'goal'`
 * without writing both sections would produce a workflow whose every goal branch
 * fails to start. The phase's gate criteria ARE the natural success criteria --
 * they are the same question asked of the same work -- so they are reused when
 * present.
 */
function generateBranchGoal(branch, phaseName, criteria) {
  const outcome = branch.description || branch.name;
  const successLines = (criteria && criteria.length > 0)
    ? criteria.map(c => `- ${String(c).replace(/\s+/g, ' ').trim()}`)
    : [`- ${String(outcome).replace(/\s+/g, ' ').trim()}`];

  return [
    `# Goal: ${branch.name}`,
    '',
    '## Goal',
    `${outcome}`,
    '',
    `(Branch of phase "${phaseName}".)`,
    '',
    '## Success Criteria',
    ...successLines,
    '',
    '## Constraints',
    '- Produce thorough, evidence-based work',
    '- Write output files in this directory',
    '',
  ].join('\n');
}

/**
 * Generate a branch evolve.md for an evolve-mode branch.
 *
 * `## Verification` must name a real scoring command: evolve-loop.ts calls
 * process.exit(1) without it, and treats a command whose output is not JSON with
 * a numeric `score` as score 0 -- which would ratchet nowhere, silently. The
 * caller supplies it via the brief's `Verify:` field and generateWorkflow refuses
 * an evolve branch without one.
 */
function generateBranchEvolve(branch, phaseName, verifyCommand) {
  return [
    `# Evolve: ${branch.name}`,
    '',
    '## Goal',
    `${branch.description || branch.name}`,
    '',
    `(Branch of phase "${phaseName}".)`,
    '',
    '## Verification',
    `${verifyCommand}`,
    '',
    '## Constraints',
    '- The verification command must print one JSON line: {"passed":bool,"score":number,"message":"..."}',
    '',
  ].join('\n');
}

/**
 * Generate an agent persona .md file.
 */
function generateAgentPersona(agent) {
  return `# Agent: ${agent.name}\n\n` +
    `## Role\n${agent.role || agent.description || 'General-purpose agent.'}\n\n` +
    `## Description\n${agent.description || ''}\n\n` +
    `## Constraints\n- Produce thorough, evidence-based work\n- Cite sources when applicable\n- Output files in the working directory\n`;
}

/**
 * Generate a gate evaluator persona .md file.
 */
function generateGateEvaluator(gate, phaseName) {
  return `# Agent: ${phaseName} Gate Evaluator\n\n` +
    `## Role\nYou evaluate whether the "${phaseName}" phase met its acceptance criteria.\n` +
    `You only pass when ALL criteria are demonstrably met with concrete evidence.\n\n` +
    `## Output Format\nOutput EXACTLY this JSON:\n` +
    `{\n  "verdict": "pass" | "fail",\n  "reasoning": "Brief explanation",\n` +
    `  "criteriaResults": [\n    { "criterion": "...", "met": true|false, "evidence": "..." }\n  ],\n` +
    `  "feedback": "Actionable feedback for failed criteria"\n}\n\n` +
    `## Constraints\n- Never pass out of optimism\n` +
    `- Base decisions only on artifacts that exist in branch output directories\n` +
    `- Evaluate each criterion independently\n`;
}

/**
 * Generate a branch PROMPT.md template.
 */
/**
 * Per-branch prompt template, used via ralph's `--prompt`.
 *
 * MUST stay safe to run. The original version omitted the tick-the-checkboxes
 * instruction, the completion signal and the story-selection context, so a
 * branch driven by it would have re-run finished work forever (RULE ZERO). It
 * was never caught because nothing read the file for the generator's whole
 * lifetime. `workflow-branch-prompt.test.js` is the drift guard -- it checks
 * these rules against `scripts/ralph/PROMPT.md` and against ralph.ts's actual
 * substitutions, so a placeholder ralph cannot fill can never ship here again.
 *
 * `{{GATE_FEEDBACK}}` was deliberately dropped rather than supported: gate
 * feedback now arrives as an unchecked `US-GATE-<n>` story inside the PRD
 * (appendGateStory), which this template already injects via `{{PRD}}`, so a
 * second channel would repeat the same text twice in one prompt.
 */
function generateBranchPrompt(branch, phaseName, workflowName) {
  return `# Workflow Branch: ${branch.name}
Phase: ${phaseName} | Workflow: ${workflowName}
Iteration {{ITERATION}} of {{MAX_ITERATIONS}}

You are working through this branch's PRD. Each iteration, you work on exactly
ONE user story. Do not skip ahead or work on multiple stories.

## Your Role

{{AGENT_PERSONA_CONTENT}}

## Shared Context Files

{{CONTEXT_FILE_LIST}}

Read any that are relevant before starting. Paths are relative to this directory.

## Instructions

1. Read the PRD below and identify the next incomplete story (unchecked checkboxes).
2. Read the Progress Log for context from previous iterations.
3. Implement the next incomplete story according to its acceptance criteria.
4. Run any verification commands specified in the PRD.
5. If verification passes, commit your changes with a descriptive message.
6. Mark the story's checkboxes as complete by changing \`- [ ]\` to \`- [x]\` in the PRD file (\`{{PRD_FILENAME}}\`). Do NOT rename, copy, or create a different PRD file -- edit ONLY \`{{PRD_FILENAME}}\`.
7. Append your progress to the progress file.
8. If this iteration taught you something a FUTURE iteration must not repeat, append one line to \`guardrails.md\` in this directory: \`- [what NOT to do] (iter {{ITERATION}})\`. It is injected into every future prompt, so it is the only place a lesson survives. Skip it if you learned nothing new.
9. If ALL stories are now complete, output exactly: \`<promise>COMPLETE</promise>\`

A story that is not ticked is not done, however much work you did on it: the next
iteration will pick it up again.

## Runtime Directives

{{STEERING}}

## Anti-Patterns

{{GUARDRAILS}}

{{VERIFY_EDITS}}

## Status

{{SUMMARY}}

Next story to implement: {{NEXT_STORY}}

## PRD

{{PRD}}

## Progress Log

{{PROGRESS}}
`;
}

// ---------------------------------------------------------------------------
// steering.md placeholder
// ---------------------------------------------------------------------------

/**
 * The starting steering.md for a generated workflow.
 *
 * It advertises ONLY what `checkSteering` (workflow-steering.js) actually
 * honours. The previous version also offered PAUSE, RESTART_BRANCH and
 * SWAP_PERSONA, which that parser reads solely to log
 * `[WARN] Steering directive "X" is not implemented` -- so a user read the file,
 * followed it, and got silence. `workflow-steering-file.test.js` derives the
 * honoured set from `checkSteering`'s own source, so this text cannot drift
 * away from the implementation again.
 *
 * BOTH ENGINES honour these, which is why the parser no longer lives in the
 * legacy orchestrator: `workflow-graph-runner.js#applySteering` reads the same
 * file through the same function.
 *
 * The two things worth saying INSTEAD, because they do work:
 *  - per-branch pause/play/stop/skip exist as queued dashboard commands
 *    (workflow-commands.js), not as directives in this file;
 *  - executePhase re-reads this file at every phase boundary (guarded by mtime),
 *    so editing it mid-run takes effect.
 *
 * ASCII only -- this file is read and written on a Windows console.
 */
export const STEERING_PLACEHOLDER = [
  '# Steering Directives',
  '',
  '# Add one directive per line. Only these are honoured',
  '# (checkSteering in scripts/supervisor/workflow-steering.js):',
  '#',
  '#   HALT                  - stop the whole workflow at the next phase boundary',
  '#   SKIP_PHASE phase-1    - skip that phase and treat it as complete',
  '#',
  '# This file is re-read at every phase boundary, so an edit made while the',
  '# workflow is running takes effect on the next boundary. Lines starting with',
  '# "#" or "//" are ignored.',
  '#',
  '# To pause, resume, stop or skip a SINGLE branch, use the workflow dashboard.',
  '# Those arrive as queued commands (scripts/supervisor/workflow-commands.js)',
  '# and are not directives in this file.',
  '',
].join('\n');

// ---------------------------------------------------------------------------
// Main generator
// ---------------------------------------------------------------------------

/**
 * Generate a complete workflow folder from a project brief.
 * @param {object} brief - parsed project brief (from parseProjectBrief)
 * @param {string} outputDir - absolute path to WORKFLOWS/{name}/
 * @param {object} opts - { projectRoot }
 * @returns {object} generated workflow.json content
 */
export function generateWorkflow(brief, outputDir, opts = {}) {
  ensureDir(outputDir);
  ensureDir(path.join(outputDir, 'agents'));
  ensureDir(path.join(outputDir, 'context'));
  ensureDir(path.join(outputDir, 'branches'));
  ensureDir(path.join(outputDir, 'output'));
  ensureDir(path.join(outputDir, 'synthesis'));

  const workflow = {
    id: generateId(),
    name: brief.name || 'Untitled Workflow',
    version: 1,
    createdAt: new Date().toISOString(),
    briefPath: 'project-brief.md',
    context: {
      sharedDir: 'context/',
      skills: brief.skills || [],
    },
    budget: brief.budget || null,
    budgetAction: brief.budgetAction || 'halt',
    // Serial by DEFAULT, declarable by the brief. Default 1/false is deliberate:
    // against a single-slot llama-swap backend, concurrent branches produce the
    // client-timeout and swap-thrash failures in
    // .references/workflows/10-local-model-constraint.md. Before this, both were
    // unreachable -- 1 was hardcoded and parallelPhases was never set at all, so
    // no brief could ever produce a workflow that used the engine's parallelism.
    maxParallelBranches: brief.maxParallelBranches ?? 1,
    parallelPhases: brief.parallelPhases ?? false,
    phases: [],
  };

  // Generate agent personas
  const agentFiles = {};
  for (const agent of (brief.agents || [])) {
    const filename = `${slugify(agent.name)}.md`;
    const filepath = path.join(outputDir, 'agents', filename);
    // Only write if not already manually edited (unless force)
    if (opts.force || !fs.existsSync(filepath)) {
      fs.writeFileSync(filepath, generateAgentPersona(agent), 'utf8');
    }
    agentFiles[agent.name] = `agents/${filename}`;
  }

  // Generate phases
  for (let i = 0; i < brief.phases.length; i++) {
    const bp = brief.phases[i];
    const phaseId = `phase-${i + 1}`;

    const phase = {
      id: phaseId,
      name: bp.name,
      dependsOn: [], // resolved after all phases are created
      branches: [],
      gate: null,
    };

    // Generate branches
    for (let j = 0; j < bp.branches.length; j++) {
      const bb = bp.branches[j];
      const branchId = `branch-${i + 1}${String.fromCharCode(97 + j)}`;
      const branchDir = path.join(outputDir, 'branches', branchId);
      ensureDir(branchDir);
      ensureDir(path.join(branchDir, 'context'));

      // Resolve agent persona
      let agentPersona = agentFiles[bb.agentPersona] || null;
      if (!agentPersona && bb.agentPersona) {
        // Check if it's a path
        if (bb.agentPersona.endsWith('.md')) {
          agentPersona = bb.agentPersona;
        } else {
          // Create a new persona
          const filename = `${slugify(bb.agentPersona)}.md`;
          const filepath = path.join(outputDir, 'agents', filename);
          if (opts.force || !fs.existsSync(filepath)) {
            fs.writeFileSync(filepath, generateAgentPersona({ name: bb.agentPersona, role: bb.description }), 'utf8');
          }
          agentPersona = `agents/${filename}`;
          agentFiles[bb.agentPersona] = agentPersona;
        }
      }

      // Absent mode means prd -- a brief written before Mode: existed produces a
      // byte-identical branch except for this explicit field.
      const mode = bb.mode || 'prd';
      if (mode === 'evolve' && !bb.verify) {
        throw new Error(
          `Branch "${bb.name}" declares Mode: evolve but no scoring command. ` +
          'Add "Verify: <command>" to the branch line -- an evolve loop exits ' +
          'immediately without a ## Verification section.',
        );
      }

      const branch = {
        id: branchId,
        name: bb.name,
        agent: bb.agent || 'pi',
        mode,
        agentPersona: agentPersona || `agents/${slugify(bb.name)}.md`,
        prdFile: `branches/${branchId}/prd.md`,
        contextDir: `branches/${branchId}/context/`,
        maxIterations: bb.maxIterations || 10,
        timeout: 1800000,
        delay: 2000,
      };

      // Generate the mode's spec file. Only ONE is written: a goal branch holding
      // a prd.md as well is a trap -- the agent has two candidate task files and
      // the wrong one is the one with checkboxes in it.
      const gateCriteria = bp.gate ? bp.gate.criteria : [];
      if (mode === 'goal') {
        const goalPath = path.join(branchDir, 'goal.md');
        if (opts.force || !fs.existsSync(goalPath)) {
          fs.writeFileSync(goalPath, generateBranchGoal(bb, bp.name, gateCriteria), 'utf8');
        }
      } else if (mode === 'evolve') {
        const evolvePath = path.join(branchDir, 'evolve.md');
        if (opts.force || !fs.existsSync(evolvePath)) {
          fs.writeFileSync(evolvePath, generateBranchEvolve(bb, bp.name, bb.verify), 'utf8');
        }
      } else {
        const prdPath = path.join(branchDir, 'prd.md');
        if (opts.force || !fs.existsSync(prdPath)) {
          fs.writeFileSync(prdPath, generateBranchPrd(bb, bp.name, gateCriteria), 'utf8');
        }

        // PROMPT.md is a PRD-mode template: it carries {{PRD}} / {{PRD_FILENAME}},
        // which goal-loop.ts and evolve-loop.ts never substitute. Writing one into
        // a goal/evolve branch dir would leave a file that looks adoptable and is
        // not (startBranch refuses it for those modes).
        const promptPath = path.join(branchDir, 'PROMPT.md');
        if (opts.force || !fs.existsSync(promptPath)) {
          fs.writeFileSync(promptPath, generateBranchPrompt(bb, bp.name, brief.name), 'utf8');
        }
      }

      // Generate agent persona if missing
      const personaAbsPath = path.join(outputDir, branch.agentPersona);
      if (opts.force || !fs.existsSync(personaAbsPath)) {
        fs.writeFileSync(personaAbsPath, generateAgentPersona({ name: bb.name, role: bb.description }), 'utf8');
      }

      phase.branches.push(branch);
    }

    // Generate gate
    if (bp.gate) {
      const gateId = `gate-${i + 1}`;
      const evaluatorFile = `agents/gate-evaluator-phase${i + 1}.md`;
      const evaluatorPath = path.join(outputDir, evaluatorFile);

      if (opts.force || !fs.existsSync(evaluatorPath)) {
        fs.writeFileSync(evaluatorPath, generateGateEvaluator(bp.gate, bp.name), 'utf8');
      }

      // Gate layer (a): a mechanical "did this phase's branches produce anything"
      // check that runs BEFORE the model judge and short-circuits it. Priced from
      // a real run -- an empty branch used to cost ~25 minutes and three restart
      // cycles before anyone noticed; the exit code answers in milliseconds. It is
      // a PRECONDITION, not a replacement: the criteria still go to the judge when
      // this passes. Every branch dir in the phase is listed, so a half-empty phase
      // fails. An author's own Verify: on the gate line (not yet parsed) would take
      // precedence here.
      const branchDirArgs = phase.branches.map(b => `branches/${b.id}`).join(' ');
      const verify = bp.gate.verify
        || { cmd: `node ${VERIFY_SCRIPT_NAME} ${branchDirArgs} --min-bytes ${VERIFY_MIN_BYTES}` };

      phase.gate = {
        id: gateId,
        evaluator: evaluatorFile,
        criteria: bp.gate.criteria || [],
        actionOnFail: bp.gate.actionOnFail || 'retry_branch',
        maxRetries: bp.gate.maxRetries || 2,
        synthesis: bp.gate.synthesis || { enabled: false, agent: null, outputFile: null },
        verify,
      };
    }

    workflow.phases.push(phase);
  }

  // Resolve phase dependencies from afterPhaseNums
  const phaseIds = new Set(workflow.phases.map(p => p.id));
  for (let i = 0; i < brief.phases.length; i++) {
    const bp = brief.phases[i];
    const phase = workflow.phases[i];
    if (bp.afterPhaseNums) {
      phase.dependsOn = bp.afterPhaseNums.map(n => {
        const depId = `phase-${n}`;
        if (!phaseIds.has(depId)) {
          throw new Error(`Phase ${phase.id} references non-existent phase ${depId} (after: ${n})`);
        }
        return depId;
      });
    } else if (i > 0) {
      phase.dependsOn = [workflow.phases[i - 1].id]; // default linear chain
    }
  }

  // Say so when the brief describes phases that COULD run at the same time and
  // the workflow is going to run them one after another anyway. The default is
  // still serial -- what was wrong before was the silence, not the default.
  //
  // Heuristic, and deliberately a cheap one: phases sharing an identical
  // dependency set are mutually independent. That catches both real shapes (the
  // several phases that start with no dependencies, and sibling phases waiting on
  // the same predecessors) without a full reachability analysis. It can miss a
  // pair that is independent through longer paths; it never reports a false one.
  if (!workflow.parallelPhases && workflow.phases.length > 1) {
    const byDeps = new Map();
    for (const p of workflow.phases) {
      const key = [...(p.dependsOn || [])].sort().join(',');
      if (!byDeps.has(key)) byDeps.set(key, []);
      byDeps.get(key).push(p.id);
    }
    const concurrent = [...byDeps.values()].filter(ids => ids.length > 1);
    if (concurrent.length > 0) {
      const groups = concurrent.map(ids => ids.join(' + ')).join('; ');
      appendLog(path.join(outputDir, 'workflow.log'),
        `[NOTE] These phases have no dependency between them and could run at the same time: ${groups}. ` +
        'They will run serially because parallelPhases is false (the default). ' +
        'Add "Parallel Phases: true" to the brief to overlap them -- but only against a backend ' +
        'that can serve concurrent agents; a single-slot local model will queue and time out.');
    }
  }

  // Validate no cycles
  detectCycle(workflow.phases);

  // Copy the mechanical gate verifier into the workflow folder so gate.verify.cmd
  // can call it with a relative path and the folder stays self-contained. Copied
  // fresh on regenerate (opts.force) so a fixed verifier reaches existing
  // workflows; otherwise left alone if a user has edited theirs.
  const verifyDest = path.join(outputDir, VERIFY_SCRIPT_NAME);
  if (opts.force || !fs.existsSync(verifyDest)) {
    fs.copyFileSync(VERIFY_SCRIPT_SRC, verifyDest);
  }

  // Write workflow.json
  fs.writeFileSync(path.join(outputDir, 'workflow.json'), JSON.stringify(workflow, null, 2), 'utf8');

  // Write steering.md placeholder
  const steeringPath = path.join(outputDir, 'steering.md');
  if (!fs.existsSync(steeringPath)) {
    fs.writeFileSync(steeringPath, STEERING_PLACEHOLDER, 'utf8');
  }

  return workflow;
}

/**
 * High-level: parse a brief file and generate the full workflow folder.
 * @param {string} briefPath - path to project-brief.md
 * @param {string} outputDir - target WORKFLOWS/{name}/ directory
 * @param {object} opts
 */
export function generateWorkflowFromBrief(briefPath, outputDir, opts = {}) {
  const brief = parseProjectBrief(briefPath);
  const workflow = generateWorkflow(brief, outputDir, opts);

  // Copy the brief into the workflow folder
  const targetBrief = path.join(outputDir, 'project-brief.md');
  if (path.resolve(briefPath) !== path.resolve(targetBrief)) {
    fs.copyFileSync(briefPath, targetBrief);
  }

  return workflow;
}

/**
 * Detect cycles in a phase dependency graph using DFS with 3-color marking.
 * @param {Array<{id: string, dependsOn: string[]}>} phases
 * @throws {Error} if a cycle is found
 */
export function detectCycle(phases) {
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const colors = new Map(phases.map(p => [p.id, WHITE]));

  function dfs(id) {
    colors.set(id, GRAY);
    const phase = phases.find(p => p.id === id);
    for (const dep of (phase?.dependsOn || [])) {
      if (colors.get(dep) === GRAY) return true;
      if (colors.get(dep) === WHITE && dfs(dep)) return true;
    }
    colors.set(id, BLACK);
    return false;
  }

  for (const p of phases) {
    if (colors.get(p.id) === WHITE && dfs(p.id)) {
      throw new Error(`Cycle detected in phase dependencies involving ${p.id}`);
    }
  }
}
