---
# BASIC FIELDS (required for all tasks)

Status: pending
# Value: pending, in_progress, completed, paused
# Description: Current state of the task
# When to use: Set to "pending" for new tasks, "in_progress" while running,
#             "completed" when done, "paused" for temporary hold

Priority: 1
# Value: 1 (highest) to 5 (lowest)
# Description: Priority level affecting execution order
# When to use: 1 for critical path, 3 for normal, 5 for nice-to-have
# Impact: High-priority tasks run first if queued

Agent: briefing-compiler
# Value: Name of agent to execute task (e.g., "research-analyst")
# Description: Which agent role will handle this task
# When to use: Always required
# Location: Agents defined in AGENTS/ directory
# Note: Can be custom role defined in agent config

# SCHEDULING FIELDS (for recurring/automated tasks)

Schedule: daily 7:00 AM
# Value: Cron expression OR natural language
# Examples:
#   "daily 7:00 AM"
#   "weekly Monday 9:00 AM"
#   "every 2 hours"
#   "0 7 * * *" (cron format)
# Description: When task should run automatically
# When to use: For recurring tasks (daily briefings, weekly reviews, etc)
# If omitted: Task runs only when manually triggered

Last Run: 2026-02-10T07:00:00Z
# Value: ISO8601 timestamp of last execution
# Description: When task was last executed
# When to use: Automatically updated by system after each run
# Manual use: Set when importing history

Catch Up: true
# Value: true or false
# Description: Should task run missed instances?
# When to use: true for important recurring tasks that can't be missed
# Example: If daily task skipped, should it run on next available moment?
# Note: Only applies if Schedule is set

# MULTI-AGENT COORDINATION FIELDS

Pattern: Sequential
# Value: Sequential, Parallel, Consensus, or Brainstorm
# Description: How multiple agents coordinate
# When to use: Only needed if Max Subagents > 1
#
# SEQUENTIAL: Agents run one after another, each using previous output
#   Use for: Multi-stage pipelines (draft -> research -> polish)
#   Set Max Concurrency: 1
#
# PARALLEL: Agents run simultaneously on independent tasks
#   Use for: Multiple perspectives on same problem
#   Set Max Concurrency: = Max Subagents
#
# CONSENSUS: Agents independently assess, then vote on outcome
#   Use for: Decisions requiring agreement
#   Set Max Subagents: Odd number (3, 5, 7) to prevent ties
#
# BRAINSTORM: Agents collaborate iteratively on creative exploration
#   Use for: Creative ideation, multiple approaches
#   Set Max Steps Per Subagent: Higher (10-20) for refinement

Max Subagents: 1
# Value: 1 to 10 (practical upper limit)
# Description: Number of agents that can work on this task
# When to use:
#   1 = Single agent (default)
#   2+ = Multi-agent coordination
#
# Practical ranges by pattern:
#   Sequential: 2-5 agents (too many = too slow)
#   Parallel: 3-5 agents (more = faster but resource-intensive)
#   Consensus: 3+ agents (odd number to prevent ties)
#   Brainstorm: 5-10 agents (more perspectives = more ideas)

Max Concurrency: 1
# Value: 1 to Max Subagents
# Description: How many agents run simultaneously
# When to use:
#   Set to 1 for Sequential (run one at a time)
#   Set to Max Subagents for Parallel/Brainstorm (all at once)
#   Set to 2-3 for Consensus (throttle to manage resources)
#
# Impact:
#   Concurrency 1 = slower but lower resource use
#   Concurrency = Max Subagents = faster but higher resources

Max Steps Per Subagent: 10
# Value: 1 to 100 (practical: 5-20)
# Description: How many computational steps each agent can take
# When to use:
#   Simple tasks: 3-5 steps
#   Normal tasks: 5-10 steps
#   Complex analysis: 10-20 steps
#   Deep research: 15-30 steps
#
# Impact:
#   Lower = faster execution, simpler output
#   Higher = slower execution, more thoughtful output
#
# By pattern:
#   Sequential pipelines: 8-12 per stage
#   Parallel analysis: 5-10 independent work
#   Consensus voting: 6-8 for assessment
#   Brainstorm: 12-20 for iterative refinement

# AUTHORIZATION & APPROVAL GATES

Require Confirmation: false
# Value: true or false
# Description: Task must be manually approved before executing
# When to use:
#   true = for sensitive decisions (financial, approval workflows)
#   false = for automated tasks that don't need approval
#
# Example scenarios:
#   Approval required: Financial reviews, content publication, budget allocation
#   No approval needed: Data collection, analysis, routine reporting

AllowedActions: approve, reject, edit
# Value: Comma-separated list of actions
# Common options:
#   approve = accept output as-is
#   reject = decline and return to draft
#   edit = modify before approving
#   request-revision = send back for rework
#   approve-with-changes = accept with minor edits
#
# When to use: Only matters if Require Confirmation: true
# Typical combinations:
#   Financial: approve, reject
#   Content: approve, edit, request-revision
#   Creative: approve, approve-with-changes

MODEL: claude-opus-4-6
# Value: Model identifier
# Available models (as of Feb 2026):
#   claude-opus-4-6 = Latest, most capable (default if omitted)
#   claude-sonnet-4 = Balanced speed/quality
#   claude-haiku-4 = Fast, for simple tasks
#
# When to override:
#   Creative work: Use Opus
#   Simple automation: Use Haiku
#   Balanced tasks: Use Sonnet (default)
#
# Impact: Higher capability models = slower, more costly
#         Older models = faster, cheaper but less capable

# TOKEN & RESOURCE LIMITS

Max Tokens: 100000
# Value: Number of tokens available
# Description: Maximum tokens agent(s) can use
# When to use:
#   Simple tasks: 50000
#   Normal analysis: 100000
#   Content creation: 150000-300000
#   Deep research: 200000-500000
#
# Impact:
#   Higher = more detailed analysis possible
#   Lower = faster execution, lower cost

# SKILLS & INTEGRATIONS

Skills:
  - google-workspace
  - searx-search
  - document-generation
# Value: List of available skills/tools
# Description: Which integrations this task can use
# When to use: Add skills for features needed
#
# Common skills:
#   google-workspace = Calendar, Gmail, Drive access
#   searx-search = Web search and content fetching
#   document-generation = Create formatted documents
#   slack-integration = Slack channel access
#   plagiarism-checker = Content uniqueness checking
#   youtube = YouTube data and transcripts
#
# Omit this field if no special integrations needed

# TASK DEPENDENCIES

Depends On: null
# Value: Task ID(s) of blocking tasks, or null
# Description: Other tasks that must complete first
# When to use: For sequential task workflows
# Example: task-2 depends on task-1 completing first
# Format: Single task or list: [task-1, task-3]
# Omit if no dependencies

Blocks: null
# Value: Task ID(s) waiting on this one, or null
# Description: Other tasks waiting for this to complete
# When to use: For dependency tracking
# Format: Single task or list: [task-4, task-5]
# Omit if no blocking

# OUTPUT & DELIVERABLES

Deliverables: briefing-report.txt, calendar-summary.md
# Value: Comma-separated file names OR null
# Description: What output files are created
# When to use: When task produces files to save
# Naming: Use descriptive names with file extensions
#
# Where files save:
#   Default: Task output directory
#   Can customize: In task config
#
# Access: Can reference in other tasks
# Multiple: Comma-separated list for multiple outputs

# DOCUMENTATION & NOTES

Notes: |
  This is a multi-line note field using YAML literal block.
  Use this to document:
  - Design decisions and why
  - Lessons learned from past runs
  - Known issues or limitations
  - Future improvements to consider
  - Team context or background

  Example:
  - First run took 15 minutes longer than expected
  - Email integration sometimes slow (API rate limits)
  - Consider reducing agent count next time
  - Need to add weather API for location-based insights

---

## Field Combinations by Use Case

### Simple One-Off Task
```yaml
Status: pending
Priority: 3
Agent: research-analyst
Description: Research competitor pricing
# That's it! Minimal configuration
```

### Recurring Daily Task
```yaml
Status: pending
Priority: 1
Agent: briefing-compiler
Schedule: daily 7:00 AM
Last Run: 2026-02-10T07:00:00Z
Catch Up: true
```

### Approval Gate Workflow
```yaml
Status: pending
Priority: 1
Agent: content-reviewer
Require Confirmation: true
AllowedActions: approve, edit, request-revision
```

### Multi-Agent Sequential
```yaml
Status: pending
Agent: orchestrator
Pattern: Sequential
Max Subagents: 3
Max Concurrency: 1
Max Steps Per Subagent: 8
```

### Multi-Agent Parallel Analysis
```yaml
Status: pending
Agent: synthesizer
Pattern: Parallel
Max Subagents: 4
Max Concurrency: 4
Max Steps Per Subagent: 6
```

### Consensus Decision
```yaml
Status: pending
Agent: vote-coordinator
Pattern: Consensus
Max Subagents: 3  # Odd number important!
Max Concurrency: 3
Max Steps Per Subagent: 8
```

### Creative Brainstorm
```yaml
Status: pending
Agent: creative-director
Pattern: Brainstorm
Max Subagents: 6
Max Concurrency: 6
Max Steps Per Subagent: 15
Max Tokens: 200000
```

### Complex Production Task
```yaml
Status: pending
Priority: 1
Agent: project-orchestrator
Pattern: Sequential
Max Subagents: 4
Max Concurrency: 1
Max Steps Per Subagent: 12
Max Tokens: 250000
Schedule: weekly Friday 14:00
Require Confirmation: true
AllowedActions: approve, request-revision
Skills:
  - searx-search
  - document-generation
Deliverables: analysis-report.md, recommendations.txt
Model: claude-opus-4-6
Notes: |
  Production task for weekly competitive analysis.
  Feeds into strategy meetings on Friday at 3 PM.
```

---

## Parameter Interaction Guide

### When Max Subagents = 1 (Single Agent)
- Max Concurrency: Ignored (always 1)
- Pattern: Ignored (N/A)
- Max Steps Per Subagent: Controls depth
- Require Confirmation: Can be true/false

### When Max Subagents > 1 (Multi-Agent)
- Pattern: MUST be specified
- Max Concurrency: MUST be specified
- Sequential: Set Max Concurrency = 1
- Parallel/Brainstorm: Set Max Concurrency = Max Subagents
- Consensus: Set Max Subagents to odd number (3, 5, 7)

### When Using Schedule
- Catch Up: Set to true if can't afford to miss runs
- Last Run: Updated automatically by system
- Status: Keep as "pending" for recurring
- Priority: Higher for critical recurring tasks

### When Using Require Confirmation
- AllowedActions: Specify which actions available
- Model: May want higher capability for complex decisions
- Max Steps Per Subagent: Higher for thorough assessment
- Schedule: Usually not set (ad-hoc approval decisions)

---

## Common Field Mistakes

Mistake 1: Max Concurrency > 1 with Sequential
```yaml
WRONG:
Pattern: Sequential
Max Concurrency: 3
# This breaks sequential ordering!

RIGHT:
Pattern: Sequential
Max Concurrency: 1
```

Mistake 2: Max Concurrency < Max Subagents with Parallel
```yaml
WRONG:
Pattern: Parallel
Max Subagents: 5
Max Concurrency: 2
# Agents queue instead of running parallel!

RIGHT:
Pattern: Parallel
Max Subagents: 5
Max Concurrency: 5
```

Mistake 3: Even number of agents for Consensus
```yaml
WRONG:
Pattern: Consensus
Max Subagents: 4
# Can result in 2-2 tie, no clear winner

RIGHT:
Pattern: Consensus
Max Subagents: 3
# Odd number prevents ties
```

Mistake 4: Require Confirmation without AllowedActions
```yaml
WRONG:
Require Confirmation: true
# What can approver do?

RIGHT:
Require Confirmation: true
AllowedActions: approve, reject, edit
```

Mistake 5: Schedule without Last Run
```yaml
WRONG:
Schedule: daily 9:00 AM
# System doesn't know if it has run today

RIGHT:
Schedule: daily 9:00 AM
Last Run: 2026-02-10T09:00:00Z
```

Mistake 6: Pattern without Concurrency
```yaml
WRONG:
Max Subagents: 3
Pattern: Parallel
# System doesn't know how to schedule agents

RIGHT:
Max Subagents: 3
Max Concurrency: 3
Pattern: Parallel
```

---

## Performance Tuning

### Slow Execution?
1. Reduce Max Steps Per Subagent (5 instead of 10)
2. Lower Max Tokens (100K instead of 200K)
3. Use faster Model (Haiku instead of Opus)
4. Switch to Parallel if possible (Sequential takes longer)

### Low Quality Output?
1. Increase Max Steps Per Subagent (10 instead of 5)
2. Increase Max Tokens (200K instead of 100K)
3. Use more capable Model (Opus instead of Haiku)
4. Switch from Parallel to Sequential (more refinement)

### Resource Intensive?
1. Reduce Max Subagents (3 instead of 5)
2. Reduce Max Concurrency (2 instead of Max Subagents)
3. Reduce Max Tokens
4. Use more frequent smaller tasks vs one large task

### High Cost?
1. Use lower-capability Model (Haiku)
2. Reduce Max Tokens
3. Reduce frequency (daily -> weekly)
4. Simplify Pattern (Sequential usually cheaper than Brainstorm)

---

## Status Transitions

```
Normal Workflow:
pending -> in_progress -> completed

Alternative Paths:
pending -> paused -> pending (temporary hold)
pending -> paused -> completed (resume later)
completed (terminal state, can re-trigger)

Recurring Tasks:
pending -> in_progress -> completed -> pending (automatic)
```

---

## Real-World Examples

### Example 1: Daily Email Summary
```yaml
Status: pending
Priority: 2
Agent: email-summarizer
Schedule: daily 9:00 AM
Catch Up: true
Max Subagents: 1
Deliverables: email-summary.txt
```

### Example 2: Weekly Team Status Consensus
```yaml
Status: pending
Priority: 1
Agent: team-coordinator
Pattern: Consensus
Max Subagents: 3  # PM, Tech Lead, Stakeholder
Max Concurrency: 3
Max Steps Per Subagent: 8
Schedule: weekly Friday 15:00
Deliverables: status-consensus.md
```

### Example 3: Content Brainstorm with Approval
```yaml
Status: pending
Priority: 2
Agent: creative-director
Pattern: Brainstorm
Max Subagents: 5
Max Concurrency: 5
Max Steps Per Subagent: 15
Max Tokens: 200000
Require Confirmation: true
AllowedActions: approve, approve-with-changes, request-revision
Skills:
  - searx-search
  - document-generation
Deliverables: content-outline.md, multiple-approaches.txt
```

### Example 4: Research Pipeline
```yaml
Status: pending
Priority: 1
Agent: research-lead
Pattern: Sequential
Max Subagents: 3
Max Concurrency: 1
Max Steps Per Subagent: 10
Max Tokens: 150000
Schedule: weekly Monday 08:00
Catch Up: true
Deliverables: research-report.md, sources.txt, analysis.md
Model: claude-opus-4-6
Skills:
  - searx-search
Notes: |
  Multi-stage research pipeline:
  Stage 1: Gather sources and information
  Stage 2: Analyze and synthesize findings
  Stage 3: Create formatted report with citations
```

---

## Parameter Glossary

| Field | Type | Default | Required |
|-------|------|---------|----------|
| Status | String | pending | Yes |
| Priority | Number (1-5) | 3 | Yes |
| Agent | String | N/A | Yes |
| Schedule | String/Cron | N/A | No |
| Last Run | ISO8601 | null | No |
| Catch Up | Boolean | false | No |
| Pattern | String | N/A | If Max Subagents > 1 |
| Max Subagents | Number | 1 | No |
| Max Concurrency | Number | 1 | If Max Subagents > 1 |
| Max Steps | Number | 5 | No |
| Max Tokens | Number | 100000 | No |
| Require Confirmation | Boolean | false | No |
| AllowedActions | List | N/A | If Require Confirmation |
| Model | String | claude-opus-4-6 | No |
| Skills | List | empty | No |
| Depends On | String/List | null | No |
| Blocks | String/List | null | No |
| Deliverables | String | null | No |
| Notes | Text | null | No |

---

## This File Is Educational Reference Only

This document demonstrates ALL possible parameters and combinations.
Your actual tasks will use only the parameters you need.

Most tasks use just:
- Status
- Priority
- Agent
- Description

The rest are optional for advanced features.

Start simple, add complexity only when needed.
