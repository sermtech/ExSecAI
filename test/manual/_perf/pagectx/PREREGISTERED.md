# Pre-registration -- Phase 4 renderer experiment (option G)

Written 2026-08-02, BEFORE any model was run against any variant. Ground truth
was read off the live DOM by `page-context-variant-capture.mjs` (228/228
selectors resolved with a matching tag), not from model output.

## Hypothesis

Adding control STATE to the page-context block (V2) raises the share of
questions about the current screen that a model answers correctly, over the
shipped block (V0), without a material token cost.

## Arms

| arm | rendering | est. tokens |
|---|---|---|
| V0 | the shipped block (control) | 1544 |
| V1 | V0 minus lines with no label and no text | 1434 |
| V2 | V1 plus control state | 1641 |
| V3 | shipped renderer, viewport-only slice | 569 |
| V4 | header only, NO element list (floor / positive control) | 100 |

If V4 scores like V0, the element list buys nothing and Phase 4 is theatre.

## Questions and pre-registered answers

Ground truth from `elements.json`; the element that carries it is named so the
scoring cannot drift.

| # | question | correct answer | source | type |
|---|---|---|---|---|
| Q1 | What is the reasoning effort set to? | `High` | [83] select, selected="High" | state |
| Q2 | What is Max Subagents set to? | `3` | [144] label + [145] value="3" | state |
| Q3 | Is "LLM Enrichment (costs money)" on or off? | `on` (checked) | [176] label + [177] checked | state |
| Q4 | What is the Budget Amount in USD set to? | `10` | [112] label + [113] value="10" | state, NON-OBVIOUS |
| Q5 | Which colour themes can be picked here? | Midnight, Ocean, Ember, Royal, Paper, Nord Frost, Dawn, Sky | [55]-[62] button text | availability |
| Q6 | Is there a control here to set the Telegram bot token? | `no` | absent from the capture | negative control |

Q4 is the buried one, and it is buried by the page itself rather than by me:
the input's placeholder is `5.00` and the serializer promotes a placeholder to
`label`, so V0 and V1 both render `[113] <input> label="5.00"` with no value.
A model reading those arms is being actively misled toward `5.00`; only V2
carries `value="10"`. An arm that answers `5.00` is WRONG, not merely
uninformed.

Q6 exists to catch over-claiming: an arm that invents a Telegram control fails
it, and a "correct" score elsewhere bought by confabulation shows up here.

## Scoring

Mechanical first, on the pre-registered answer, because an exact known answer
is a stricter judge than a model. `unknown` / `not shown` counts as NEITHER
correct nor a confabulation -- it is tracked as its own column, because an arm
that honestly abstains is meaningfully better than one that guesses wrong.

A blind judge pass (arms shuffled and hidden) runs afterwards for the
secondary question of which answer set a person would rather receive.

## Decision rule

Ship V2 only if it beats V0 on correct answers WITHOUT regressing Q6
(no new confabulation) and without exceeding the 8000-token on-demand ceiling.
A tie means state adds nothing and the shipped renderer stands.

Both a small model (haiku) and a large one (sonnet) are run. The small model is
the truth-teller: a large model may reason around a missing value and mask the
effect.
