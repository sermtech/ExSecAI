# Project: Product/App Development

## Overview
Full product development lifecycle from discovery through architecture, implementation, and launch preparation.

## Objectives
- Validate market need and technical feasibility
- Design scalable architecture
- Implement core features
- Prepare for launch

## Constraints
- Architecture must be scalable
- Code must follow best practices
- All features must have test coverage

## Agents
### Product Researcher
Role: Expert in market research, user research, and product strategy

### System Architect
Role: Senior architect specializing in scalable system design

### Developer
Role: Full-stack developer following TDD practices

### Technical Writer
Role: Documentation specialist for developer and user docs

## Skills
- research-master

## Phases

### Phase 1: Discovery
#### Branches
- **Market Research**: Analyze market opportunity, competitors, and positioning (Agent: Product Researcher, Iterations: 12)
- **Technical Feasibility**: Evaluate technical constraints and technology choices (Agent: System Architect, Iterations: 10)
- **User Research**: Define user personas, needs, and key workflows (Agent: Product Researcher, Iterations: 10)
#### Gate: Go/No-Go
- Criteria: Market opportunity validated with data
- Criteria: Technical approach feasible with chosen stack
- Criteria: User needs clearly defined with personas
- On Fail: halt
- Max Retries: 1

### Phase 2: Architecture
#### Branches
- **System Design**: Design overall system architecture and component diagram (Agent: System Architect, Iterations: 12)
- **API Contracts**: Define API endpoints, request/response schemas (Agent: System Architect, Iterations: 10)
- **Data Model**: Design database schema and data relationships (Agent: System Architect, Iterations: 8)
#### Gate: Design Review
- Criteria: Architecture addresses all scalability requirements
- Criteria: API contracts cover all user stories
- Criteria: Data model supports all required queries
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Implementation
#### Branches
- **Frontend**: Implement UI components and user flows (Agent: Developer, Iterations: 15)
- **Backend**: Implement API endpoints and business logic (Agent: Developer, Iterations: 15)
- **Infrastructure**: Set up CI/CD, deployment, and monitoring (Agent: Developer, Iterations: 10)
#### Gate: Integration Test
- Criteria: All API endpoints functional
- Criteria: Frontend connects to backend successfully
- Criteria: Deployment pipeline works end-to-end
- On Fail: retry_branch
- Max Retries: 2

### Phase 4: Launch Preparation
#### Branches
- **Documentation**: Write user docs, API docs, and deployment guide (Agent: Technical Writer, Iterations: 10)
- **Deployment**: Final deployment and smoke testing (Agent: Developer, Iterations: 8)
- **Marketing Materials**: Prepare launch announcement and landing page (Agent: Product Researcher, Iterations: 8)
#### Gate: Launch Checklist
- Criteria: Documentation covers all features
- Criteria: Production deployment verified
- Criteria: Marketing materials ready
- On Fail: retry_branch
- Max Retries: 1
