# Project: Investment Due Diligence

## Overview
Systematic due diligence process for evaluating investment opportunities.

## Objectives
- Screen investment opportunity
- Conduct deep financial and legal analysis
- Produce investment recommendation

## Agents
### Financial Analyst
Role: Expert in financial analysis, valuation, and modeling

### Legal Analyst
Role: Specialist in legal review, contracts, and compliance

### Industry Analyst
Role: Expert in competitive analysis and market positioning

## Skills
- research-master
- financial-analyst

## Phases

### Phase 1: Initial Screening
#### Branches
- **Financial Overview**: High-level financial health assessment (Agent: Financial Analyst, Iterations: 12)
- **Market Position**: Analyze market position and competitive advantages (Agent: Industry Analyst, Iterations: 12)
- **Team Background**: Research founding team, key employees, and advisors (Agent: Industry Analyst, Iterations: 10)
#### Gate: Proceed Decision
- Criteria: Revenue trend is positive or explainable
- Criteria: Market position is defensible
- Criteria: Team has relevant domain experience
- On Fail: halt
- Max Retries: 1

### Phase 2: Deep Analysis
#### Branches
- **Financial Model**: Build detailed financial model with projections (Agent: Financial Analyst, Iterations: 15)
- **Competitive Analysis**: Deep competitive landscape and moat analysis (Agent: Industry Analyst, Iterations: 12)
- **Legal Review**: Review corporate structure, contracts, and liabilities (Agent: Legal Analyst, Iterations: 12)
- **IP Assessment**: Evaluate intellectual property and technology assets (Agent: Industry Analyst, Iterations: 10)
#### Gate: Risk Assessment
- Criteria: Financial model covers 5-year projections
- Criteria: Key risks identified and quantified
- Criteria: Legal issues flagged with severity rating
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Recommendation
#### Branches
- **Synthesis Report**: Combine all findings into investment thesis (Agent: Financial Analyst, Iterations: 10)
- **Recommendation Memo**: Write formal recommendation memo (Agent: Financial Analyst, Iterations: 10)
- **Presentation**: Create partner review presentation (Agent: Financial Analyst, Iterations: 8)
#### Gate: Partner Review
- Criteria: Investment thesis clearly articulated
- Criteria: Risk/reward assessment quantified
- Criteria: Recommendation is actionable with clear next steps
- On Fail: retry_branch
- Max Retries: 1
