# Task System Examples

Comprehensive examples demonstrating the task system's capabilities across different domains, coordination patterns, and parameter combinations.

## Quick Start

1. Choose an example that matches your use case
2. Copy the task file from its category folder
3. Paste it into `TASKS/` directory
4. Run it with the task system

## Examples by Category

### Personal Life
Recurring tasks and wellness tracking across daily, weekly, and health-focused scenarios.

- **[1-daily-briefing-compiler.md](Personal/1-daily-briefing-compiler.md)** - Morning briefing with single agent
- **[2-weekly-financial-review.md](Personal/2-weekly-financial-review.md)** - Financial tracking with confirmation gate
- **[3-health-tracking-multiagent.md](Personal/3-health-tracking-multiagent.md)** - Parallel agents for health synthesis

### Work Tasks
Professional workflows with multiple agents and coordination patterns.

- **[4-project-status-consensus.md](Work/4-project-status-consensus.md)** - Consensus voting on project health
- **[5-meeting-prep-sequential.md](Work/5-meeting-prep-sequential.md)** - Sequential dependency chain for meeting prep
- **[6-content-research-brainstorm.md](Work/6-content-research-brainstorm.md)** - Brainstorm pattern for creative research

### Content & Creative
Content creation workflows with refinement and approval gates.

- **[7-article-drafting-sequential.md](Content/7-article-drafting-sequential.md)** - Multi-stage article production pipeline
- **[8-video-script-brainstorm.md](Content/8-video-script-brainstorm.md)** - Creative script development with feedback loops

### Master Examples
Reference implementations and comprehensive documentation.

- **[MASTER-A-Realistic-Runnable.md](Masters/MASTER-A-Realistic-Runnable.md)** - Real-world executable example with multiple features
- **[MASTER-B-Educational-Reference.md](Masters/MASTER-B-Educational-Reference.md)** - Complete parameter documentation and patterns

## Understanding Patterns

### Single Agent
**Best for:** Simple, independent tasks that don't require collaboration

Example: Daily briefing, where one agent gathers and compiles information

```
Task -> [Agent] -> Output
```

### Sequential (Chaining)
**Best for:** Tasks where output of one stage feeds into the next

Example: Article drafting where draft -> research -> fact-check -> polish

```
Task -> [Agent 1] -> [Agent 2] -> [Agent 3] -> Output
```

**Key Parameters:**
- `Max Steps Per Subagent`: How many steps each agent can take
- `Depends On`: Track dependencies between agents (optional)

### Parallel (Concurrent)
**Best for:** Independent analyses that need concurrent execution

Example: Health tracking with fitness, nutrition, sleep analyzed simultaneously

```
Task -> [Agent 1] ---|
        [Agent 2] --- [Synthesizer] -> Output
        [Agent 3] ---|
```

**Key Parameters:**
- `Max Subagents`: Number of concurrent agents (3-5 typical)
- `Max Concurrency`: Should match Max Subagents for true parallelism

### Consensus (Voting)
**Best for:** Decisions requiring multiple independent perspectives and agreement

Example: Project health status voted on by PM, tech lead, and stakeholder

```
Task -> [Agent 1] ----|
        [Agent 2] --- [Vote/Consensus] -> Output
        [Agent 3] ----|
```

**Key Parameters:**
- `Max Subagents`: Number of agents voting (3 minimum)
- `Pattern`: Set to "Consensus"

### Brainstorm (Collaborative)
**Best for:** Creative ideation with multiple perspectives and refinement

Example: Blog outline developed collaboratively by research, strategy, and creative agents

```
Task -> [Agent 1] -|
        [Agent 2] -+- [Collaboration] -> Output
        [Agent 3] -|
```

**Key Parameters:**
- `Max Subagents`: 5-10 for brainstorm sessions
- `Pattern`: Set to "Brainstorm"

## Common Parameter Patterns

### Recurring Tasks
```yaml
Status: pending
Schedule: daily 7:00 AM
Last Run: 2026-02-10T07:00:00Z
Catch Up: true
```

### Approval Gates
```yaml
Require Confirmation: true
AllowedActions: edit, approve, reject
```

### Multi-Agent Coordination
```yaml
Max Subagents: 3
Max Concurrency: 3
Max Steps Per Subagent: 10
Pattern: Sequential
```

### Advanced Configuration
```yaml
Model: claude-opus-4-6
Max Tokens: 300000
Skills:
  - searx-search
  - document-generation
  - plagiarism-checker
```

## When to Use Each Example

| Task Type | Best Example | Pattern |
|-----------|--------------|---------|
| Daily routine compilation | #1 | Single Agent |
| Weekly review with confirmation | #2 | Single Agent + Gate |
| Health/wellness tracking | #3 | Parallel |
| Team decision making | #4 | Consensus |
| Step-by-step workflow | #5 | Sequential |
| Collaborative brainstorming | #6 | Brainstorm |
| Long-form content creation | #7 | Sequential |
| Creative approval workflow | #8 | Brainstorm + Gate |

## Implementation Tips

### Start Simple
Begin with examples 1-2 to understand basic task structure, then progress to multi-agent patterns.

### Copy & Customize
All examples are designed to be copied directly:
1. Copy the file content
2. Change task name and description
3. Update agent/skill names to match your setup
4. Adjust schedules and parameters for your use case

### Test Before Scheduling
For recurring tasks, run once manually before enabling schedule to verify behavior.

### Monitor First Run
Check logs from first execution to understand actual timing and output quality before making final parameter adjustments.

## File Format

All examples use YAML-frontmatter markdown format:

```markdown
---
Status: pending
Priority: 1
Agent: agent-name
# ... more fields
---

## Description

Task description and context here.

## Expected Output

What this task should produce.
```

See MASTER-B-Educational-Reference.md for complete field documentation.

## Parameter Quick Reference

- `Status`: pending, in_progress, completed, paused
- `Priority`: 1 (highest) to 5 (lowest)
- `Schedule`: cron expression or natural language (daily 7:00 AM)
- `Require Confirmation`: true/false - gates task execution
- `Max Subagents`: 1-10 - number of parallel agents
- `Max Concurrency`: matches Max Subagents for parallelism
- `Max Steps Per Subagent`: limit agent computation depth
- `Pattern`: Sequential, Parallel, Consensus, Brainstorm
- `Model`: override default model for this task

## Troubleshooting

### Task Not Running
- Check Status is "pending" or "in_progress"
- Verify agent name exists in AGENTS/
- Check schedule syntax if using cron

### Agents Not Executing
- Ensure Max Subagents > 1 for multi-agent tasks
- Set Max Concurrency equal to Max Subagents
- Verify Pattern matches coordination style

### Low Output Quality
- Increase Max Tokens for content work
- Add clearer instructions in Description
- Check agent specialization matches task

## Next Steps

1. Read [PATTERNS.md](PATTERNS.md) for deeper understanding of coordination patterns
2. Review [MASTER-B-Educational-Reference.md](Masters/MASTER-B-Educational-Reference.md) for all available parameters
3. Start with single-agent examples (1-2) then progress to multi-agent (3-8)
4. Check [MASTER-A-Realistic-Runnable.md](Masters/MASTER-A-Realistic-Runnable.md) for a real-world implementation pattern
