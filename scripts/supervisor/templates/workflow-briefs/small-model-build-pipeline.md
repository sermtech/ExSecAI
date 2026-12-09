# Project: Small-Model Build Pipeline

## Overview
A research-to-build pipeline tuned for a small local model (llama-swap 9B class), generalized from a proven run (a Three.js procedural-city game built on Ornith 1.0 9B). One branch per phase, at most two gate criteria, serial phases; the research and architecture phases write specs, the build phases write real source files.

## Objectives
- Research the approach with sourced tradeoffs
- Specify a file/module architecture that maps to the build phases
- Build a working core, then layer features on it

## Constraints
- Every research claim traces to a named source
- The architecture must name the files each build phase will create
- Written for a single-slot local model: one branch at a time, phases in order
- Build phases produce runnable source files, not only prose

## Agents
### Researcher
Role: Researches the approach and documents patterns with sourced tradeoffs

### Architect
Role: Specifies the module/file structure and interfaces the build will follow

### Engineer
Role: Writes working source files that satisfy the phase's acceptance criteria

### Gate Evaluator
Role: Strict evaluator that returns EXACTLY the required JSON, no markdown fences

## Phases

### Phase 1: Research
#### Branches
- **Approach Research**: Research the approach and write research.md with concrete patterns and their tradeoffs, each with a source (Agent: Researcher, Iterations: 10)
#### Gate: Research Grounded
- Criteria: research.md documents at least two concrete approaches with tradeoffs
- Criteria: Each recommended approach names a source
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Architecture (after: 1)
#### Branches
- **Architecture Spec**: Write architecture.md naming every module/file the build phases will create and their interfaces (Agent: Architect, Iterations: 8)
#### Gate: Architecture Maps To Build
- Criteria: architecture.md lists the files each later phase will create
- Criteria: The core module's interface is fully specified
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Core Build (after: 1, 2)
#### Branches
- **Core**: Build the core module and a runnable entry point as source files under src/ (Agent: Engineer, Iterations: 12)
#### Gate: Core Runs
- Criteria: src/ holds the core module named in architecture.md
- Criteria: A runnable entry point exists that uses the core module
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Feature Build (after: 3)
#### Branches
- **Feature**: Add the primary feature on top of the core, as source files under src/ (Agent: Engineer, Iterations: 12)
#### Gate: Feature Works
- Criteria: The feature's source file exists under src/ and imports the core module
- Criteria: The entry point exercises the feature
- On Fail: halt
- Max Retries: 1

## Setup (small model, do after Generate)
1. Set the model on the whole workflow: PUT /api/workflows/<id> with {"model":"llama-swap/<your-9b-id>"}. This drives the gate judge and every branch.
2. Confirm maxParallelBranches is 1 and parallelPhases is false in workflow.json (the defaults). Phases 3 and 4 depend on earlier work, so they run in order regardless.
3. Keep the verify.cmd the generator wrote on each gate -- it is extension-agnostic, so it counts the .js files a build writes, not only markdown.
4. Seed explicit scope into each branch PRD after Generate; a small model wanders on a vague PRD. See references/small-models.md in the exsecai-workflow skill.
