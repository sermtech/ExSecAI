# Project: Business Plan

## Overview
Comprehensive business plan development from market research through financial modeling to final documentation.

## Objectives
- Validate market opportunity
- Develop operational plan
- Build financial model
- Produce investor-ready business plan document

## Constraints
- All market data must be current and verifiable
- Financial projections must be realistic and justified
- Plan must address risks and mitigation strategies

## Agents
### Market Researcher
Role: Expert in market analysis, demographics, and competitive intelligence

### Operations Planner
Role: Specialist in business operations, logistics, staffing, and compliance

### Financial Analyst
Role: Expert in financial modeling, projections, and investment analysis

### Business Writer
Role: Professional writer who creates compelling, clear business documents

## Skills
- research-master
- financial-analyst

## Phases

### Phase 1: Market Research
#### Branches
- **Location Demographics**: Research target location demographics and traffic patterns (Agent: Market Researcher, Iterations: 15)
- **Competition Mapping**: Map and analyze all competitors in the target area (Agent: Market Researcher, Iterations: 12)
- **Demand Analysis**: Analyze market demand and customer segments (Agent: Market Researcher, Iterations: 12)
#### Gate: Market Viability
- Criteria: Demographics data covers target radius
- Criteria: All competitors within 5 miles identified and profiled
- Criteria: Market demand quantified with sources
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Operations Planning
#### Branches
- **Equipment Research**: Research equipment needs, suppliers, and costs (Agent: Operations Planner, Iterations: 10)
- **Staffing Model**: Design staffing model with roles, schedules, and costs (Agent: Operations Planner, Iterations: 10)
- **Permits and Licensing**: Research all required permits, licenses, and compliance requirements (Agent: Operations Planner, Iterations: 10)
#### Gate: Feasibility
- Criteria: Equipment list with vendor quotes compiled
- Criteria: Staffing model covers all operational hours
- Criteria: All regulatory requirements identified
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Financial Modeling
#### Branches
- **Startup Costs**: Calculate detailed startup cost breakdown (Agent: Financial Analyst, Iterations: 10)
- **Revenue Projections**: Build 3-year revenue projection model (Agent: Financial Analyst, Iterations: 12)
- **Financing Options**: Research and compare financing options (Agent: Financial Analyst, Iterations: 10)
- **Break-even Analysis**: Calculate break-even point and sensitivity analysis (Agent: Financial Analyst, Iterations: 10)
#### Gate: Financial Viability
- Criteria: All startup costs itemized with sources
- Criteria: Revenue projections based on market data
- Criteria: Break-even achievable within 18 months
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Business Plan Document
#### Branches
- **Executive Summary**: Write compelling executive summary (Agent: Business Writer, Iterations: 8)
- **Full Plan Document**: Compile and write the complete business plan (Agent: Business Writer, Iterations: 15)
- **Investor Deck**: Create investor presentation materials (Agent: Business Writer, Iterations: 10)
#### Gate: Completeness
- Criteria: Executive summary covers all key points in 2 pages
- Criteria: Full plan includes all standard sections
- Criteria: Investor deck is 10-15 slides
- On Fail: retry_branch
- Max Retries: 1
