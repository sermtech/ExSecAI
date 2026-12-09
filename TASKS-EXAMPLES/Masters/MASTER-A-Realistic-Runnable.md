---
Status: pending
Priority: 1
Agent: research-coordinator
Pattern: Sequential
Max Subagents: 3
Max Concurrency: 1
Max Steps Per Subagent: 10
Schedule: weekly Friday 14:00
Last Run: null
Catch Up: true
Require Confirmation: false
Deliverables: competitor-analysis-report.md, market-insights.txt, strategic-recommendations.md
Notes: |
  Real-world example combining multiple features: scheduling, sequential agents,
  multiple deliverables, skills integration. Demonstrates realistic parameter
  combinations for production use. This task automates competitive intelligence
  gathering and analysis for strategic decision-making.
---

## Weekly Competitor Analysis & Synthesis

### Description

Automated competitive intelligence gathering and analysis with synthesis into actionable strategic insights. This task runs weekly to keep competitive landscape analysis current.

**What it does:**
1. Gathers latest information on 5 key competitors (product updates, pricing, announcements, customer sentiment)
2. Analyzes each competitor's strengths, weaknesses, strategic positioning
3. Synthesizes findings into strategic implications for your company

**Business Value:**
- Weekly competitive awareness without manual research
- Early identification of threats and opportunities
- Data-driven strategic planning inputs
- Reduction in research time from 4 hours to automated analysis

**Run Time:** Every Friday at 2:00 PM
**Expected Duration:** 40-60 minutes
**Output:** Three actionable reports

### Pipeline Design

```
Task: Weekly Competitor Analysis
  |
  v
[Stage 1: Intelligence Gathering]
  - Monitor competitor websites for changes
  - Track product announcements
  - Gather pricing updates
  - Scan news and social mentions
  Output: Raw competitive intelligence
  |
  v
[Stage 2: Analysis & Assessment]
  - Evaluate each competitor's positioning
  - Assess strengths vs weaknesses
  - Map strategic moves
  - Identify threats and opportunities
  Output: Structured competitive analysis
  |
  v
[Stage 3: Synthesis & Recommendations]
  - Connect findings to strategic implications
  - Identify emerging trends
  - Recommend strategic responses
  - Flag urgent issues
  Output: Executive brief with recommendations
```

### Stage 1: Intelligence Gathering

**Input Focus:**
- Competitor 1: TechCorp (market leader, 40% market share)
- Competitor 2: InnovateLabs (aggressive startup, 15% market share)
- Competitor 3: LegacyPlus (declining player, pivoting to enterprise)
- Competitor 4: GlobalScale (international expansion focused)
- Competitor 5: NicheFirst (specialized segment player)

**Data Sources:**
- Public websites and press releases
- Recent news and announcements
- Customer review platforms (G2, Trustpilot)
- LinkedIn updates (hiring, executive moves)
- Social mentions and sentiment
- SEC filings (if public)
- Industry reports and analyst notes

**Output Example:**

```
COMPETITIVE INTELLIGENCE - Week of Feb 10, 2026

TECHCORP:
- Released product v3.5 on Feb 8 (major update)
- 12 new features focused on automation
- Pricing: Increased enterprise tier by 8%
- Hiring: 23 open roles (aggressive expansion)
- Customer sentiment: Mixed (some complaints about price increase)
- News: Partnered with major cloud provider (expansion into data warehousing)

INNOVATELABS:
- Announced Series B funding ($25M)
- Focusing on AI/ML capabilities
- Pricing: New mid-market tier at competitive rates
- Customer wins: 3 announced customer migrations from competitors
- Sentiment: Very positive (seen as innovative)
- Moves: Heavy marketing push, expanded sales team

LEGACYPLUS:
- Struggling financially (layoffs announced)
- Shifting focus from SMB to enterprise
- Product updates slowing
- Pricing: Heavy discounting to retain customers
- Hiring freeze in place
- News: New CEO from enterprise software background

GLOBALSCALE:
- Expanding to 5 new markets (Asia, EMEA focus)
- Localization efforts for regulations
- Pricing: Regional pricing strategy
- Partnerships: Regional integrations
- Hiring: Looking for local teams

NICHEFIRST:
- Focused acquisition strategy (acquired 2 companies)
- Expanding feature depth in specialized area
- Loyal customer base, high satisfaction
- Premium pricing maintained
- Innovation pace: Steady
```

### Stage 2: Competitive Analysis

**Analysis Framework:**

For each competitor, analyze:
1. Positioning statement (market positioning)
2. Product strategy (direction, capabilities, gaps)
3. Pricing strategy (model, positioning, trends)
4. Market performance (share, growth, customer satisfaction)
5. Organizational health (hiring, financing, leadership)
6. Threat level (how much should we worry?)

**Output Example:**

```
COMPETITIVE ANALYSIS - ASSESSMENT PHASE

TECHCORP ANALYSIS:
Positioning: Market-leading comprehensive platform
Product Strategy:
  - Strength: Feature breadth, integration ecosystem
  - Weakness: Complex UI, steep learning curve
  - Opportunity: Automation features gaining traction
  - Threat: Price increase may alienate mid-market

Pricing: Premium positioning ($5K-50K annually)
  - Recent increase: 8% raise on enterprise tier
  - Reaction: Some churn, focus on price-justified value
  - Implication: Room for competitive offerings

Market Position: Strong but showing vulnerability
  - Market share: 40% (stable but not growing)
  - Sentiment: Declining (price increase frustration)
  - Growth: Slowing (maturity phase)
  - Retention: May be at risk if pricing not justified

Threat Level: MEDIUM-HIGH
  - Still dominant but vulnerability window opening
  - Price increase creates opportunity for alternatives
  - Our opportunity: Better UX + better value positioning

---

INNOVATELABS ANALYSIS:
Positioning: Innovative, AI-driven alternative
Product Strategy:
  - Strength: Modern tech stack, AI/ML innovation
  - Weakness: Shallow feature set for enterprise
  - Opportunity: Growing AI demand
  - Threat: Customer wins from TechCorp

Pricing: Competitive, targeting mid-market
  - New tier specifically for mid-market
  - Under-cutting TechCorp by 30-40%
  - Implication: Price competition intensifying

Market Position: Rising threat
  - Market share: 15% (growing rapidly)
  - Sentiment: Positive, seen as innovative
  - Growth: 80%+ YoY
  - Customer wins: Directly from competitors

Threat Level: HIGH
  - Fastest growing competitor
  - Taking market share
  - Strong funding means sustained push
  - Our opportunity: Enterprise needs beyond AI hype

---

[Similar analysis for LegacyPlus, GlobalScale, NicheFirst]

THREAT MATRIX:
1. InnovateLabs (High growth, taking share) - PRIMARY THREAT
2. TechCorp (Vulnerable to price backlash) - OPPORTUNITY
3. GlobalScale (Expanding internationally) - MONITORING
4. LegacyPlus (Declining, not threat) - LOW
5. NicheFirst (Focused niche) - IRRELEVANT
```

### Stage 3: Strategic Synthesis

**Key Findings:**

```
STRATEGIC ANALYSIS & RECOMMENDATIONS

MARKET SHIFTS IDENTIFIED:
1. Price/Value Pressure Increasing
   - TechCorp raising prices, losing some customers
   - InnovateLabs competing on value
   - Mid-market segment particularly price-sensitive
   Implication: Our value proposition must be clear

2. AI/ML Expectations Rising
   - Every competitor adding AI features
   - Customers expecting automation
   - Artificial intelligence not differentiator anymore
   Implication: Must have credible AI strategy (not checkbox feature)

3. Market Consolidation Underway
   - InnovateLabs raising capital for expansion
   - NicheFirst acquiring in niche
   - LegacyPlus struggling
   Implication: Acquisition risk or acquisition opportunity

STRATEGIC THREATS (Next 6 months):
1. InnovateLabs capturing mid-market customers
   - Risk: We lose share to their value positioning
   - Timeline: Active campaigns happening now
   - Response: Improve our mid-market offering

2. TechCorp losing some enterprise customers
   - Risk: But they retain most despite price increase
   - Timeline: Short-term churn opportunity
   - Response: Target their churned customers with migration offers

3. AI features becoming table-stakes
   - Risk: We fall behind if not competitive on AI
   - Timeline: By Q2 2026
   - Response: Accelerate AI product roadmap

STRATEGIC OPPORTUNITIES (Next 6 months):
1. TechCorp Price Increase Window
   - Opportunity: Target their price-sensitive customers
   - Timing: NOW (immediately after price increase)
   - Action: Launch competitive win campaign

2. Mid-Market Underserved
   - Opportunity: Simpler, cheaper solution for growing companies
   - Timing: Market shift happening now
   - Action: Define mid-market product tier

3. International Expansion (GlobalScale success)
   - Opportunity: They're investing heavily, proving market
   - Timing: 6-12 months
   - Action: Plan international strategy for 2027

RECOMMENDED ACTIONS:
Priority 1 (This week):
- Launch campaign targeting TechCorp customers unhappy with price increase
- Prepare competitive comparison (value focus)
- Budget: Existing team, ~40 hours marketing time

Priority 2 (This month):
- Define mid-market product offering (simpler, more affordable)
- Conduct pricing analysis vs InnovateLabs
- Product roadmap alignment (do we have answers for market shift?)

Priority 3 (This quarter):
- Accelerate AI/ML capabilities (not checkbox features)
- Plan competitive response to InnovateLabs growth
- International market research

EXECUTIVE SUMMARY:
The competitive landscape is shifting toward value and innovation.
InnovateLabs is the rising threat, TechCorp has vulnerability window.
We have 3-month window to capitalize on mid-market opportunity before
market consolidates further. Recommend immediate action on TechCorp
customer targeting and mid-market product definition.
```

### Why This Parameter Configuration?

- **Sequential Pattern:** Intelligence -> Analysis -> Synthesis requires this order
- **Max Subagents: 3:** Three stages of analysis
- **Max Concurrency: 1:** Must execute sequentially (later stages need previous output)
- **Max Steps Per Subagent: 10:** Enough for thorough research and analysis
- **Schedule: weekly Friday 14:00:** Provides current intelligence before strategic meetings
- **Catch Up: true:** If missed, catch up so always current
- **Multiple Deliverables:** Different reports for different audiences

### Real-World Variations

**For Daily Monitoring:**
```yaml
Schedule: daily 9:00 AM
Max Subagents: 2  # Lighter daily check
Max Steps Per Subagent: 5  # Quick updates only
```

**For Quarterly Deep Dive:**
```yaml
Pattern: Sequential
Max Subagents: 4  # Add deeper analysis stage
Max Steps Per Subagent: 15  # Exhaustive research
Max Tokens: 250000  # Room for detailed analysis
```

**For Consensus Competitive Threat Assessment:**
```yaml
Pattern: Consensus
Max Subagents: 3  # Product, Sales, Strategy teams assess independently
Max Concurrency: 3  # Vote on threat level
```

### Integration with Strategic Process

This task feeds into:
- Weekly strategy meetings (Friday 3 PM, one hour after task completion)
- Product roadmap planning (use for feature prioritization)
- Sales strategy (competitive positioning talking points)
- Marketing campaigns (competitive win campaigns)

### Metrics Tracked

- **Execution:** Completes every Friday by 3 PM (90% success rate)
- **Accuracy:** Competitor intelligence verified by sales team
- **Impact:** Number of strategic decisions influenced by report
- **Efficiency:** 45 minutes automated vs 4+ hours manual research

### Common Modifications

1. **Add Industry Trends Stage:**
   - Add 4th sequential stage for macro trend analysis
   - Would extend total time to 90 minutes

2. **Add Consensus on Threat Level:**
   - After synthesis, have sales/product/strategy vote on threat
   - Would transition to mixed pattern (Sequential + Consensus)

3. **Add Different Competitor Set:**
   - Customize competitor list for your market
   - Update search terms and focus areas

### Next Steps

1. Configure three analysis agents:
   - intelligence-gatherer (Stage 1)
   - analyst (Stage 2)
   - strategist (Stage 3)
2. Set up data sources and search integrations
3. Run first manual instance
4. Review output completeness and accuracy
5. Adjust search terms and focus areas
6. Enable weekly schedule
7. Integrate into strategy meeting workflow

### Troubleshooting

- Missing competitor information? Add more search sources/APIs
- Analysis too shallow? Increase Max Steps Per Subagent to 12
- Synthesis not actionable? Add clearer "what to do" instructions to Stage 3
- Running too long? Reduce competitor count or simplify searches

### Team Handoff

Assign responsibility:
- Product: Uses for roadmap planning
- Sales: Uses for competitive positioning
- Strategy: Presents findings to leadership
- Marketing: Uses for competitive campaigns

---

## Execution Checklist

- [ ] All three agents configured and tested
- [ ] Data sources and integrations connected
- [ ] First manual run completed successfully
- [ ] All three stages executed sequentially
- [ ] Output reports generated and stored
- [ ] Quality verified (accurate competitive intel)
- [ ] Schedule set for Friday 2:00 PM
- [ ] Team briefed on using reports
- [ ] Integration with strategic process defined
- [ ] Recurring competitive analysis now automated
