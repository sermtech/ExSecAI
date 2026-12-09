# Project: Strategic Planning

## Overview
Comprehensive strategic planning process from environmental scanning through strategy formulation, action planning, and communication.

## Objectives
- Analyze internal and external environment
- Formulate coherent strategy
- Create actionable implementation plan
- Develop communication materials for all stakeholders

## Constraints
- Analysis must be data-driven
- Strategy must be achievable with available resources
- Plans must include measurable KPIs

## Agents
### Strategic Analyst
Role: Expert in market analysis, competitive intelligence, and strategic frameworks

### Strategy Consultant
Role: Experienced strategist who formulates coherent, actionable strategies

### Communications Specialist
Role: Skilled communicator who creates clear, compelling presentations for different audiences

## Skills
- research-master

## Phases

### Phase 1: Environmental Scan
#### Branches
- **Market Trends**: Research and analyze key market trends and disruptions (Agent: Strategic Analyst, Iterations: 12)
- **Competitive Landscape**: Map competitors, their strategies, and market positions (Agent: Strategic Analyst, Iterations: 12)
- **Internal Capabilities**: Assess organizational strengths, weaknesses, and resources (Agent: Strategic Analyst, Iterations: 10)
#### Gate: Data Sufficiency
- Criteria: Market trends cover 3+ major forces
- Criteria: Top 5 competitors profiled with strategy analysis
- Criteria: Internal assessment covers people, process, technology, and culture
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Strategy Formulation
#### Branches
- **SWOT Analysis**: Comprehensive SWOT with prioritized items (Agent: Strategy Consultant, Iterations: 10)
- **Scenario Planning**: Develop 3 scenarios (optimistic, base, pessimistic) (Agent: Strategy Consultant, Iterations: 12)
- **Stakeholder Mapping**: Map all stakeholders with influence/interest grid (Agent: Strategy Consultant, Iterations: 8)
#### Gate: Coherence Check
- Criteria: SWOT items are specific and actionable
- Criteria: Scenarios are plausible and distinct
- Criteria: Key stakeholders identified with engagement approach
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Action Planning
#### Branches
- **Strategic Priorities**: Define top 5 strategic priorities with rationale (Agent: Strategy Consultant, Iterations: 8)
- **Roadmap**: Create 12-month implementation roadmap (Agent: Strategy Consultant, Iterations: 10)
- **Resource Allocation**: Map resources to priorities and identify gaps (Agent: Strategy Consultant, Iterations: 8)
- **KPI Framework**: Define KPIs and measurement framework (Agent: Strategy Consultant, Iterations: 8)
#### Gate: Feasibility
- Criteria: Priorities aligned with environmental analysis
- Criteria: Roadmap has quarterly milestones
- Criteria: Resource requirements quantified
- Criteria: KPIs are measurable and time-bound
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Communication
#### Branches
- **Board Presentation**: Create executive board presentation (Agent: Communications Specialist, Iterations: 10)
- **Team Briefing**: Create all-hands team briefing materials (Agent: Communications Specialist, Iterations: 8)
- **Stakeholder Communications**: Create tailored communications for key stakeholder groups (Agent: Communications Specialist, Iterations: 10)
#### Gate: Alignment
- Criteria: Board presentation covers strategy in 20 minutes
- Criteria: Team briefing translates strategy to individual impact
- Criteria: Stakeholder communications are appropriately tailored
- On Fail: retry_branch
- Max Retries: 1
