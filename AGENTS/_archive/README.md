# Agent Roles - Quick Reference

This directory contains composable agent roles that can be spawned to execute tasks autonomously or as subagents in multi-agent coordination patterns.

For detailed agent definitions, see individual .md files in this directory.

---

## Available Agent Roles

### Existing System Agents
| Agent | Role | Best For |
|-------|------|----------|
| **briefing-compiler** | Synthesizes information from multiple sources | Daily briefings, meeting prep, status reports |
| **calendar-analyst** | Analyzes schedule patterns and optimizations | Calendar audits, scheduling recommendations |
| **email-specialist** | Manages email drafting, triage, and responses | Email automation, message composition |
| **legal-reviewer** | Reviews documents for compliance and risk | Contracts, formal documents, policy review |
| **research-analyst** | Conducts research and synthesizes findings | Topic research, competitive analysis, reports |

### New Content & Writing Agents
| Agent | Role | Best For |
|-------|------|----------|
| **content-strategist** | SEO-aware audience-focused content planning | Defining content strategy, planning campaigns |
| **technical-writer** | Clear, structured documentation and tutorials | Writing guides, tutorials, documentation |
| **content-publisher** | Publishing workflow, SEO implementation | Getting content live and monitoring performance |

### New Social & Community Agents
| Agent | Role | Best For |
|-------|------|----------|
| **social-media-manager** | Platform-native engagement and trends | Creating social content, viral potential |
| **community-manager** | Member engagement and community building | Community management, forum moderation |

### New Visual & Design Agents
| Agent | Role | Best For |
|-------|------|----------|
| **graphic-designer** | Visual hierarchy, color theory, accessibility | Creating graphics, logos, visual branding |
| **presentation-designer** | Narrative, visual flow, storytelling | Creating presentations with impact |

### New Analytical Agents
| Agent | Role | Best For |
|-------|------|----------|
| **data-analyst** | Statistical analysis, visualization, insights | Analyzing data, identifying trends |
| **financial-analyst** | Financial modeling, valuation, risk assessment | Financial analysis and modeling |
| **fact-checker** | Evidence-based claim verification | Fact-checking and validation |

### New Business Agents
| Agent | Role | Best For |
|-------|------|----------|
| **product-manager** | User research, strategy, prioritization | Product decisions and roadmaps |
| **sales-specialist** | Qualification, relationships, pipeline | Sales strategy and customer approach |

---

## Coordination Patterns

Agents can work together in coordinated patterns:

- **Sequential:** Agent 1 -> Agent 2 -> Agent 3 (output feeds into next)
- **Parallel:** Agents 1, 2, 3 run simultaneously, results merged
- **Consensus:** Multiple agents evaluate same task, vote on outcome
- **Brainstorm:** Agents generate ideas, critique, refine iteratively

---

## New Specialized Agents (Content & Skills Library)

The following 12 new agents have been added to support the comprehensive skills library:

### Content Creation
- **content-strategist**: Defines audience, keywords, distribution channels for content
- **technical-writer**: Creates clear, structured content with examples
- **content-publisher**: Implements SEO, publishes content, monitors performance

### Social Media & Community
- **social-media-manager**: Creates platform-native, engaging content with trend awareness
- **community-manager**: Builds community, moderates discussions, engages members

### Visual Design
- **graphic-designer**: Creates visually compelling graphics with accessibility in mind
- **presentation-designer**: Designs presentations with narrative flow and impact

### Analytics & Analysis
- **data-analyst**: Analyzes data, creates visualizations, extracts insights
- **financial-analyst**: Builds financial models, performs valuations, assesses risk
- **fact-checker**: Verifies claims with evidence and multiple sources

### Business Strategy
- **product-manager**: Makes strategic product decisions with user focus
- **sales-specialist**: Develops sales strategies with relationship focus

Each agent has detailed decision framework, tone, and constraints in individual .md files.

---

## When to Use Each Agent

### briefing-compiler
- Daily briefings combining calendar, email, task status
- Meeting preparation with background research
- Status reports synthesizing multiple data sources

### calendar-analyst
- Optimize Owner's weekly schedule
- Identify scheduling patterns and inefficiencies
- Recommend focus time allocations
- Audit calendar for conflicts or overcommitment

### email-specialist
- Draft responses to incoming emails
- Categorize and triage inbox by priority
- Suggest follow-up actions from email content
- Compose professional outbound emails

### legal-reviewer
- Review contracts or agreements before signing
- Audit documents for compliance issues
- Flag policy violations or risk areas
- Suggest redlines for formal documents

### research-analyst
- Research competitive landscape or trends
- Synthesize findings on complex topics
- Create structured reports with sources
- Deep-dive investigations into specific areas

---

## Agent file frontmatter (optional)

An agent file may open with a `---` block. It is configuration, never prompt text:
the loader strips it before the body reaches a model.

```
---
harness: claude-code
model: claude-opus-5
---
# Agent: Example
```

- `harness:` -- `pi` (default) or `claude-code`. Omit it unless you mean it.
- `model:` -- omit to take that harness's own saved default: `default_model` for
  pi, `claude_code_default_model` for claude-code. An empty value means omitted.
- Precedence for the model: a task's `Model:` field beats the agent's, which beats
  the global default.

Where each harness is honoured today:

| Surface | Honours `harness:` |
|---------|--------------------|
| Chat (`set_agent`) | yes -- an empty chat is converted to that harness; a used one is left alone and a new chat on that harness takes the role. The app-wide default (`chat_backend`) is never changed |
| Supervisor (tasks) | no -- **throws** if it is not `pi` |
| Live Assist | no -- **throws** if it is not `pi` |

The two that throw build their session through the Pi SDK with no backend branch.
They refuse rather than run pi silently, because a downgrade nobody is told about
is indistinguishable from working.

## How to Use Agents

### In Tasks
Specify agent in task YAML:
```
Agent: briefing-compiler
```

### As Subagents
Supervisor spawns subagents automatically:
```
Max Subagents: 3
```

### In Coordination
Define multi-agent pattern:
```
Pattern: Parallel
Agents:
  - research-analyst
  - calendar-analyst
```

---

## Customization

Create new agent roles by:
1. Creating new .md file in AGENTS/
2. Define role, capabilities, constraints
3. Reference in task specifications or supervisor config

See existing .md files for template structure.

---

### New Agent Categories

**Content Pipeline**: content-strategist -> technical-writer -> content-publisher
- Perfect for end-to-end content creation workflows

**Social Media**: social-media-manager + community-manager
- Handles platform-native content and audience engagement

**Analysis & Reporting**: data-analyst + financial-analyst + presentation-designer
- Complete analytics and presentation workflow

**Product Development**: product-manager + technical-writer
- From strategy to documentation

---

**Related:**
- See MEMORY/SOUL.md for system identity and operating principles
- See MEMORY/skill-registry.json for 20-skill library registry
- See ../README.md for task format and multi-agent coordination
- See ../scripts/supervisor.js for agent execution engine
- See SKILLS/ directory for companion skills and CLI tools
