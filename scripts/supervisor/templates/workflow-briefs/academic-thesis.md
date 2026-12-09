# Project: Academic Thesis

## Overview
Full academic thesis development from literature review through research, writing, and defense preparation.

## Objectives
- Complete thorough literature review
- Design and execute research methodology
- Write and defend thesis

## Agents
### Academic Researcher
Role: Experienced researcher skilled in literature review, methodology design, and data analysis

### Academic Writer
Role: Skilled academic writer who produces clear, well-structured scholarly work

### Defense Coach
Role: Helps prepare for oral defense with anticipatory Q&A preparation

## Skills
- research-master

## Phases

### Phase 1: Literature Review
#### Branches
- **Theory Foundations**: Review foundational theories and seminal works (Agent: Academic Researcher, Iterations: 15)
- **Methodology Survey**: Survey research methodologies used in the field (Agent: Academic Researcher, Iterations: 12)
- **Gap Analysis**: Identify and articulate research gaps (Agent: Academic Researcher, Iterations: 10)
#### Gate: Coverage
- Criteria: 50+ relevant sources reviewed
- Criteria: Theoretical framework clearly articulated
- Criteria: Research gap justified with evidence
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Research Design
#### Branches
- **Hypothesis Development**: Formulate research questions and hypotheses (Agent: Academic Researcher, Iterations: 8)
- **Methodology Design**: Design research methodology with justification (Agent: Academic Researcher, Iterations: 12)
- **Data Collection Plan**: Create detailed data collection protocol (Agent: Academic Researcher, Iterations: 10)
#### Gate: Advisor Review
- Criteria: Research questions are specific and testable
- Criteria: Methodology appropriate for research questions
- Criteria: Data collection plan is feasible and ethical
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Analysis and Writing
#### Branches
- **Data Analysis**: Analyze data with appropriate statistical methods (Agent: Academic Researcher, Iterations: 15)
- **Results Visualization**: Create figures, tables, and visualizations (Agent: Academic Researcher, Iterations: 10)
- **Chapter Drafting**: Draft all thesis chapters (Agent: Academic Writer, Iterations: 15)
#### Gate: Coherence Check
- Criteria: Statistical methods appropriate and correctly applied
- Criteria: Visualizations clearly communicate findings
- Criteria: All chapters follow logical progression
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Defense Preparation
#### Branches
- **Abstract and Summary**: Write thesis abstract and executive summary (Agent: Academic Writer, Iterations: 8)
- **Defense Presentation**: Create defense presentation (Agent: Academic Writer, Iterations: 10)
- **Q&A Preparation**: Anticipate questions and prepare responses (Agent: Defense Coach, Iterations: 10)
#### Gate: Readiness
- Criteria: Abstract accurately represents thesis
- Criteria: Presentation covers key findings in 30 minutes
- Criteria: Common objections anticipated with responses
- On Fail: retry_branch
- Max Retries: 1
