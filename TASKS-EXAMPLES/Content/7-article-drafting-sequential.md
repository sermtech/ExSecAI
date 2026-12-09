---
Status: pending
Priority: 2
Agent: content-director
Pattern: Sequential
Max Subagents: 4
Max Concurrency: 1
Max Steps Per Subagent: 12
Max Tokens: 300000
Deliverables: article-draft.md, research-notes.txt, fact-check-report.md, final-article.md
Notes: Complex sequential pipeline for long-form content. Four-stage process from outline to polished final article.
---

## Article Drafting with Multi-Stage Review Pipeline

### Description
Four-stage sequential pipeline for producing high-quality, fact-checked articles. Outline -> Research -> Fact-Check -> Polish. Each stage refines and validates previous work, resulting in publication-ready article.

**Pipeline stages:**
1. Draft Stage: Write article from outline
2. Research Stage: Validate claims and gather supporting evidence
3. Fact-Check Stage: Verify accuracy and citations
4. Polish Stage: Final editing, formatting, SEO optimization

**Run Time:** Can be run manually for one-off articles
**Execution Model:** Sequential (each stage depends on previous)

### Why Sequential Pattern for Content?

**Sequential refinement** is essential because:
- Draft needs outline/research direction
- Fact-checking needs draft text to verify
- Polish needs fact-checked content (accurate before styling)
- Each stage incrementally improves quality
- Prevents feedback loops in final article
- Clear error detection at each stage

### Visual Flow

```
Article Assignment
  |
  v
[Stage 1: Draft]
  (write from outline/brief)
  |
  | (output: rough draft)
  v
[Stage 2: Research]
  (validate claims, gather sources)
  |
  | (output: annotated draft with sources)
  v
[Stage 3: Fact-Check]
  (verify accuracy, check citations)
  |
  | (output: fact-check report)
  v
[Stage 4: Polish]
  (final edit, formatting, SEO)
  |
  v
Publication-Ready Article
```

### Output Format

**Input: Article Brief**

```
ARTICLE ASSIGNMENT

Topic: "The Future of Renewable Energy in 2026"
Target Audience: Business leaders, tech investors
Tone: Authoritative but accessible
Word Count: 3,500
Reading Level: 8th grade equivalent
Keywords to include: renewable energy, clean tech, solar, wind, battery storage

Key Points to Cover:
1. Current state of renewable energy (% of global grid)
2. Cost trends (solar/wind vs fossil fuels)
3. Technology breakthroughs in 2025-2026
4. Investment trends and funding
5. Regulatory landscape
6. Adoption barriers and solutions
7. Market forecast for next 5 years

Research Sources:
- Industry reports (IRENA, IEA)
- Company announcements (Tesla, NextEra, Brookfield)
- Recent news (last 3 months)
- Expert interviews (if available)
```

**Stage 1 Output - Draft:**

```
THE FUTURE OF RENEWABLE ENERGY IN 2026

Introduction
The global energy landscape is undergoing a fundamental transformation.
Renewable energy sources are becoming cost-competitive with fossil fuels,
driving unprecedented investment and adoption. This article explores...

[Full draft article approximately 3,500 words covering all key points]

...In conclusion, the evidence is clear: renewable energy will dominate
global energy markets by 2030. The question is not whether this transition
will happen, but how quickly companies and investors can capitalize on it.

[Draft Notes - areas needing research/verification]
- Need specific % of global grid (said "significant" - get exact number)
- Cost comparison numbers need current 2026 data
- Tesla/NextEra financial performance stats need verification
- Regulatory timeline claims need source citations
```

**Stage 2 Output - Research Completed:**

```
RESEARCH VALIDATION & SOURCES

Verified Facts & Corrections:

1. Global Renewable Percentage
   CLAIM IN DRAFT: "renewables are now XX% of global energy"
   RESEARCH FINDING: 30% in 2025 (IEA Global Energy Review)
   SOURCE: IEA.org/reports/global-energy-review-2026
   CORRECTION: Update percentage, add citation

2. Cost Trends (Solar)
   CLAIM IN DRAFT: "solar costs have dropped 90% since 2010"
   RESEARCH FINDING: 89% cost reduction 2010-2025 (IRENA data)
   SOURCE: IRENA Renewable Energy Cost Database
   VERIFICATION: Claim is accurate, cite IRENA

3. Cost Trends (Wind)
   CLAIM IN DRAFT: "wind is now cheaper than coal in many regions"
   RESEARCH FINDING: True in 85% of global markets (BNEF report)
   SOURCE: BloombergNEF Clean Energy Investment Report 2026
   VERIFICATION: Accurate, add that it's "in most regions"

4. Battery Technology
   CLAIM IN DRAFT: "battery costs declining, enabling grid storage"
   RESEARCH FINDING: 70% reduction since 2015, $100/kWh target achieved 2024
   SOURCE: MIT Energy Initiative Battery Report
   VERIFICATION: Accurate, add specific cost data

5. Investment Trends
   CLAIM IN DRAFT: "$XXX billion invested in renewables in 2025"
   RESEARCH FINDING: $495 billion globally in 2025 (IEA tracking)
   SOURCE: IEA Renewables Investment Database
   VERIFICATION: Use this exact figure with source

Additional Research Gaps Identified:

Topic: China's renewable capacity expansion
- Current draft: Mentions China briefly
- Finding: China added 260 GW in 2025 (world record)
- Action: Add new paragraph on Chinese market dominance
- Source: China National Energy Administration

Topic: Grid reliability concerns
- Current draft: Doesn't address reliability questions
- Finding: Multiple studies show grid can handle 50%+ renewable penetration
- Action: Add section addressing common concerns
- Source: NREL Grid Reliability Study

Topic: Emerging technology (fusion, advanced geothermal)
- Current draft: Limited mention
- Finding: New tech attracting significant investment
- Action: Add subsection on next-generation options
- Source: Recent announcements (Commonwealth Fusion, TAE Technologies)

Sources Added:
- IEA Global Energy Review 2026 (official stats)
- IRENA Renewable Cost Database (cost trends)
- BloombergNEF Reports (investment data)
- MIT Energy Initiative (battery research)
- NREL Grid Studies (reliability)
- Company announcements (Tesla, Brookfield renewable capacity)
```

**Stage 3 Output - Fact-Check Report:**

```
FACT-CHECK VERIFICATION REPORT

Article: "The Future of Renewable Energy in 2026"
Checked By: Fact-Check Agent
Date: 2026-02-10
Result: READY FOR PUBLICATION (with minor corrections)

ACCURACY ASSESSMENT:

Green (Verified, accurate):
- Global renewable percentage (30%)
- Solar cost reduction (89% since 2010)
- Wind cost competitive with coal
- Battery cost achievements
- Investment figures (cite BNEF)
- Company performance (Tesla quarterly results verified)
- Regulatory timeline (accurate as of Feb 2026)

Yellow (Accurate but needs citation):
- "Future growth forecast 2030" - cite IEA projections
- "Adoption barrier: grid infrastructure" - verify with NREL study
- "Investor interest increasing" - verify with VC funding data

Red (Needs correction/removal):
- One claim about "X% efficiency improvement" - only 2% improvement verified, claim said 5%
- One outdated statistic (2024 data instead of 2025)

CITATION COMPLETENESS:
- 23 claims made
- 21 have proper citations
- 2 need citations added

QUOTE ACCURACY:
- 4 direct quotes verified
- All accurate to source
- All quotes have source attribution

BIAS CHECK:
- Tone: Balanced (covers concerns about renewables too)
- Language: Neutral/factual (no inflammatory language)
- Sources: Diverse (government, industry, academic)

FINAL VERDICT: READY TO PUBLISH

Corrections Required:
1. Update line 47: "X%" should be "2%" efficiency claim
2. Update line 82: Change 2024 statistic to 2025 equivalent
3. Add citation for grid infrastructure claims (page 2)
4. Add hyperlinks to IRENA, IEA, NREL reports

Estimated correction time: 15 minutes
```

**Stage 4 Output - Polish & Final Article:**

```
THE FUTURE OF RENEWABLE ENERGY IN 2026
How Clean Energy Became the Global Economy's Best Investment

Introduction
The global energy landscape is undergoing a fundamental transformation.
Renewable energy sources are now cost-competitive with fossil fuels across
85% of global markets, driving unprecedented investment and adoption patterns.
This article explores the current state, recent breakthroughs, and the
economic forces reshaping our energy future.

[Article continues with all corrections applied, citations complete,
SEO optimizations integrated, formatting finalized]

...

In conclusion, the data is unambiguous: renewable energy will dominate global
energy markets by 2030. The transition is no longer a question of "if" but "how
quickly" companies and investors can capitalize on this shift. Those who act
decisively will lead the next decade of economic growth.

ABOUT THE AUTHOR
[Author bio added]

SOURCES & FURTHER READING
1. IEA Global Energy Review 2026
2. IRENA Renewable Cost Database
3. BloombergNEF Investment Report 2026
4. MIT Energy Initiative Battery Study
5. NREL Grid Reliability Analysis
6. [Additional 8+ sources]

ARTICLE METADATA:
- Word count: 3,498 (target: 3,500)
- Reading level: Grade 8 (target: Grade 8)
- Keyword density "renewable energy": 2.3% (optimal)
- Internal links: 7 (to related articles)
- Estimated reading time: 12 minutes
- Headline: Optimized for SEO (includes "2026", "renewable energy")
- Meta description: Crafted for search results
```

### Parameter Explanation

- **Pattern: Sequential** - Stages execute in order
- **Max Subagents: 4** - Four stages (draft, research, check, polish)
- **Max Concurrency: 1** - Stages must run serially
- **Max Steps Per Subagent: 12** - Thorough work at each stage
- **Max Tokens: 300000** - Generous token budget for long-form content

### Stage Timing

For 3,500-word article:
- Stage 1 (Draft): 20-30 minutes
- Stage 2 (Research): 15-20 minutes
- Stage 3 (Fact-Check): 15-20 minutes
- Stage 4 (Polish): 10-15 minutes
- **Total: 60-85 minutes** (vs 3-4 hours manual)

### Customization

1. Adjust Max Tokens for shorter/longer articles
2. Add fifth stage (edit review) if needed
3. Modify research depth (Stage 2)
4. Add additional fact-checking sources
5. Change publishing platform (HTML, Markdown, etc)

### Skills Used

- Research/search (Stage 2)
- Fact-checking (Stage 3 - verify claims)
- Writing/editing (all stages)
- SEO optimization (Stage 4)
- Citation formatting (Stages 2-4)

### Next Steps

1. Configure four agents for each stage
2. Set up fact-checking database/sources
3. Create article brief with topic and requirements
4. Run first manual article through pipeline
5. Review quality at each stage
6. Adjust parameters based on results
7. Set up process for ongoing article production

### Quality Gates

Each stage includes quality checks:
- Draft: Completeness, clarity, structure
- Research: Source quality, coverage, accuracy
- Fact-Check: Zero tolerance for errors
- Polish: Formatting, SEO, readability

### Monitoring

Check logs to verify:
- All four stages completed in sequence
- Sources cited properly
- No fact-check failures
- Final output meets editorial standards

### Troubleshooting

- Stage 2 missing sources? Add more research databases
- Stage 3 finding too many errors? Improve Stage 1 instructions
- Stage 4 too slow? Reduce Max Tokens or complexity
- Quality inconsistent? Add more detail to stage instructions

---

## Implementation Checklist

- [ ] Four agents configured for each stage
- [ ] Fact-checking sources configured
- [ ] First full article pipeline completed
- [ ] All stages executed in sequence
- [ ] Quality gates passed (no errors in final)
- [ ] Output files generated correctly
- [ ] Article publication-ready after Stage 4
- [ ] Process time acceptable (60-85 minutes)
- [ ] Can be used for recurring article production
- [ ] Team trained on pipeline workflow
