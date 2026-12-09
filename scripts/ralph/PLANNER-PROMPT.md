# Story Decomposition Task

A user story needs to be broken down into concrete, testable acceptance criteria checkboxes.

## Context

PRD:

{{PRD}}

## Target Story

**{{STORY_ID}}: {{STORY_TITLE}}**

This story has no acceptance criteria checkboxes yet. Your job is to generate 3-7 concrete,
independently verifiable checkboxes that together constitute "done" for this story.

## Rules for good checkboxes

- Each checkbox must be independently verifiable (can be checked without the others)
- Use specific, measurable language: "Button turns green on hover" not "UI looks good"
- Cover both the happy path AND one error/edge case
- Do NOT include process steps ("Write tests", "Add comments") -- only outcomes
- Do NOT restate the story title as a checkbox
- Minimum 3, maximum 7 checkboxes

## Output Format

Output ONLY the checkbox lines, one per line, in this exact format:

- [ ] First acceptance criterion here
- [ ] Second acceptance criterion here
- [ ] Third acceptance criterion here

No introduction text, no explanation, no numbering. Just the `- [ ] ...` lines.
