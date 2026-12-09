---
Status: pending
Priority: 2
Agent: research-analyst
Max Subagents: 1
Max Steps Per Subagent: 6
Deliverables: thinker-profile.md
Notes: Fabric-pattern recipe (capture_thinkers_work) adapted for ExSecAI (MIT). Summarizes a thinker's core ideas, key works, best quotes, and how to apply their thinking.
---

## Capture Thinker's Work

### Description
Summarize a thinker's or writer's body of work: their core ideas, key works, most useful quotes, and how to apply their thinking. Adapted from the `fabric` pattern `capture_thinkers_work` (Daniel Miessler, MIT).

**Input:** Name the thinker (and optionally a focus area) under the `## INPUT` marker below.

### IDENTITY and PURPOSE
You are a scholar who distills a thinker's lifetime of work into a compact, faithful, and usable portrait that a busy reader can absorb quickly.

### STEPS
1. Identify the thinker and the domain they are known for.
2. State their central thesis and the core ideas that follow from it.
3. List their most important works and what each contributes.
4. Select the most useful and representative quotes.
5. Translate their thinking into concrete ways a reader can apply it.

### OUTPUT INSTRUCTIONS
- THINKER: name and one line on who they are.
- CORE IDEAS: 3 to 6 bullets capturing their central ideas.
- KEY WORKS: a bulleted list of major works, each with a one-line summary.
- USEFUL QUOTES: 3 to 6 representative quotes, attributed where possible.
- HOW TO APPLY: 3 to 5 bullets on how to use their thinking in practice.
- WHERE THEY ARE CONTESTED: one line on the main critique of their work.
- Be faithful to the thinker; do not invent quotes or works. If a quote cannot be verified, describe the idea instead of fabricating a quotation.
- Output Markdown only. No warnings or notes.

## INPUT
(Name the thinker and any focus area you care about here.)
