# Multi-Agent Coordination Patterns

Deep dive into the four main patterns for coordinating multiple agents in task workflows.

## 1. Sequential Pattern

Agents execute one after another, with output of each feeding into the next.

### When to Use
- Multi-stage workflows with dependencies
- Pipeline processing where order matters
- Step-by-step refinement processes

### Key Parameters
- Max Subagents: 2+ for sequential
- Max Concurrency: Set to 1 (sequential)
- Max Steps Per Subagent: 5-10 typical

### Real Example: Meeting Prep
1. Agent 1 gathers agenda items
2. Agent 2 researches each topic
3. Agent 3 drafts meeting brief
4. Output synthesizes everything

---

## 2. Parallel Pattern

All agents execute simultaneously on independent analyses that get synthesized.

### When to Use
- Multiple independent perspectives on same problem
- Concurrent data collection from different sources
- Time-sensitive analyses that should run together

### Key Parameters
- Max Subagents: 3-5 (agents run simultaneously)
- Max Concurrency: Match Max Subagents
- Max Steps Per Subagent: 5-10

### Real Example: Health Tracking
1. Agent 1 analyzes fitness data
2. Agent 2 analyzes nutrition
3. Agent 3 analyzes sleep
4. All run at same time, synthesize into report

---

## 3. Consensus Pattern

Multiple agents independently assess and reach agreement through voting.

### When to Use
- Decisions requiring multiple perspectives
- Quality gates with team agreement
- Risk assessment from different angles

### Key Parameters
- Max Subagents: 3+ (minimum for consensus)
- Max Concurrency: Match Max Subagents
- Pattern: Consensus
- Max Steps Per Subagent: 5-8

### Real Example: Project Health Status
- Agent 1 (PM): Assesses timeline
- Agent 2 (Tech Lead): Assesses technical health
- Agent 3 (Stakeholder): Assesses business alignment
- Vote determines: GREEN, YELLOW, or RED status

---

## 4. Brainstorm Pattern

Agents collaborate iteratively to generate, refine, and improve ideas together.

### When to Use
- Creative ideation and exploration
- Collaborative problem-solving
- Market research with multiple angles
- Content strategy development

### Key Parameters
- Max Subagents: 5-10 (larger for brainstorms)
- Max Concurrency: Match Max Subagents
- Max Steps Per Subagent: 10-20 (iterative)

### Real Example: Blog Content Strategy
- Agent 1 (Research): Data-driven angle with trends
- Agent 2 (Strategy): Narrative structure and messaging
- Agent 3 (Creative): Visual approach and engagement
- Agents build on each other iteratively

---

## Pattern Comparison

| Aspect | Sequential | Parallel | Consensus | Brainstorm |
|--------|-----------|----------|-----------|-----------|
| Speed | Slowest | Fast | Medium | Slowest |
| Agent Count | 2-5 | 3-5 | 3+ | 5-10 |
| Dependencies | Strong | None | None | Light |
| Output Quality | High | Medium | High | Variable |
| Use Case | Pipelines | Analysis | Decisions | Creativity |

---

## Decision Tree

What's your goal?

- Refine output quality through stages? -> SEQUENTIAL
- Analyze from multiple angles simultaneously? -> PARALLEL
- Reach agreement on a decision? -> CONSENSUS
- Generate and explore creative ideas? -> BRAINSTORM
- Coordinator breaks down and delegates? -> HIERARCHICAL

---

## Quick Reference: Supervisor Fields

Use these exact fields in your task frontmatter to activate multi-agent mode:

```
Multi Agent: true
Collaboration: <pattern>
```

| Pattern | Collaboration value | One-line description | Example file |
|---------|-------------------|----------------------|-------------|
| Sequential | `sequential` | Agents chain in order; each feeds the next | Work/5-meeting-prep-sequential.md |
| Parallel | `parallel` | All agents run simultaneously; results merged | Work/9-parallel-data-processing.md |
| Hierarchical | `hierarchical` | Coordinator decomposes goal and directs specialists | Content/10-hierarchical-research.md |
| Consensus | `consensus` | Agents vote independently; majority decides | Work/4-project-status-consensus.md |
| Brainstorm | `brainstorm` | Agents generate ideas; synthesizer combines them | Content/8-video-script-brainstorm.md |

To disable multi-agent (even if task content contains trigger keywords):
```
Multi Agent: false
```
