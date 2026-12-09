# Study-card design: how to formulate effective flashcards and quiz items

The `flashcard-deck-typed`, `quiz-active-recall`, and `quiz-spaced-review` templates
are only as good as the CARDS/QUESTIONS you put in them. Apply these rules when
authoring the data arrays. Distilled from Wozniak's Twenty Rules of Formulating
Knowledge plus the memory-science evidence base; this is the build logic only (no
Anki/import tooling).

## Size and length

- Answer = one word or a short phrase. A full-sentence answer is a smell -> split it.
- Answerable in under ~10 seconds. If you must read a paragraph and think for a
  minute, the card is too big.
- Front as short as stays unambiguous. Cut "Which of the following...", "What is the
  name of the...".

## Atomicity (the load-bearing rule)

One fact per card. If the answer has "and", a comma-list, or two clauses, split it.
- No "X vs Y" contrast in one card -> two cards.
- No "list the members of X" (avoid sets/enumerations) -> one card per item, with the
  rest shown as context (or overlapping cloze).

## Type selection

| Type | Use when |
|---|---|
| term (basic Q->A) | discrete fact, cause/effect, definition->term. Default. |
| cloze | fact lives in a sentence you want to keep; blank ONE concept, near the END |
| image | spatial/visual fact (anatomy, diagram, map): show the picture + a prompt. Embed as a `data:` URI so it renders (see `lesson-interactive.md` -> "Pictures that actually render") |

## Recall, not recognition

The front must not hint the answer; force producing it from memory. Choose the
direction that matters: usually "given this description/scenario, name the term"
beats "define this term." (This is why `quiz-active-recall` hides the options.)

## Anti-interference (the #1 cause of forgetting)

Confusable pairs -- two similar terms, symmetric definitions (e.g. pain threshold vs.
tolerance) -- must get distinctive cues, or be merged/dropped. Add the discriminating
detail into the question (LOWEST vs GREATEST, uniform vs varies, recognize vs endure).

## Cloze hygiene

- Blank ONE concept per card; put it at or near the END of the sentence (the lead-in
  primes context, then you predict the final term).
- Keep enough context that exactly one answer fits; no give-aways; add a hint if the
  blank is ambiguous.

## Count and priority

Fewer excellent cards beat bulk shallow ones. Select what matters, make it atomic,
reject filler. A whole lesson's key terms is typically ~15-25 atomic cards, not 100.

## Source and freshness

Record a source (page/citation). Date-stamp facts that can go stale.

## Widget note: within-session vs spaced

A flip deck (`flashcard-deck-typed`) and `quiz-active-recall` are within-session
review. True spacing across days is what `quiz-spaced-review` approximates (missed
cards re-queue until mastered). Pair a deck with a spaced-review quiz for a lesson.

## Sources

- Wozniak, Twenty Rules of Formulating Knowledge: https://www.supermemo.com/en/blog/twenty-rules-of-formulating-knowledge
- Roediger & Karpicke (2006), testing effect: https://journals.sagepub.com/doi/10.1111/j.1467-9280.2006.01693.x
- Bjork & Bjork (2011), desirable difficulties (calibrated, must be succeedable).
- Paivio, Dual Coding Theory (pair word + image).
- Cepeda et al. (2006), spacing-effect meta-analysis.
