---
Status: pending
Priority: High
Agent: research-analyst
Multi Agent: true
Collaboration: hierarchical
Max Subagents: 5
Max Steps Per Subagent: 20
Deliverables: research-report.md
Notes: Hierarchical pattern - coordinator agent breaks down the goal and directs specialist sub-agents.
---

## Hierarchical Research: AI in Healthcare

### Description

A coordinator agent decomposes the research goal into subtasks and assigns each to a
specialist agent. Specialists report results back; the coordinator synthesizes the final report.

**Coordinator role:** Break down "AI in Healthcare 2026" into subtasks, assign to specialists.

**Specialists:**
1. Clinical AI adoption (recent studies and hospital deployments)
2. Regulatory landscape (FDA, EU AI Act, approval pipelines)
3. Investment and market size (funding rounds, market data)
4. Patient outcomes data (efficacy studies, published results)

**Output:** `research-report.md` - comprehensive structured report.

### Why Hierarchical Pattern?

Use hierarchical when:
- The goal is too broad for one agent but has clear sub-domains
- A coordinator needs to adapt the plan based on intermediate results
- Sub-agents have specialized knowledge requirements
- You need a single coherent output, not parallel summaries

The coordinator is not just a router - it evaluates each specialist result
and can request follow-up or redirect focus before synthesizing.

### Visual Flow

```
Task: AI in Healthcare Research
  |
  v
[Coordinator Agent]
  | (decomposes goal, assigns subtasks)
  |
  +----> [Specialist 1: Clinical Adoption]   --> findings-clinical.md
  |
  +----> [Specialist 2: Regulatory]          --> findings-regulatory.md
  |
  +----> [Specialist 3: Investment/Market]   --> findings-market.md
  |
  +----> [Specialist 4: Patient Outcomes]    --> findings-outcomes.md
  |
  v
[Coordinator: Synthesize all findings]
  |
  v
research-report.md
```

### Output Format

The coordinator produces a structured report:

```
# AI in Healthcare: State of the Market 2026

Executive Summary:
AI adoption in healthcare accelerated in 2025-2026, driven by diagnostic imaging
and clinical decision support. Regulatory clarity from FDA is improving investment
confidence. ROI evidence is now strong enough for mainstream hospital adoption.

---

## 1. Clinical Adoption (Specialist 1 findings)

Top deployed use cases:
- Radiology AI (chest X-ray, CT) - 67% of major hospitals in US
- Sepsis prediction models - 41% of ICUs
- Surgical robotics AI assist - growing 38% YoY

Key finding: Adoption no longer experimental; ROI proven in radiology.

---

## 2. Regulatory Landscape (Specialist 2 findings)

FDA cleared 692 AI/ML medical devices as of Q1 2026 (up from 521 in 2024).
EU AI Act enforcement begins June 2026 - high-risk AI requires conformity assessment.

Key finding: US has faster approval track; EU compliance now a market entry barrier.

---

## 3. Investment and Market Size (Specialist 3 findings)

Global AI in healthcare market: $45B in 2025, projected $102B by 2030 (CAGR 17.8%).
Top funded areas: drug discovery ($8.2B), diagnostics ($6.1B), EHR optimization ($4.3B).

Key finding: Drug discovery is the highest-investment segment, diagnostics highest volume.

---

## 4. Patient Outcomes (Specialist 4 findings)

Key published studies 2024-2026:
- Google DeepMind diabetic retinopathy: 94.5% accuracy vs 91.5% specialists
- Sepsis AI (Epic): 18% reduction in mortality in RCT (NEJM 2025)
- AI colonoscopy assist: 13% increase in polyp detection (Lancet 2026)

Key finding: Outcomes evidence now robust; adoption risk is organizational, not clinical.

---

## Synthesis and Recommendations

1. Radiology and sepsis prediction have the strongest ROI evidence - prioritize there.
2. EU market entry requires 12-18 month regulatory preparation - begin now if targeting EU.
3. Drug discovery AI is the highest investment area but longest timeline to revenue.
4. Patient outcome data is now strong enough to use in hospital sales conversations.

Next research cycle: Focus on EHR integration patterns and workforce retraining costs.
```

### Parameter Explanation

- **Multi Agent: true** - Enables multi-agent orchestration
- **Collaboration: hierarchical** - Coordinator directs specialists
- **Max Subagents: 5** - 1 coordinator + 4 specialists
- **Max Steps Per Subagent: 20** - Coordinator needs more steps to decompose and synthesize

### Customization

1. Change the research domain in the Description to any topic
2. Adjust specialist count based on sub-domain count
3. Increase Max Steps Per Subagent for deeper specialist research
4. Add a second synthesis pass for very long reports

### Checklist

- [ ] Coordinator agent has clear decomposition instructions
- [ ] Each specialist has a clearly bounded subtopic
- [ ] Coordinator synthesizes into a single coherent document
- [ ] Output saved as research-report.md
- [ ] Report covers all four specialist domains
