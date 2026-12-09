---
Status: pending
Priority: 1
Agent: briefing-compiler
Schedule: daily 7:00 AM
Last Run: null
Catch Up: true
Max Subagents: 1
Max Steps Per Subagent: 5
Deliverables: morning-briefing.txt
Notes: Demonstrates single-agent recurring task. Runs every morning before work.
---

## Daily Briefing Compilation

### Description
Automatically compile a morning briefing that aggregates your calendar, emails, and task priorities for the day. This sets the context for your workday with minimal manual effort.

**What it does:**
1. Pulls today's calendar events
2. Summarizes unread emails by priority
3. Lists your top 3 task priorities for today
4. Formats into a single, actionable morning briefing

**Run Time:** 7:00 AM every weekday
**Expected Duration:** 2-3 minutes

### Why This Pattern?

**Single Agent** is perfect here because:
- One agent can handle the full compilation task
- No interdependencies between calendar/emails/tasks
- Output is straightforward aggregation, not complex analysis
- Fast execution for morning routine

### Output Format

Your morning briefing will include:

```
=== MORNING BRIEFING - Monday, Feb 10, 2026 ===

CALENDAR TODAY:
- 9:00 AM: Sprint Planning (30 min) - Conference Room B
- 11:00 AM: 1:1 with Manager (30 min) - Zoom
- 2:00 PM: Project Review (60 min) - Conference Room A

URGENT EMAILS (unread):
1. Client feedback on proposal (Subject: Re: Proposal Review)
2. Budget approval request (HR)
3. Slack notification about build failure

TOP 3 PRIORITIES:
1. Finalize sprint planning agenda
2. Review client feedback and update proposal
3. Debug build failure in deployment pipeline

WEATHER: 45F, Light Rain - Bring umbrella

NOTES: Heavy day ahead. Schedule buffer time between meetings.
```

### Parameter Explanation

- **Status: pending** - Task is ready to run on schedule
- **Priority: 1** - High priority, run even during busy periods
- **Agent: briefing-compiler** - Specialized agent for this role (see AGENTS/)
- **Schedule: daily 7:00 AM** - Run every morning at 7 AM
- **Catch Up: true** - If missed, run on next available moment
- **Max Subagents: 1** - Single agent (no parallel work needed)
- **Max Steps Per Subagent: 5** - Enough for calendar, email, task steps
- **Deliverables: morning-briefing.txt** - Save output to this file

### Customization

To adapt for your needs:

1. Change Schedule to your preferred wake-up time
2. Adjust Agent to another available agent if preferred
3. Add Skills if you want weather data included
4. Modify Deliverables filename if you use different naming

### Next Steps

1. Create briefing-compiler agent in AGENTS/ if not exists
2. Update Schedule to your preferred morning time
3. Run once manually to test output format
4. Adjust wording/sections based on first run
5. Enable recurring schedule once satisfied

### Troubleshooting

- Task not running at scheduled time? Check Status is "pending"
- No emails/calendar showing? Verify agent has API access permissions
- Want to see previous briefing? Check Deliverables file timestamp

---

## Implementation Checklist

- [ ] Agent briefing-compiler exists in AGENTS/
- [ ] Schedule is set to desired morning time
- [ ] First manual run completed successfully
- [ ] Output format matches expectations
- [ ] Deliverables file location is correct
- [ ] Recurring schedule enabled
