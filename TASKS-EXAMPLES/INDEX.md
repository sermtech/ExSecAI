# Quick Reference Index

Navigate to what you need:

## Start Here
- **New to task system?** Read [README.md](README.md) first
- **Want to understand patterns?** Read [PATTERNS.md](PATTERNS.md)
- **Need all the details?** See [MASTER-B-Educational-Reference.md](Masters/MASTER-B-Educational-Reference.md)

## By Use Case

### Personal / Individual Tasks
| Task | Pattern | Frequency | Best For |
|------|---------|-----------|----------|
| [Daily Briefing](Personal/1-daily-briefing-compiler.md) | Single Agent | Daily 7 AM | Morning routine automation |
| [Financial Review](Personal/2-weekly-financial-review.md) | Single Agent + Gate | Weekly Monday | Budget tracking & approval |
| [Health Tracking](Personal/3-health-tracking-multiagent.md) | Parallel | Weekly Sunday | Integrated wellness analysis |

### Work / Team Tasks
| Task | Pattern | Frequency | Best For |
|------|---------|-----------|----------|
| [Project Status](Work/4-project-status-consensus.md) | Consensus Voting | Weekly Friday | Multi-perspective health check |
| [Meeting Prep](Work/5-meeting-prep-sequential.md) | Sequential | Before meetings | Automated meeting briefing |
| [Content Research](Work/6-content-research-brainstorm.md) | Brainstorm | Weekly Wednesday | Collaborative strategy sessions |

### Content / Creative Tasks
| Task | Pattern | Frequency | Best For |
|------|---------|-----------|----------|
| [Article Drafting](Content/7-article-drafting-sequential.md) | Sequential | On-demand | Long-form content production |
| [Video Scripts](Content/8-video-script-brainstorm.md) | Brainstorm + Gate | On-demand | Creative development with approval |

## By Pattern

### Single Agent (Simplest)
- [Daily Briefing](Personal/1-daily-briefing-compiler.md)
- [Financial Review](Personal/2-weekly-financial-review.md)

### Parallel (Concurrent)
- [Health Tracking](Personal/3-health-tracking-multiagent.md)

### Sequential (Chaining)
- [Meeting Prep](Work/5-meeting-prep-sequential.md)
- [Article Drafting](Content/7-article-drafting-sequential.md)

### Consensus (Voting)
- [Project Status](Work/4-project-status-consensus.md)

### Brainstorm (Collaborative)
- [Content Research](Work/6-content-research-brainstorm.md)
- [Video Scripts](Content/8-video-script-brainstorm.md)

## Master Examples

### Realistic, Runnable Example
[MASTER-A: Weekly Competitor Analysis](Masters/MASTER-A-Realistic-Runnable.md)
- Real-world task combining multiple features
- Sequential pattern with 3 stages
- Production-ready configuration
- Learn how to: schedule, structure complex tasks, use deliverables

### Complete Parameter Reference
[MASTER-B: Educational Reference](Masters/MASTER-B-Educational-Reference.md)
- ALL possible parameters documented
- Parameter interactions explained
- Common mistakes listed
- Field combinations by use case

## Learning Path

**First Time?** Follow this order:
1. [README.md](README.md) - Overview (5 min)
2. [Daily Briefing](Personal/1-daily-briefing-compiler.md) - Simplest example (5 min)
3. [Financial Review](Personal/2-weekly-financial-review.md) - Add approval gate (5 min)
4. [Health Tracking](Personal/3-health-tracking-multiagent.md) - Try parallel pattern (10 min)
5. [Project Status](Work/4-project-status-consensus.md) - Learn consensus voting (10 min)
6. [Meeting Prep](Work/5-meeting-prep-sequential.md) - Master sequential chaining (10 min)
7. [Content Research](Work/6-content-research-brainstorm.md) - Explore brainstorming (10 min)
8. [PATTERNS.md](PATTERNS.md) - Deep dive into patterns (15 min)
9. [MASTER-A](Masters/MASTER-A-Realistic-Runnable.md) - See complexity (15 min)
10. [MASTER-B](Masters/MASTER-B-Educational-Reference.md) - Reference all parameters (15 min)

**Total time:** 90 minutes to understand complete system

## Copy to TASKS/

To use any example:
1. Open the file
2. Copy entire content
3. Create new file in `TASKS/` directory
4. Paste content
5. Customize for your use case
6. Run!

All examples are copy-paste ready.

## Quick Reference: Key Parameters

```yaml
# Minimal (most tasks)
Status: pending
Priority: 1
Agent: agent-name

# Add scheduling
Schedule: daily 7:00 AM
Catch Up: true

# Add approval gate
Require Confirmation: true
AllowedActions: approve, reject, edit

# Add multi-agent
Pattern: Sequential  # or Parallel, Consensus, Brainstorm
Max Subagents: 3
Max Concurrency: 1   # Sequential: 1, Others: match Max Subagents
Max Steps Per Subagent: 10

# Add resources
Max Tokens: 150000
Model: claude-opus-4-6

# Add skills
Skills:
  - searx-search
  - document-generation

# Add outputs
Deliverables: report.md, summary.txt
```

## Patterns at a Glance

```
SEQUENTIAL (2-5 agents, Max Concurrency: 1)
  Draft -> Research -> Fact-Check -> Polish
  Use for: Pipelines, refinement, order matters

PARALLEL (3-5 agents, Max Concurrency: Max Subagents)
  Agent 1 -|
  Agent 2 -+-> Synthesize
  Agent 3 -|
  Use for: Multiple perspectives, independent analysis

CONSENSUS (3+ agents odd number, Max Concurrency: Max Subagents)
  Agent 1 -|
  Agent 2 -+-> Vote -> Decision
  Agent 3 -|
  Use for: Group decisions, agreements, risk assessment

BRAINSTORM (5+ agents, Max Concurrency: Max Subagents)
  Agents collaborate iteratively on creative ideas
  Use for: Innovation, strategy, creative ideation
```

## File Locations

- Examples: Copy from `tasks-examples/`
- Use them: Place in `TASKS/` directory
- Reference: Keep `tasks-examples/` for documentation

## Getting Help

- Pattern confused? -> [PATTERNS.md](PATTERNS.md)
- Parameter question? -> [MASTER-B](Masters/MASTER-B-Educational-Reference.md)
- Practical example? -> [MASTER-A](Masters/MASTER-A-Realistic-Runnable.md)
- Troubleshooting? -> [README.md](README.md#troubleshooting)
- Want to copy something? -> All examples ready to copy

---

**Ready to create your first task?** Choose an example above and get started!
