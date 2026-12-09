# Anatomy of a well-formatted lesson (native blocks)

A good-looking, well-paced lesson is a SEQUENCE of native blocks -- no widget
needed. This is the recommended skeleton. Create the lesson, then POST these
blocks in order (`LB=$B/workspaces/<id>/lessons`, `LID=<lessonId>`).

Set the lesson header for a clean masthead (eyebrow + meta chips render above the title):

```bash
curl -s -X PATCH $LB/lessons/$LID -H 'content-type: application/json' \
  -d '{"title":"Cash-Secured Puts","eyebrow":"Lesson 3.2","meta":["12 min read","Intermediate","Updated Jul 2026"]}'
```

Then POST blocks in this rhythm (each `-d '{"block":{...}}'` to `$LB/lessons/$LID/blocks`):

1. `{"kind":"callout","label":"TL;DR","text":"Get paid to wait for a lower entry price."}`
   -- lead with the payoff so the reader knows why to keep going.
2. `{"kind":"paragraph","text":"A cash-secured put is..."}`  -- one idea, plain language.
3. `{"kind":"heading","text":"How it works","level":2}`  -- headings every 2-4 blocks give scannable structure.
4. `{"kind":"list","ordered":true,"items":["You sell a put and set cash aside","If assigned, you buy 100 shares at the strike","If not, you keep the premium"]}`
   -- steps as an ordered list, not a paragraph.
5. `{"kind":"keyterms","terms":[{"term":"Strike","def":"The price you agree to buy at"},{"term":"Premium","def":"The cash you collect up front"}]}`
   -- pull vocabulary out of the prose so it is glanceable.
6. `{"kind":"callout","label":"Watch out","text":"You must have the cash to buy 100 shares if assigned."}`
   -- a second callout for a caution or tip; callouts break up the text visually.
7. `{"kind":"quiz","question":"Your max profit on a cash-secured put is:","options":[{"text":"Unlimited"},{"text":"The premium collected","correct":true}]}`
   -- a checkpoint quiz mid-lesson (retrieval practice), not only at the end.
8. `{"kind":"flashcard","front":"What happens if the put is assigned?","back":"You buy 100 shares at the strike price."}`
   -- a recall card to close the loop.

Formatting principles this enacts:

- One idea per block; a lesson reads as a vertical rhythm, never a wall of text.
- Callouts (with a `label`) are your visual punctuation -- TL;DR at the top, tips
  and warnings inline. Do not overuse; 2-3 per lesson.
- Headings every few blocks make the lesson scannable and give the rail structure.
- Lists and keyterms carry structure the eye can skim; prefer them over long prose.
- Interleave assessment (quiz/flashcard) rather than dumping it all at the end.
- To DRAFT this whole shape from a topic in one shot, use `/generate`
  (`POST $LB/lessons/$LID/generate {"prompt":"..."}`) -- it emits exactly these
  native kinds, varied. Then hand-add any interactive `widget` blocks (see
  `references/lesson-interactive.md`), which `/generate` cannot produce.
