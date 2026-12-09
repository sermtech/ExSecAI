# Project: Legal Case Preparation

## Overview
Systematic legal case preparation from research through evidence compilation and trial preparation.

## Objectives
- Conduct thorough legal research
- Organize and prepare evidence
- Develop case strategy
- Prepare trial materials

## Agents
### Legal Researcher
Role: Expert in case law research, statutory analysis, and legal precedent

### Evidence Analyst
Role: Specialist in document review, evidence organization, and witness preparation

### Trial Strategist
Role: Experienced litigator who develops case strategy and trial presentation

## Skills
- research-master

## Phases

### Phase 1: Research
#### Branches
- **Case Law Research**: Research relevant case law and court decisions (Agent: Legal Researcher, Iterations: 15)
- **Statute Analysis**: Analyze applicable statutes and regulations (Agent: Legal Researcher, Iterations: 12)
- **Precedent Mapping**: Map precedents and their applicability (Agent: Legal Researcher, Iterations: 12)
#### Gate: Coverage
- Criteria: Key cases identified from multiple jurisdictions
- Criteria: All applicable statutes catalogued
- Criteria: Precedent strengths and weaknesses analyzed
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Evidence
#### Branches
- **Document Review**: Review and categorize all case documents (Agent: Evidence Analyst, Iterations: 15)
- **Witness Preparation**: Prepare witness outlines and anticipated testimony (Agent: Evidence Analyst, Iterations: 12)
- **Expert Identification**: Identify and evaluate potential expert witnesses (Agent: Evidence Analyst, Iterations: 10)
#### Gate: Strength Assessment
- Criteria: All documents reviewed and privilege-checked
- Criteria: Key witnesses identified with anticipated testimony
- Criteria: Evidence supports each element of the claim/defense
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Strategy
#### Branches
- **Argument Construction**: Build primary and alternative legal arguments (Agent: Trial Strategist, Iterations: 12)
- **Counter-argument Prep**: Anticipate opposing arguments with responses (Agent: Trial Strategist, Iterations: 12)
- **Motion Drafting**: Draft key pre-trial motions (Agent: Trial Strategist, Iterations: 10)
#### Gate: Partner Review
- Criteria: Arguments supported by case law and evidence
- Criteria: Top 10 opposing arguments addressed
- Criteria: Motions properly formatted and filed
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Trial Preparation
#### Branches
- **Opening Statement**: Draft opening statement (Agent: Trial Strategist, Iterations: 10)
- **Exhibit Preparation**: Organize and prepare all exhibits (Agent: Evidence Analyst, Iterations: 10)
- **Deposition Summaries**: Compile deposition summaries and key testimony (Agent: Evidence Analyst, Iterations: 10)
#### Gate: Readiness
- Criteria: Opening statement is compelling and covers theory of the case
- Criteria: All exhibits organized and indexed
- Criteria: Deposition summaries highlight key admissions
- On Fail: retry_branch
- Max Retries: 1
