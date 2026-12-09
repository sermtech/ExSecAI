---
Status: pending
Priority: Medium
Agent: research-analyst
Multi Agent: true
Collaboration: parallel
Max Subagents: 4
Max Steps Per Subagent: 15
Deliverables: market-data-report.md
Notes: Parallel pattern - all agents run simultaneously on independent data sources, results synthesized at end.
---

## Parallel Market Data Collection

### Description

Collect and analyze market data from four independent sources simultaneously.
Each agent focuses on one source and produces a structured summary.
Results are synthesized into a single consolidated report.

**Sources analyzed in parallel:**
1. Agent 1: Competitor pricing data (web research)
2. Agent 2: Industry news and trends (RSS/news feeds)
3. Agent 3: Customer review sentiment (review platforms)
4. Agent 4: Social media signals (Twitter/LinkedIn mentions)

**Output:** Consolidated `market-data-report.md` with sections from each agent.

### Why Parallel Pattern?

Each data source is fully independent - no agent needs another's output to proceed.
Running in parallel reduces total time to a fraction of sequential execution.
Use parallel when:
- Tasks have no dependencies on each other
- Speed matters (time-sensitive analysis)
- Multiple independent data points feed one synthesis

### Visual Flow

```
Task: Market Data Collection
  |
  +----> [Agent 1: Competitor Pricing]   -> pricing-summary.md  --|
  |                                                               |
  +----> [Agent 2: Industry News]        -> news-summary.md     --|
  |                                                               +--> [Synthesize] -> market-data-report.md
  +----> [Agent 3: Review Sentiment]     -> sentiment-summary.md--|
  |                                                               |
  +----> [Agent 4: Social Signals]       -> social-summary.md   --|
         (all run at the same time)
```

### Output Format

Each agent writes its own section:

```
## Competitor Pricing (Agent 1)

| Competitor | Entry Plan | Pro Plan | Enterprise |
|------------|-----------|---------|-----------|
| Acme Corp  | $29/mo    | $99/mo  | Custom    |
| BetaTech   | Free      | $49/mo  | $299/mo   |

Key finding: We are priced 15% above median. Discount tier missing.

---

## Industry News (Agent 2)

Top 3 stories this week:
1. New regulation affecting SaaS data storage (impact: medium)
2. Competitor X raised Series B ($40M) - accelerating roadmap
3. Industry analyst report: segment growing at 22% YoY

---

## Customer Sentiment (Agent 3)

Sentiment score: 4.1 / 5 (based on 847 reviews, last 30 days)

Positive themes: ease of use (68%), support quality (54%)
Negative themes: pricing (31%), missing features (24%)

---

## Social Signals (Agent 4)

Mentions last 7 days: 342 (up 18% WoW)
Sentiment: 71% positive, 19% neutral, 10% negative

Trending topics: "integration", "API", "pricing"
Top influencer mention: @TechAnalyst (42K followers) - positive

---

## Synthesis

Overall market position: COMPETITIVE with pressure on pricing.
Recommended action: Introduce entry-tier discount or freemium option.
```

### Parameter Explanation

- **Multi Agent: true** - Enables multi-agent orchestration
- **Collaboration: parallel** - All agents execute simultaneously
- **Max Subagents: 4** - One per data source
- **Max Steps Per Subagent: 15** - Enough for web research per source

### Customization

1. Add or remove agents to match available data sources
2. Increase Max Steps Per Subagent for deeper research per source
3. Add a dedicated synthesizer agent (5th agent) for complex merges
4. Schedule weekly/daily for recurring market monitoring

### Checklist

- [ ] Four agents configured with distinct data source assignments
- [ ] Each agent writes to its own output section
- [ ] Synthesis section combines all findings
- [ ] Report saved as market-data-report.md
- [ ] Schedule set if recurring monitoring needed
