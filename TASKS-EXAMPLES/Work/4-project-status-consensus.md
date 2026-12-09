---
Status: pending
Priority: 1
Agent: project-coordinator
Pattern: Consensus
Max Subagents: 3
Max Concurrency: 3
Max Steps Per Subagent: 6
Schedule: weekly Friday 16:00
Deliverables: project-health-status.md
Notes: Consensus multi-agent pattern. Three agents with different roles vote on project health (GREEN/YELLOW/RED).
---

## Project Status Consensus Review

### Description
Three agents with different perspectives (PM, Technical Lead, Stakeholder) independently assess project health, then reach consensus on overall status. Decisions use voting to prevent single-point-of-failure.

**Perspectives analyzed:**
1. Project Manager: Schedule, deliverables, team morale
2. Technical Lead: Code quality, technical debt, architecture
3. Stakeholder Rep: Business alignment, ROI, customer satisfaction

**Voting outcomes:** GREEN (on track), YELLOW (risks), RED (blocked/critical)

**Run Time:** Every Friday at 4:00 PM
**Execution Model:** All agents assess independently, then consensus voting

### Why Consensus Pattern?

**Consensus voting** is essential because:
- Prevents single person's bias dominating decision
- Multiple expert perspectives catch blind spots
- Voting creates accountability
- Dissenting notes capture concerns
- Clear Go/No-Go decision point
- Good for high-stakes assessments

### Visual Flow

```
Task: Assess Project Health
  |
  +----> [Agent: Project Manager]       (timeline, deliverables, team)
  |
  +----> [Agent: Technical Lead]        (code quality, architecture)  ---|
  |                                                                      |
  +----> [Agent: Stakeholder Rep]       (business value, satisfaction)--+---> [Consensus Vote] -> Decision
```

### Output Format

**Individual Assessments:**

Agent 1 - Project Manager:
```
PROJECT MANAGER ASSESSMENT

Schedule Status: ON TRACK
- Sprint 8 delivery planned for Feb 28
- Current pace: 95% of planned velocity
- No blockers identified
- Team morale: Good (one sick day this week)

Deliverables: ON TRACK
- Feature A: 90% complete (testing phase)
- Feature B: 75% complete (active development)
- Feature C: 20% complete (planned to start next sprint)

Team Health: ON TRACK
- No attrition or conflicts
- Training coverage adequate
- Documentation up to date

VOTE: GREEN - On schedule, team healthy, deliverables tracking well
```

Agent 2 - Technical Lead:
```
TECHNICAL LEAD ASSESSMENT

Code Quality: NEEDS ATTENTION
- Test coverage: 72% (target: 85%)
- Open debt items: 23 (growing)
- Recent refactoring in API layer (good)

Architecture: SOME CONCERNS
- Database schema optimization needed
- Caching strategy incomplete
- Microservice integration testing insufficient

Performance: ACCEPTABLE
- API response times: 150ms avg (target: 100ms)
- Database queries need optimization
- Memory usage: within bounds

VOTE: YELLOW - Code quality acceptable but technical debt growing. Performance acceptable but not optimal.
```

Agent 3 - Stakeholder:
```
STAKEHOLDER ASSESSMENT

Business Value: ON TRACK
- Feature set aligns with business goals
- Customer feedback positive
- Early adopter group engaged

Customer Satisfaction: GOOD
- Beta feedback: 4.2/5 stars
- Feature requests being tracked
- No major complaints

ROI Projection: ON TRACK
- Revenue model validated
- Cost structure acceptable
- Adoption rate exceeding forecast

VOTE: GREEN - Business goals aligned, customer satisfaction high, ROI positive.
```

**Consensus Decision:**

```
=== PROJECT HEALTH CONSENSUS - Friday, Feb 10, 2026 ===

FINAL STATUS: YELLOW (Proceed with Monitoring)
Vote: 2 GREEN, 1 YELLOW (Consensus: Yellow is more conservative)

VOTING BREAKDOWN:
- Project Manager: GREEN (schedule, team, deliverables good)
- Technical Lead: YELLOW (debt growing, performance needs work)
- Stakeholder: GREEN (business and customer satisfaction excellent)

CONSENSUS REASONING:
While schedule and business metrics are strong, technical debt is growing at a pace that could impact long-term velocity. Recommend focused effort on code quality and performance optimization.

KEY CONCERNS (Technical Lead):
1. Technical debt at 23 open items (should be <10)
2. Test coverage 72% (should be 85%+)
3. Database performance not meeting targets

POSITIVE NOTES:
- No schedule risk at current pace
- Customer satisfaction excellent
- Team morale and retention healthy
- Business ROI on track

ACTION ITEMS:
1. Allocate 2 developers to tech debt reduction (next sprint)
2. Increase database optimization focus
3. Improve API performance to <100ms target
4. Increase test coverage to 80% minimum

MONITORING:
- Recheck next Friday same time
- If debt items stay <20, may return to GREEN
- If any critical issues emerge, escalate to RED

RECOMMENDATIONS:
- Proceed with planned releases
- Reduce new feature scope by 10% to enable debt paydown
- Implement daily performance monitoring
```

### Parameter Explanation

- **Pattern: Consensus** - Agents vote on decision
- **Max Subagents: 3** - Three voting agents (odd number prevents ties)
- **Max Concurrency: 3** - All assess simultaneously
- **Max Steps Per Subagent: 6** - Assessment depth per agent
- **Schedule: weekly Friday 16:00** - Every Friday at 4 PM

### Voting Rules

1. **All agents vote independently** (no communication before voting)
2. **Voting options:** GREEN, YELLOW, RED
3. **Consensus rules:**
   - All same = Unanimous
   - 2-1 split = Majority wins (minority noted)
   - Ties impossible with 3 agents
4. **Escalation:** RED status triggers immediate escalation

### Customization

1. Add fourth agent (Customer Rep) for 4-person team
2. Change schedule to daily/weekly based on needs
3. Adjust voting categories (e.g., CRITICAL instead of RED)
4. Modify assessment criteria based on project type
5. Include dissenting opinion threshold (when to escalate)

### Next Steps

1. Configure three agents with appropriate expertise
2. Set up assessment criteria for each role
3. Run first manual test (Friday afternoon)
4. Review consensus output quality
5. Verify voting logic is clear
6. Enable recurring schedule
7. Create escalation process for RED votes

### Monitoring

Check logs to verify:
- All three agents completed assessment
- Votes recorded clearly
- Consensus logic applied correctly
- Action items are specific and trackable

### Troubleshooting

- Agents too lenient/critical? Adjust assessment criteria
- Consensus unclear? Add explicit voting threshold rules
- Same result every week? Vary assessment questions
- Missing key perspectives? Add fourth agent
- Voting tie (even number)? Use odd number of agents

---

## Implementation Checklist

- [ ] Three agents configured with assessment criteria
- [ ] Voting rules documented and understood
- [ ] First manual consensus vote completed
- [ ] Output format tested (Green/Yellow/Red decision clear)
- [ ] Action items are specific and trackable
- [ ] Escalation process for RED status defined
- [ ] Schedule set to regular review day/time
- [ ] Recurring consensus review enabled
- [ ] Team briefed on voting process and outcomes
