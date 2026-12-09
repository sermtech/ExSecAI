# Project: Deep Research Paper

## Overview
A comprehensive research project that moves from literature review through analysis to paper drafting and final polish.

## Objectives
- Produce a thorough literature review
- Conduct rigorous analysis
- Draft a publication-ready paper

## Constraints
- All claims must be evidence-based
- Sources must be cross-referenced
- Follow academic citation standards

## Agents
### Domain Expert
Role: Subject matter expert who conducts thorough research and analysis

### Academic Writer
Role: Experienced academic writer who structures and drafts clear, rigorous papers

### Gate Evaluator
Role: Strict quality evaluator who ensures academic rigor and completeness

## Skills
- research-master

## Phases

### Phase 1: Literature Survey
#### Branches
- **Source Type A Review**: Survey primary sources in the field (Agent: Domain Expert, Iterations: 15)
- **Source Type B Review**: Survey secondary and meta-analysis sources (Agent: Domain Expert, Iterations: 15)
- **Gap Analysis**: Identify gaps in existing literature (Agent: Domain Expert, Iterations: 10)
#### Gate: Coverage Check
- Criteria: Literature covers 3+ mechanism classes
- Criteria: All sources cross-referenced
- Criteria: Research gaps clearly identified
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Analysis and Synthesis
#### Branches
- **Methodology Design**: Design and document research methodology (Agent: Domain Expert, Iterations: 10)
- **Findings Analysis**: Analyze findings from literature review (Agent: Domain Expert, Iterations: 15)
#### Gate: Rigor Check
- Criteria: Methodology is reproducible
- Criteria: Findings are evidence-based
- Criteria: Statistical methods appropriate
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Paper Drafting
#### Branches
- **Outline and Structure**: Create detailed paper outline (Agent: Academic Writer, Iterations: 5)
- **Draft Writing**: Write the full paper draft (Agent: Academic Writer, Iterations: 15)
- **Review and Revision**: Self-review and revise the draft (Agent: Academic Writer, Iterations: 10)
#### Gate: Quality Check
- Criteria: Paper follows academic structure (abstract, intro, methods, results, discussion, conclusion)
- Criteria: All claims supported by evidence
- Criteria: Writing is clear and concise
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Final Polish
#### Branches
- **Citations and References**: Format all citations and build reference list (Agent: Academic Writer, Iterations: 5)
- **Formatting**: Apply journal/conference formatting requirements (Agent: Academic Writer, Iterations: 5)
#### Gate: Publication Ready
- Criteria: All citations properly formatted
- Criteria: Document meets formatting requirements
- On Fail: retry_branch
- Max Retries: 1
