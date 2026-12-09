# Project: Event Planning

## Overview
End-to-end event planning from initial concept through execution and post-event wrap-up.

## Objectives
- Plan and organize a successful event
- Create all content and marketing materials
- Coordinate logistics and vendors
- Capture learnings for future events

## Agents
### Event Planner
Role: Experienced event planner who coordinates logistics, venues, and vendors

### Content Creator
Role: Creates engaging session content, marketing materials, and communications

### Project Coordinator
Role: Manages timelines, checklists, and volunteer coordination

## Skills
- research-master
- presentation-designer

## Phases

### Phase 1: Planning
#### Branches
- **Venue Research**: Research and compare venue options with cost analysis (Agent: Event Planner, Iterations: 12)
- **Speaker Outreach**: Identify and prepare speaker invitation materials (Agent: Content Creator, Iterations: 10)
- **Budget Planning**: Create detailed budget with contingency (Agent: Event Planner, Iterations: 10)
- **Logistics Plan**: Plan transportation, catering, A/V, and accommodations (Agent: Event Planner, Iterations: 10)
#### Gate: Feasibility
- Criteria: 3+ venue options compared with pros/cons
- Criteria: Budget is within approved limits
- Criteria: All logistics requirements identified
- On Fail: retry_branch
- Max Retries: 2

### Phase 2: Content Development
#### Branches
- **Session Design**: Design event sessions, workshops, and activities (Agent: Content Creator, Iterations: 12)
- **Materials Creation**: Create handouts, name badges, and printed materials (Agent: Content Creator, Iterations: 10)
- **Marketing Campaign**: Develop multi-channel marketing plan and assets (Agent: Content Creator, Iterations: 12)
#### Gate: Content Review
- Criteria: All sessions have clear objectives and timing
- Criteria: Marketing assets ready for 3+ channels
- Criteria: Registration materials complete
- On Fail: retry_branch
- Max Retries: 2

### Phase 3: Execution Preparation
#### Branches
- **Vendor Coordination**: Finalize all vendor contracts and confirmations (Agent: Event Planner, Iterations: 8)
- **Attendee Management**: Set up registration tracking and communications (Agent: Project Coordinator, Iterations: 8)
- **Tech Setup**: Plan A/V, livestream, and recording setup (Agent: Project Coordinator, Iterations: 8)
- **Volunteer Briefing**: Create volunteer roles, assignments, and briefing docs (Agent: Project Coordinator, Iterations: 8)
#### Gate: Readiness Checklist
- Criteria: All vendors confirmed with contact info
- Criteria: Registration list finalized
- Criteria: Day-of timeline documented minute-by-minute
- On Fail: retry_branch
- Max Retries: 1

### Phase 4: Post-Event
#### Branches
- **Survey and Analysis**: Create post-event survey and analyze results (Agent: Content Creator, Iterations: 8)
- **Thank You Communications**: Send personalized thank-you messages (Agent: Content Creator, Iterations: 5)
- **Lessons Learned**: Compile report with recommendations for future events (Agent: Project Coordinator, Iterations: 8)
#### Gate: Completeness
- Criteria: Survey distributed to all attendees
- Criteria: Key stakeholders thanked within 48 hours
- Criteria: Lessons learned documented with action items
- On Fail: retry_branch
- Max Retries: 1
