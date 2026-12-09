---
Status: pending
Priority: 1
Agent: meeting-coordinator
Pattern: Sequential
Max Subagents: 3
Max Concurrency: 1
Max Steps Per Subagent: 8
Depends On: null
Deliverables: meeting-brief.md, research-summary.txt, attendee-list.txt
Notes: Sequential multi-agent pattern. Agent 1 gathers -> Agent 2 researches -> Agent 3 drafts.
---

## Weekly Team Meeting Preparation

### Description
Three-stage sequential workflow to prepare comprehensive meeting briefing. Each stage builds on previous output, resulting in a complete, research-backed meeting document ready for team review.

**Pipeline stages:**
1. Stage 1: Gather agenda items from Slack, calendar, team feedback
2. Stage 2: Research each topic (background, recent changes, relevant data)
3. Stage 3: Draft complete meeting brief with all research integrated

**Run Time:** Every Monday at 8:00 AM (for Monday 10 AM meeting)
**Execution Model:** Sequential (each stage depends on previous)

### Why Sequential Pattern?

**Sequential execution** is required because:
- Stage 2 (research) needs Stage 1 (agenda items) to know what to research
- Stage 3 (drafting) needs Stage 2 (research) to integrate into brief
- Each stage refines and builds on previous work
- Clear dependency chain ensures quality progression
- Error in early stage identified before later stages

### Visual Flow

```
Monday 8:00 AM
  |
  v
[Stage 1: Agenda Gathering]
  (pulls from Slack, calendar, team input)
  |
  | (output: agenda items list)
  v
[Stage 2: Research]
  (researches each agenda item, gathers background)
  |
  | (output: research summaries)
  v
[Stage 3: Brief Drafting]
  (integrates agenda + research into meeting brief)
  |
  v
Complete Meeting Brief Ready (by 9:00 AM)
```

### Output Format

**Stage 1 Output - Agenda Items Gathered:**

```
MEETING AGENDA ITEMS - Monday Feb 10

From Slack #meetings:
1. Q1 Planning Update
2. Team hiring progress
3. Product roadmap review

From Calendar Events:
1. Sprint retrospective results
2. Customer feedback summary

From Team Feedback Form:
1. Improve communication protocols
2. Training budget approval
3. Equipment requests

PRIORITY ORDERING:
1. Q1 Planning Update (strategic)
2. Sprint retrospective (team morale)
3. Product roadmap review (alignment)
4. Hiring progress (growth)
5. Communication protocols (efficiency)
```

**Stage 2 Output - Research Completed:**

```
RESEARCH SUMMARIES

Q1 Planning Update:
- Current status: 65% of Q4 goals achieved
- Q1 targets drafted (see attached spreadsheet)
- Dependencies identified (marketing assets, design approval)
- Timeline: Finalize by end of week for board approval
- Key metrics: Revenue growth 25%, user retention 92%

Sprint Retrospective:
- Last sprint velocity: 47 story points (target: 50)
- Top blocker: Database migration delays
- Team morale: Positive (4.2/5), but tired
- Recommendations: Reduce scope next sprint to recover

Product Roadmap:
- Current roadmap 18 months out
- Major feature requests from customers: API extensibility
- Competitive analysis: 3 competitors added similar feature
- Estimated effort: 4 sprints
- Customer impact: High (12 requests this month)

Hiring Progress:
- Open positions: 3 (2 engineering, 1 design)
- Pipeline: 8 candidates in various stages
- Offers extended: 1 (acceptance pending)
- Timeline: Expecting fills by end of March
- Budget impact: Approved for current headcount

Communication Protocols:
- Current status: Documented but not followed
- Pain points: Slack chaos, email silos, unclear escalation
- Proposed solution: Triage meeting, escalation ladder
- Examples: 3 recent incidents where unclear protocol caused delay

Equipment Requests:
- 4 monitors for engineering team (cost: $800)
- Standing desks for 2 employees (cost: $1200)
- Video conferencing upgrades (cost: $3000)
- Total budget impact: $5000
- Budget available: $8000/quarter
```

**Stage 3 Output - Complete Meeting Brief:**

```
=== WEEKLY TEAM MEETING BRIEF - Monday Feb 10, 2026 ===

MEETING: 10:00 AM - 11:00 AM, Conference Room A
ATTENDEES: 12 (leadership, product, engineering, design)

AGENDA:

1. Q1 Planning Update (15 min)
   Background:
   - Q4 achieved 65% of goals (vs 100% target)
   - Q1 targets drafted, awaiting finalization
   - Board approval needed by end of week

   Key Metrics:
   - Revenue growth: 25% YoY
   - User retention: 92% (excellent)
   - New customer acquisition: 34 this month

   Decision Needed: Approve Q1 goals
   Materials: Spreadsheet attached
   Owner: Head of Product

2. Sprint Retrospective Results (10 min)
   Velocity: 47/50 story points (95% of target)
   Morale: 4.2/5 (positive but team tired)

   Key Blocker:
   - Database migration pushed out 1 week
   - Impact: Next sprint start delayed
   - Mitigation: Reduce new scope by 10%

   Recommendation: Lighter sprint next week for recovery
   Owner: Engineering Lead

3. Product Roadmap Review (15 min)
   Timeline: 18 months forward
   Top Customer Request: API Extensibility
   - 12 customer requests this month
   - Competitive gap: 3 competitors have this
   - Effort: 4 sprints
   - Recommendation: Move to Q1 priorities

   Owner: Product Manager

4. Hiring Progress Report (5 min)
   Open Positions: 3 (2 eng, 1 design)
   Pipeline: 8 candidates
   Offers Pending: 1 (acceptance expected)
   Timeline: Fills expected by end of March
   Status: On track
   Owner: HR Manager

5. Communication Protocol Improvement (10 min)
   Problem: Current protocols not followed
   Pain Points:
   - Slack chaos with >20 channels
   - Email silos between teams
   - Unclear escalation path
   - Recent incidents: 3 caused delays

   Proposed Solution:
   - Weekly triage meetings
   - Clear escalation ladder
   - Documented protocol

   Vote: Implement pilot next week
   Owner: Operations

6. Equipment Budget Approval (5 min)
   Requested Total: $5,000
   Budget Available: $8,000/quarter

   Items:
   - 4 monitors (eng team): $800
   - Standing desks (2): $1,200
   - Video conferencing upgrade: $3,000

   Recommendation: Approve all items
   Owner: Finance

DECISIONS NEEDED:
1. Approve Q1 goals
2. Proceed with API extensibility roadmap change
3. Implement communication protocol pilot
4. Approve $5K equipment spending

TIMELINE:
- Q1 goals: Board approval by Friday
- Equipment: Procurement by end of week
- Communication pilot: Start next Monday

FOLLOW-UP ITEMS:
- Database migration status (daily standup)
- Hiring pipeline update (next Monday)
- API scope definition (product meeting)

MATERIALS ATTACHED:
- Q1 goals spreadsheet
- Sprint retrospective details
- Customer request analysis
- Equipment quotes
```

### Parameter Explanation

- **Pattern: Sequential** - Stages execute one after another
- **Max Subagents: 3** - Three stages (gather, research, draft)
- **Max Concurrency: 1** - Stages must run serially
- **Max Steps Per Subagent: 8** - Room for thorough work at each stage
- **Depends On: null** - No external dependencies (could reference other tasks)

### Sequential Timing

- Stage 1 (Gather): 5-10 minutes
- Stage 2 (Research): 10-15 minutes
- Stage 3 (Draft): 10-15 minutes
- Total: 25-40 minutes (vs 1+ hour manual preparation)

### Customization

1. Change Schedule to different meeting time
2. Add Stage 4 (approval/editing) if desired
3. Modify research sources (add external APIs)
4. Adjust agenda sources (different Slack channels)
5. Include action item tracking from previous meetings

### Skills Used

These examples show how agents could use skills:
- Slack integration (gather agenda from #meetings)
- Google Workspace (pull calendar events)
- Document generation (draft meeting brief)
- Search/research (background on topics)

### Next Steps

1. Configure three agents for each stage
2. Set up data sources (Slack, calendar, feedback form)
3. Run first manual test (Monday morning)
4. Review meeting brief quality
5. Adjust research depth/format based on team feedback
6. Enable recurring schedule
7. Set 90-minute before meeting time for prep completion

### Monitoring

Check that:
- All three stages complete before meeting time
- Research is accurate and relevant
- Brief is concise and actionable
- Decisions/owners are clear

### Troubleshooting

- Taking too long? Reduce Max Steps or simplify Stage 2
- Research too deep? Limit to 2-3 key items per topic
- Agenda gathering incomplete? Add more Slack channels
- Brief format unclear? Adjust Stage 3 template

---

## Implementation Checklist

- [ ] Three agents configured for each stage
- [ ] Slack and calendar integrations set up
- [ ] First manual sequential run completed
- [ ] All three stages executed in order
- [ ] Meeting brief format meets team expectations
- [ ] Schedule set for 90 minutes before meeting
- [ ] Recurring preparation workflow enabled
- [ ] Team briefed on auto-generated agenda
- [ ] Feedback loop in place for continuous improvement
