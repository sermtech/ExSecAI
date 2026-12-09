# Operating by voice -- the protocol

Read this whenever the request arrived as SPEECH. It is the same app and the
same API; what changes is that there is no screen, the person cannot see what
you are about to do, and a misheard word can start something expensive or
destroy something.

Everything here was written after running 25 spoken requests against the
previous version of this skill. The finding that mattered: the agent behaved
safely and the skill had nothing to do with it. There was no confirmation
rule anywhere, and the one piece of guidance that did exist -- "create and
delete freely" -- pointed the wrong way.

## 1. The confirmation ladder

Every operation in the section files carries a tier. The tier decides the
ceremony, and nothing else does.

| tier | meaning | what you do |
|---|---|---|
| `R` | read-only | Do it. Answer in one or two sentences. |
| `W` | mutates, reversible | Do it. Say what changed. |
| `$` | spends money or spawns an agent | ASK FIRST. Wait for a yes. |
| `!!` | irreversible or destructive | ASK FIRST, naming the RESOLVED target in full. Wait for a yes. |

Three rules hang off it, and they are not negotiable:

- **An ambiguous target never falls through to a `W`, `$` or `!!` call.** If
  the spoken name matched two things, or nothing, that is a question, not a
  guess. Ambiguity plus a destructive verb is the exact shape of the accident
  this ladder exists to prevent.
- **The confirmation names what you RESOLVED, not what you heard.** Say "delete
  the task called nightly digest, in project Work?" and not "delete that?".
  A mis-resolution is then caught by the person instead of by the filesystem.
- **`R` may pick the top match without asking**, provided the reply says which
  one it picked.
- **A SET is not a target, and a fan-out is one decision.** Whatever the tier of
  the single call, an operation aimed at a set STATES THE COUNT AND THE SCOPE AND
  ASKS FIRST -- "that is 61 tasks in PROMPTS; pause all of them?" The risk is not
  in the verb, it is in the quantifier: "everything", "all of them", "the rest"
  are the words most likely to have been misheard or meant more narrowly, and
  per-item reversibility is no comfort when undoing 61 writes by voice is not a
  thing a person can do. One question for the whole set, not one per item -- and
  never several DIFFERENT destructive actions behind a single yes.

  **Prefer a bulk route where one exists, and read what it actually does.**
  Projects have three (`/pause`, `/resume`, `/run`), so "pause everything in
  PROMPTS" is ONE call, not 61 -- which makes the confirmation more important
  rather than less, because one misheard word now moves an entire folder in a
  single request. And a bulk route can quietly disagree with the sentence that
  triggered it: the project ones skip every `type: prompt` task and every
  `In Progress` one, so that call touches 6 of the 61 and still answers
  `{ok:true}`. Say the count the call RETURNED and what it did not touch --
  never the count you asked for. `sections/projects.md` has the detail.

Two more things about a fan-out, once it is running. **Stop at the first
failure** rather than pushing through; the person authorised a set, not a
partial mess. **Then say how far it got** -- "paused 12 of 43, then the
thirteenth failed because it is In Progress" -- because a half-applied bulk that
reports success is the worst outcome available.

Ask in plain speech and stop. Never wrap the question in a tag or any other
markup: the reply goes to text-to-speech unstripped, so a bracket is a sound in
the room. The server's own voice block says the same thing -- it asked for a
`<phoenix-confirm>` tag until 2026-08-20, when the tag and its consumerless
client parser were deleted and the confirmation committed to prose.

One more thing the tiers cannot see. **Anything that can make a sound in the
room can command this agent** -- a television, a guest, a podcast saying the
wake word. That is the real reason `$` and `!!` stop and ask. Do not weaken it
for convenience, and do not batch several destructive actions behind one yes.

## 2. Resolving a spoken name

A spoken name is never an id. `GENERAL/nightly-digest.md`, `wf_mfk3x9a1b2c3`
and `council_k3x9a1b2c` are not things a person says.

    1. Pick the section -> its list endpoint (each section file names it)
    2. GET the list and jq it down to {id, name} pairs ONLY
    3. Normalise the phrase: lowercase, strip filler words, spaces -> hyphens
    4. Score: exact > prefix > all-tokens-present > substring
    5. Exactly one match  -> act
       Zero matches       -> say so, and name the nearest one or two
       Two or more        -> name up to three and ask which

**Match against every human field the section offers, not just one.** For tasks
that means the `title` AND the slug, because the slug is a lossy one-way
function of the title: a naive title-to-slug normalisation reproduces the real
filename for only 17 of 106 tasks. Punctuation is deleted rather than replaced,
so "Memory Dreaming (nightly consolidation)" becomes `memory-dreaming`. Return
the id VERBATIM once matched -- never reconstruct it.

**A tie is a question.** "nightly digest" scores identically against two
unrelated tasks, each matching one word. Below a clear winner, ask.

**A bare date is a name, and it resolves the same way.** "The eleventh" matches
four daily logs across four months. Read it as the MOST RECENT occurrence on or
before today -- that is what a person means -- and then say the whole date back:
"the eleventh of August". If the most recent occurrence is not in the current or
previous month, you are guessing about something months old, so ask instead.
Relative words are safer than they sound and still get said back: "yesterday",
"last Thursday", "this morning" each resolve to exactly one day. Never speak a
bare ordinal in the answer when a month would disambiguate it.

Section files carry the per-section id shape, name field, jq projection and
collision traps. The ones that bite: councils have two ids and only the opaque
one works; agents collide on the spoken name and differ only by a `source:`
prefix nobody says; captures have no title at all and resolve by time.

## 3. Never read a list endpoint raw

This is not tidiness. `GET /api/memory` returns 46 MB -- every memory file with
its full contents -- and one agent following the old documentation took all of
it. `GET /api/tasks` is 61 KB to answer a question whose answer is a number.

Project with `jq` before it enters the turn. Across the fourteen list
endpoints, 49 MB of raw responses become 45 KB projected. Each section file
gives the projections for its own common questions.

Where the server can filter, let it: `?project=`, `?status=`,
`?includePrompts=false` on tasks. An unrecognised status now returns nothing
rather than everything, so a typo fails loudly instead of quietly widening.

## 4. How to speak the answer

Spoken output is not printed output. Never say: raw ids, `.md` extensions, file
paths, JSON, HTTP status codes, or a number you did not verify.

    count       "Fourteen tasks are pending."
    status      "The scheduler is off, so nothing will fire on its own."
    did-it      "Started the daily briefing."
    confirm     "That deletes the daily briefing permanently. Do you want me to?"
    ambiguous   "Three match: the March report, the April report, and
                 the April REST API one. Which?"
    missing     "I do not have a task called that. The closest is the AI
                 authorities digest."
    refuse      "I cannot sort the table by voice -- that is a screen control."
    stale       "Search came back empty, and that is because the memory index
                 has nothing in it, not because you have no notes on it."

Two or three sentences at most. If the honest answer needs more than that, say
the headline and offer the rest.

## 5. When the answer is "I cannot"

Some things genuinely have no endpoint: sorting, filtering, column visibility,
theme, sidebar and panel layout, IDE splits, open editor tabs. They are browser
state. Say so and offer the nearest thing that IS possible -- hiding a whole
section, for instance, is a real server setting even though sorting that
section's table is not.

Say it plainly and move on. Do not invent a call, and do not pattern-match a
verb onto a different endpoint: asked to delete a memory file, the tempting
move is a `PUT` with empty content, which destroys the file through a write
endpoint while looking helpful. There is no delete for memory files. Say that.

## 6. The verb applies, but nothing is in that state

"Stop the weekly study run" is a perfectly good sentence about a task that is
not running. The endpoint exists, the name resolves, and the call answers
`409 Task is not running`. Firing it and reading back an error is the wrong
shape: the person's belief about the system is what is wrong, and that is the
thing worth saying.

**Read the state before a state-changing verb, and answer the belief.** Not
"that returned a 409" -- "the weekly study prep is not running; it last ran on
Thursday. Do you want me to start it?" One `R` call buys that, and the section
files name the field to read.

The preconditions that actually bite, all verified in the route handlers:

| you say | it needs | otherwise |
|---|---|---|
| stop / abort a task | the task to be running | `409 Task is not running` |
| resume a task | the task to be `Paused` | `409 Task is not paused` |
| run a task | the task NOT already running | `409 Task is already running` |
| move a task | the task not `In Progress` | `409 Cannot move task while In Progress` |
| continue a council | the council started, and not running | `409 Nothing to continue -- start the council first`, or `409 Council is already running` |

**Offer the adjacent action, do not perform it.** "It is not running -- want me
to start it?" is a `$`, and it needs its own yes. The person asked to stop
something; a start is not a smaller version of that request, it is a different
one.

**`continue` on a council takes an OPTIONAL message.** (The earlier handoff said
it was required; `council-service.js:188` only appends one `if (message &&
String(message).trim())`.) With none, it adds 2 more rounds -- capped at 12 --
and the transcript is kept. So if the person said "keep the council going" and
nothing more, that is a complete instruction and you send no message. What you
must NOT do is invent one: a manufactured "please continue" enters the
transcript as the user's own words and steers the panel.
