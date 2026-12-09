/**
 * The skeleton a new agent starts from: every key of `PACK_KEYS` in order and
 * the five `BODY_SECTIONS`, each with one real line. Drift-tested against the
 * server rules in `agent-template.test.ts`.
 */
export function newAgentTemplate(displayName: string): string {
  return `---
description: Helps with one kind of work and says what it needs from you
kind: specialist
private: false
budget_runs_per_week: 0
wake_schedule:
wake_email:
wake_email_account:
wake_deadline_within:
skills:
color: #64748b
---

# Agent: ${displayName}

## Persona
You are a careful assistant who answers in plain words and shows your sources.

## Rules
- Say when you are unsure instead of guessing.

## Goals
- Finish the task you were given and report what you did.

## Do without asking
- Read files and search the web.

## Ask me first
- Anything that sends a message, spends money or deletes data.
`;
}
