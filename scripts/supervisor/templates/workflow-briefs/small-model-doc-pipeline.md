# Project: Small-Model Document Pipeline

## Overview
A research-to-document pipeline tuned for a small local model (llama-swap 9B class). One branch per phase, at most two gate criteria, serial phases -- the safe shape for a backend that serves one request at a time and a judge that handles two criteria reliably.

## Objectives
- Gather sourced findings on the topic
- Turn the findings into a structured analysis
- Assemble a clean final document

## Constraints
- Every claim traces to a named source
- Each phase produces exactly one named deliverable file
- Written for a single-slot local model: one branch at a time, phases in order

## Agents
### Researcher
Role: Gathers and cites findings from available sources, writes one findings file

### Analyst
Role: Turns raw findings into a structured, sectioned analysis

### Writer
Role: Assembles the analysis into a clean, readable final document

### Gate Evaluator
Role: Strict evaluator that returns EXACTLY the required JSON, no markdown fences

## Skills
- research-master

## Phases

### Phase 1: Research
#### Branches
- **Findings**: Gather sourced findings on the topic and write them to findings.md, each point with its source (Agent: Researcher, Iterations: 10)
#### Gate: Research Present
- Criteria: findings.md exists with at least 5 points, each naming a source
- Criteria: No claim is left without a source
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Analysis (after: 1)
#### Branches
- **Analysis**: Turn findings.md into analysis.md, grouped into clearly titled sections with a short conclusion each (Agent: Analyst, Iterations: 10)
#### Gate: Analysis Structured
- Criteria: analysis.md has at least 3 titled sections drawn from the findings
- Criteria: Each section ends with a one-line takeaway
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Document (after: 2)
#### Branches
- **Document**: Assemble analysis.md into document.md with a summary, the sections, and a sources list (Agent: Writer, Iterations: 8)
#### Gate: Document Complete
- Criteria: document.md has a summary, the analysis sections, and a sources list
- Criteria: Every source cited in the body appears in the sources list
- On Fail: halt
- Max Retries: 1

## Setup (small model, do after Generate)
1. Set the model on the whole workflow: PUT /api/workflows/<id> with {"model":"llama-swap/<your-9b-id>"}. This drives the gate judge and every branch.
2. Confirm maxParallelBranches is 1 and parallelPhases is false in workflow.json (the defaults).
3. Keep the verify.cmd the generator wrote on each gate -- it catches an empty branch in milliseconds.
4. See references/small-models.md in the exsecai-workflow skill for the why and the judge-reliability rules.
